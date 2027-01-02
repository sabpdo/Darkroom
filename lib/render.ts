"use client";
/* Canvas rendering of the non-destructive edit stack.
 *
 * Pipeline (float, linear-light): the cropped source is decoded once
 * to a Float32 linear RGBA buffer and every edit stage works on that
 * buffer — global exposure/WB/highlights/shadows/curves, healing,
 * local masks, detail overlays, lens warp, geometry warp, vignette,
 * grain. Nothing is baked to 8-bit or clipped between stages; values
 * may leave 0..1 and are only clamped at final encode, so Highlights
 * can recover detail that exposure pushed past white and curves shape
 * above-white values instead of seeing a flat 255. The one remaining
 * 8-bit step is the source decode itself (the stored working copy is
 * an 8-bit JPEG even when the RAW original is retained alongside),
 * plus canvas downscaling of the source crop before conversion.
 *
 * Mask anchoring: brush/radial/linear/heal/redeye coordinates are
 * percentages of the FULL uncropped frame (lib/image-core.ts). They
 * are mapped through the crop window here, and flip/rotate/
 * straighten/perspective run after local edits, so local edits stay
 * glued to the image when crop or geometry changes. UI pointer code
 * must store display positions via displayToFullFrame(). Segmentation
 * alpha is likewise full-frame and cropped here. Range/approx mask
 * alpha for every mask is computed from the same pre-mask base, so
 * masks do not feed into each other's detection.
 *
 * Colour space: output is sRGB with an embedded sRGB ICC profile
 * (JPEG/PNG). Display P3 / Adobe RGB requests are disabled in this
 * layer — they export sRGB plus a warning rather than untagged
 * matrix-converted values other apps would misread as sRGB.
 *
 * Subject/sky/background/people masks with a `seg` payload use real
 * SegFormer segmentation (lib/segment.ts); older masks without one
 * use the labelled heuristic below. Content-aware fill, denoise,
 * sharpen and upscale remain labelled approximations.
 * Originals are never modified. */
import {
  Edits, HSL_BANDS, Mask, Photo, RenderOptions, aspectValue,
  hasAdvancedEdits, isApproxMaskType, normalizeEdits,
} from "./types";
import { drawWatermark } from "./audit";
import {
  CropFractions, FULL_CROP, bilinearChannel, brushAlphaAt, buildSrgbIccProfile,
  capDimensions, clamp, clamp01, cropToFullFrame, displayToFullFrame,
  featherAlpha, fullFrameToCrop, fullFrameToDisplay, grainCellSize, grainValue,
  importColorNote, insertJpegIcc, insertPngIcc, isIdentityCurve, lensSamplePoint,
  linearAlphaAt, linearToSrgb, makeCurveEvaluator, orientationTransform,
  orientedDimensions, perspectiveInverse, radialAlphaAt, shapeFromCrop,
  shapeToCrop, smoothstep, srgbToLinear, straightenCoverScale,
} from "./image-core";

export type { RenderOptions } from "./types";
export type { CropFractions } from "./image-core";
export {
  cropToFullFrame, displayToFullFrame, fullFrameToCrop, fullFrameToDisplay,
  importColorNote, orientationTransform, orientedDimensions, shapeFromCrop,
  shapeToCrop,
};

/** Working-buffer caps: float RGBA is 16 bytes/px, so area is capped
 *  as well as long edge, and the final (post-upscale) size too. */
export const MAX_RENDER_PIXELS = 14_000_000;
export const MAX_FINAL_PIXELS = 20_000_000;
export const MAX_FINAL_LONG_EDGE = 8000;
/** Adaptive working-area budget: float RGBA is 16 bytes/px before clones
 *  and blur buffers, so phones / low-memory devices get a smaller cap
 *  (with a warning when it bites) instead of an OOM tab crash. */
export function renderPixelBudget(): number {
  try {
    const nav: any = typeof navigator !== "undefined" ? navigator : {};
    const mem = Number(nav.deviceMemory || 0);
    const mobile = /iPhone|iPad|Android/i.test(String(nav.userAgent || ""))
      || (Number(nav.maxTouchPoints || 0) > 1 && Math.min(screen.width, screen.height) < 900);
    if (mem && mem <= 2) return 5_000_000;
    if (mobile || (mem && mem <= 4)) return 8_000_000;
    if (nav.connection?.saveData) return 8_000_000;
  } catch { /* desktop defaults */ }
  return MAX_RENDER_PIXELS;
}
export function finalPixelBudget(): number {
  const working = renderPixelBudget();
  return working <= 5_000_000 ? 8_000_000
    : working <= 8_000_000 ? 12_000_000 : MAX_FINAL_PIXELS;
}
const MAX_ALPHA_PIXELS = 4_000_000;

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const i = new Image();
    i.decoding = "async";
    i.onload = () => res(i); i.onerror = rej; i.src = src;
  });
}
const makeCanvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
};
const abortError = () => {
  const e = new Error("Render cancelled.");
  e.name = "AbortError";
  return e;
};
const checkAbort = (signal?: AbortSignal) => { if (signal?.aborted) throw abortError(); };
/** Cooperative yielding: synchronous float passes would otherwise block
 *  the main thread for seconds, so a cancel tap could not even be
 *  delivered. Row loops call tick() periodically; it yields to the
 *  event loop at most every ~24ms and re-checks the abort signal. */
function makeYielder(signal?: AbortSignal) {
  let last = performance.now();
  return async (row: number) => {
    if ((row & 31) !== 0) return;
    checkAbort(signal);
    const now = performance.now();
    if (now - last < 24) return;
    last = now;
    await new Promise((res) => setTimeout(res, 0));
    checkAbort(signal);
    last = performance.now();
  };
}

/** Run renders (or any async work) strictly one at a time, with
 *  cancellation between items. Batch export should use this instead
 *  of Promise.all over renderEdited: each render holds float buffers
 *  proportional to image area. */
export async function renderSequential<T>(
  items: T[], fn: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  for (let i = 0; i < items.length; i++) {
    checkAbort(signal);
    await fn(items[i], i);
  }
}

/* ---------- float image ---------- */
type FloatImage = { w: number; h: number; data: Float32Array }; // linear RGBA
const newFloatImage = (w: number, h: number): FloatImage =>
  ({ w, h, data: new Float32Array(w * h * 4) });
const cloneFloat = (img: FloatImage): FloatImage =>
  ({ w: img.w, h: img.h, data: new Float32Array(img.data) });

function canvasToFloat(canvas: HTMLCanvasElement): FloatImage {
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const img = newFloatImage(canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3] / 255;
    // Un-premultiply so transparent pixels do not darken edges.
    if (a > 0 && a < 1) {
      d[i] = srgbToLinear(clamp01(px[i] / 255 / a));
      d[i + 1] = srgbToLinear(clamp01(px[i + 1] / 255 / a));
      d[i + 2] = srgbToLinear(clamp01(px[i + 2] / 255 / a));
    } else {
      d[i] = srgbToLinear(px[i] / 255);
      d[i + 1] = srgbToLinear(px[i + 1] / 255);
      d[i + 2] = srgbToLinear(px[i + 2] / 255);
    }
    d[i + 3] = a;
  }
  return img;
}
/** Encode to an 8-bit canvas. JPEG flattens transparency on white;
 *  PNG/WebP keep alpha. This is the only clipping step. */
function floatToCanvas(img: FloatImage, flatten: boolean): HTMLCanvasElement {
  const canvas = makeCanvas(img.w, img.h);
  const ctx = canvas.getContext("2d")!;
  const out = ctx.createImageData(img.w, img.h);
  const od = out.data, d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = clamp01(d[i + 3]);
    for (let ch = 0; ch < 3; ch++) {
      let v = linearToSrgb(d[i + ch]);
      if (flatten) v = v * a + (1 - a); // over white
      od[i + ch] = Math.round(clamp01(v) * 255);
    }
    od[i + 3] = flatten ? 255 : Math.round(a * 255);
  }
  ctx.putImageData(out, 0, 0);
  return canvas;
}
/** Exact 2x2 box-average halving, premultiplied by alpha. */
async function boxHalve(img: FloatImage, signal?: AbortSignal): Promise<FloatImage> {
  const tw = Math.max(1, Math.ceil(img.w / 2)), th = Math.max(1, Math.ceil(img.h / 2));
  const out = newFloatImage(tw, th);
  const tick = makeYielder(signal);
  for (let y = 0; y < th; y++) {
    await tick(y);
    for (let x = 0; x < tw; x++) {
      let a = 0; const acc = [0, 0, 0]; let n = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const sx = Math.min(img.w - 1, x * 2 + i), sy = Math.min(img.h - 1, y * 2 + j);
        const o = (sy * img.w + sx) * 4, av = img.data[o + 3];
        a += av; n++;
        for (let ch = 0; ch < 3; ch++) acc[ch] += img.data[o + ch] * av;
      }
      const o = (y * tw + x) * 4;
      out.data[o + 3] = a / n;
      for (let ch = 0; ch < 3; ch++) out.data[o + ch] = a > 1e-6 ? acc[ch] / a : 0;
    }
  }
  return out;
}
/** Bilinear resize in linear light, premultiplied by alpha. */
async function resizeFloat(img: FloatImage, tw: number, th: number, signal?: AbortSignal): Promise<FloatImage> {
  if (tw === img.w && th === img.h) return img;
  // Staged halving for large downscales: exact 2x2 box averages first,
  // so the final bilinear footprint never aliases sparse samples.
  if (img.w / tw > 2 || img.h / th > 2) {
    const half = await boxHalve(img, signal);
    return resizeFloat(half, tw, th, signal);
  }
  const out = newFloatImage(tw, th);
  const tick = makeYielder(signal);
  const sx = img.w / tw, sy = img.h / th;
  for (let y = 0; y < th; y++) {
    await tick(y);
    const srcY = (y + 0.5) * sy - 0.5;
    for (let x = 0; x < tw; x++) {
      const srcX = (x + 0.5) * sx - 0.5;
      const o = (y * tw + x) * 4;
      let a = 0;
      const acc = [0, 0, 0];
      // Box-ish sampling for downscale: average a small footprint.
      const fx = Math.max(1, Math.floor(sx)), fy = Math.max(1, Math.floor(sy));
      let n = 0;
      for (let j = 0; j < fy; j++) for (let i2 = 0; i2 < fx; i2++) {
        const px = srcX + (fx > 1 ? (i2 / (fx - 1) - 0.5) * sx * 0.8 : 0);
        const py = srcY + (fy > 1 ? (j / (fy - 1) - 0.5) * sy * 0.8 : 0);
        const av = bilinearChannel(img.data, img.w, img.h, 4, 3, px, py, true).value;
        a += av; n++;
        for (let ch = 0; ch < 3; ch++)
          acc[ch] += bilinearChannel(img.data, img.w, img.h, 4, ch, px, py, true).value * av;
      }
      a /= n;
      out.data[o + 3] = a;
      for (let ch = 0; ch < 3; ch++) out.data[o + ch] = a > 1e-6 ? acc[ch] / n / a : 0;
    }
  }
  return out;
}
/** Separable box blur (2 passes approx gaussian), premultiplied,
 *  edge-clamped, sliding-window so cost is independent of radius. */
async function blurFloat(img: FloatImage, radius: number, signal?: AbortSignal): Promise<FloatImage> {
  const r = Math.max(1, Math.round(radius));
  const tick = makeYielder(signal);
  let src = img;
  for (let pass = 0; pass < 2; pass++) {
    for (const horizontal of [true, false]) {
      const out = newFloatImage(src.w, src.h);
      const { w, h, data } = src, od = out.data;
      const lines = horizontal ? h : w, len = horizontal ? w : h;
      const at = (line: number, pos: number) => horizontal
        ? (line * w + clamp(pos, 0, w - 1)) * 4
        : (clamp(pos, 0, h - 1) * w + line) * 4;
      for (let line = 0; line < lines; line++) {
        await tick(line);
        const acc = [0, 0, 0, 0]; // premultiplied rgb + alpha
        const add = (pos: number, sign: number) => {
          const i = at(line, pos), a = data[i + 3];
          acc[0] += sign * data[i] * a; acc[1] += sign * data[i + 1] * a;
          acc[2] += sign * data[i + 2] * a; acc[3] += sign * a;
        };
        for (let k = -r; k <= r; k++) add(k, 1);
        const n = 2 * r + 1;
        for (let pos = 0; pos < len; pos++) {
          const o = horizontal ? (line * w + pos) * 4 : (pos * w + line) * 4;
          od[o + 3] = acc[3] / n;
          for (let ch = 0; ch < 3; ch++)
            od[o + ch] = acc[3] > 1e-6 ? acc[ch] / acc[3] : 0;
          add(pos - r, -1); add(pos + r + 1, 1);
        }
      }
      src = out;
    }
  }
  return src;
}
function blurAlpha(alpha: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.round(radius);
  if (r < 1) return alpha;
  let src = alpha;
  for (const horizontal of [true, false]) {
    const out = new Float32Array(src.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let sum = 0, n = 0;
      for (let k = -r; k <= r; k++) {
        const xx = horizontal ? clamp(x + k, 0, w - 1) : x;
        const yy = horizontal ? y : clamp(y + k, 0, h - 1);
        sum += src[yy * w + xx]; n++;
      }
      out[y * w + x] = sum / n;
    }
    src = out;
  }
  return src;
}
function upsampleAlpha(
  small: Float32Array, sw: number, sh: number, w: number, h: number,
): Float32Array {
  if (sw === w && sh === h) return small;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const srcY = ((y + 0.5) / h) * sh - 0.5;
    for (let x = 0; x < w; x++) {
      const srcX = ((x + 0.5) / w) * sw - 0.5;
      out[y * w + x] = bilinearChannel(small, sw, sh, 1, 0, srcX, srcY, true).value;
    }
  }
  return out;
}

/* ---------- colour helpers (encoded float 0..1, may exceed) ---------- */
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r = clamp01(r); g = clamp01(g); b = clamp01(b);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = (((h % 360) + 360) % 360) / 360;
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}
const BAND_CENTRES: Record<string, number> = {
  red: 0, orange: 30, yellow: 60, green: 120, aqua: 180, blue: 240, purple: 275, magenta: 315,
};
const hueDistance = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const lumEncoded = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/* ---------- masks ---------- */
/**
 * Approximate subject/sky/background/people masks. NOT AI segmentation:
 * each pixel of a downscaled copy of the SAME pre-mask base is scored
 * with color/luminance/position heuristics, then thresholded
 * (mask.threshold, higher = stricter) with a feather-wide soft edge.
 * - sky: blue/cyan-dominant or bright pale pixels, weighted to the top
 * - subject: centre-weighted pixels unlike the frame edges
 * - background: inverse of subject
 * - people: user ellipse zones (full-frame %, mapped through crop),
 *   boosted where the hue looks skin-like
 * - luminance / color: range masks on the same base for every mask
 */
function approxMaskAlpha(mask: Mask, base: FloatImage, crop: CropFractions): Float32Array {
  const { w, h } = base;
  const aScale = Math.min(1, 512 / Math.max(w, h), Math.sqrt(262_144 / Math.max(1, w * h)));
  const sw = Math.max(8, Math.round(w * aScale)), sh = Math.max(8, Math.round(h * aScale));
  const strideX = w / sw, strideY = h / sh;
  const enc = (x: number, y: number): [number, number, number] => {
    const i = (Math.min(h - 1, Math.floor(y * strideY)) * w
      + Math.min(w - 1, Math.floor(x * strideX))) * 4;
    return [linearToSrgb(base.data[i]), linearToSrgb(base.data[i + 1]), linearToSrgb(base.data[i + 2])];
  };
  let br = 0, bg = 0, bb = 0, bn = 0;
  for (let x = 0; x < sw; x++) for (const y of [0, sh - 1]) {
    const [r, g, b] = enc(x, y); br += r; bg += g; bb += b; bn++;
  }
  for (let y = 0; y < sh; y++) for (const x of [0, sw - 1]) {
    const [r, g, b] = enc(x, y); br += r; bg += g; bb += b; bn++;
  }
  br /= bn; bg /= bn; bb /= bn;
  // People zones are stored full-frame; map into crop percentages.
  const rawZones = mask.type !== "people" ? []
    : mask.zones?.length ? mask.zones
    : mask.points.length ? mask.points.map((p) => ({ x: p.x, y: p.y, rx: p.r, ry: p.r * 1.4 }))
    : [{ x: mask.cx, y: mask.cy, rx: Math.max(8, mask.rx * 0.6), ry: Math.max(10, mask.ry * 0.8) }];
  const zones = rawZones.map((z) => {
    const c = fullFrameToCrop(z, crop);
    return { x: c.x, y: c.y, rx: z.rx / Math.max(1e-9, crop.w), ry: z.ry / Math.max(1e-9, crop.h) };
  });
  const small = new Float32Array(sw * sh);
  const threshold = (mask.threshold ?? 50) / 100;
  const soft = 0.08 + (mask.feather / 100) * 0.3;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const [r, g, b] = enc(x, y);
      const fx = x / sw, fy = y / sh;
      const lum = lumEncoded(r, g, b);
      const [hue, sat] = rgbToHsl(r, g, b);
      let score = 0;
      if (mask.type === "sky" || mask.type === "subject" || mask.type === "background") {
        const blueDom = clamp01((b - Math.max(r, g)) * 3 + (hue > 185 && hue < 265 ? 0.35 : 0));
        const paleBright = clamp01((lum - 0.55) * 1.6) * clamp01(1 - sat * 1.8);
        const skyScore = clamp01(Math.max(blueDom, paleBright * 0.8) * (1.15 - fy * 0.9));
        const edgeDist = clamp01(Math.hypot(r - br, g - bg, b - bb) / 0.75);
        const centre = Math.exp(-(((fx - 0.5) ** 2) / 0.09 + ((fy - 0.48) ** 2) / 0.11));
        const subjectScore = clamp01(centre * 0.55 + edgeDist * 0.45 + sat * 0.12 - skyScore * 0.35);
        score = mask.type === "sky" ? skyScore
          : mask.type === "subject" ? subjectScore : 1 - subjectScore;
      } else if (mask.type === "luminance") {
        const target = mask.cx / 100, range = Math.max(0.04, mask.rx / 100);
        score = clamp01(1 - Math.abs(lum - target) / range);
      } else if (mask.type === "color") {
        const range = Math.max(8, mask.rx * 2.2);
        score = clamp01(1 - hueDistance(hue, mask.angle) / range) * clamp01(sat * 2.4);
      } else { // people
        let zoneScore = 0;
        for (const z of zones) {
          const d = ((fx * 100 - z.x) / Math.max(2, z.rx)) ** 2
            + ((fy * 100 - z.y) / Math.max(2, z.ry)) ** 2;
          zoneScore = Math.max(zoneScore, Math.exp(-d * 1.15));
        }
        const skin = r > g && g > b && hue >= 8 && hue <= 48 && sat > 0.08 && sat < 0.75 && lum > 0.12 ? 1 : 0;
        score = clamp01(zoneScore * (0.72 + skin * 0.38));
      }
      small[y * sw + x] = smoothstep(threshold - soft, threshold + soft, score);
    }
  }
  return upsampleAlpha(small, sw, sh, w, h);
}

type ShapeGeom = { points: Mask["points"]; cx: number; cy: number; rx: number; ry: number; angle: number };
/**
 * Distance-field shape alpha in cropped-frame percentages. Brush dabs
 * UNION (max), they do not accumulate: painting over a stroke twice
 * does not make the mask stronger. Feather is the soft band inside
 * the shape edge (0 = hard edge). Radial honours rotation angle.
 * Computed at capped resolution and upsampled for large renders.
 */
function shapeAlpha(
  type: "brush" | "radial" | "linear", geom: ShapeGeom,
  featherPct: number, w: number, h: number, signal?: AbortSignal,
): Float32Array {
  const scale = Math.min(1, 2048 / Math.max(w, h), Math.sqrt(MAX_ALPHA_PIXELS / (w * h)));
  const aw = Math.max(1, Math.round(w * scale)), ah = Math.max(1, Math.round(h * scale));
  const alpha = new Float32Array(aw * ah);
  const px = (pct: number) => (pct / 100) * aw;
  const py = (pct: number) => (pct / 100) * ah;
  if (type === "brush") {
    for (const p of geom.points) {
      const cx = px(p.x), cy = py(p.y), r = Math.max(1, (p.r / 100) * aw);
      const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(aw - 1, Math.ceil(cx + r));
      const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(ah - 1, Math.ceil(cy + r));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const a = brushAlphaAt(x, y, cx, cy, r, featherPct);
        const i = y * aw + x;
        if (a > alpha[i]) alpha[i] = a;
      }
    }
  } else if (type === "radial") {
    const cx = px(geom.cx), cy = py(geom.cy);
    const rx = Math.max(2, (geom.rx / 100) * aw), ry = Math.max(2, (geom.ry / 100) * ah);
    const reach = Math.max(rx, ry);
    const x0 = Math.max(0, Math.floor(cx - reach)), x1 = Math.min(aw - 1, Math.ceil(cx + reach));
    const y0 = Math.max(0, Math.floor(cy - reach)), y1 = Math.min(ah - 1, Math.ceil(cy + reach));
    for (let y = y0; y <= y1; y++) {
      if ((y & 63) === 0) checkAbort(signal);
      for (let x = x0; x <= x1; x++)
        alpha[y * aw + x] = radialAlphaAt(x, y, cx, cy, rx, ry, geom.angle, featherPct);
    }
  } else {
    const cx = px(geom.cx), cy = py(geom.cy);
    const half = Math.max(4, (geom.rx / 100) * Math.max(aw, ah) * 0.75);
    for (let y = 0; y < ah; y++) {
      if ((y & 63) === 0) checkAbort(signal);
      for (let x = 0; x < aw; x++)
        alpha[y * aw + x] = linearAlphaAt(x, y, cx, cy, geom.angle, half, featherPct);
    }
  }
  return upsampleAlpha(alpha, aw, ah, w, h);
}

function segAlpha(
  mask: Mask, segImg: HTMLImageElement, w: number, h: number, crop: CropFractions,
): Float32Array {
  const scale = Math.min(1, 2048 / Math.max(w, h), Math.sqrt(MAX_ALPHA_PIXELS / (w * h)));
  const aw = Math.max(1, Math.round(w * scale)), ah = Math.max(1, Math.round(h * scale));
  const c = makeCanvas(aw, ah), x = c.getContext("2d", { willReadFrequently: true })!;
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";
  x.drawImage(segImg,
    crop.x * segImg.naturalWidth, crop.y * segImg.naturalHeight,
    Math.max(1, crop.w * segImg.naturalWidth), Math.max(1, crop.h * segImg.naturalHeight),
    0, 0, aw, ah);
  const px = x.getImageData(0, 0, aw, ah).data;
  let alpha: Float32Array = new Float32Array(aw * ah);
  for (let i = 0; i < alpha.length; i++) alpha[i] = px[i * 4 + 3] / 255;
  const blur = (mask.feather / 100) * Math.sqrt(aw * ah) * 0.02;
  if (blur >= 1) alpha = blurAlpha(alpha, aw, ah, blur);
  return upsampleAlpha(alpha, aw, ah, w, h);
}

/** Full mask alpha (0..1 per pixel) at render size. `base` is the
 *  shared pre-mask base for range/approx detection. */
function maskAlpha(
  mask: Mask, w: number, h: number, base: FloatImage | undefined,
  segImg: HTMLImageElement | null | undefined, crop: CropFractions,
  signal?: AbortSignal,
): Float32Array {
  let alpha: Float32Array;
  if (mask.seg && segImg) alpha = segAlpha(mask, segImg, w, h, crop);
  else if (isApproxMaskType(mask.type) && base) alpha = approxMaskAlpha(mask, base, crop);
  else if (mask.type === "brush" || mask.type === "radial" || mask.type === "linear")
    alpha = shapeAlpha(mask.type, shapeToCrop(mask, crop), mask.feather, w, h, signal);
  else alpha = new Float32Array(w * h); // approx mask without a base renders empty
  for (const comp of mask.components || []) {
    const compAlpha = shapeAlpha(comp.type, shapeToCrop(comp, crop), mask.feather, w, h, signal);
    for (let i = 0; i < alpha.length; i++) {
      alpha[i] = comp.mode === "subtract"
        ? alpha[i] * (1 - compAlpha[i])
        : Math.max(alpha[i], compAlpha[i]);
    }
  }
  if (mask.invert) for (let i = 0; i < alpha.length; i++) alpha[i] = 1 - alpha[i];
  return alpha;
}

/** Red overlay preview of a mask (alpha = mask strength), for the editor.
 *  The base is the cropped window of the photo, matching the render. */
export async function maskOverlayUrl(
  mask: Mask, photo: Photo, aspect: number, crop: CropFractions = FULL_CROP,
): Promise<string> {
  const w = 640, h = Math.max(80, Math.round(w / Math.max(0.2, aspect)));
  let base: FloatImage | undefined;
  if (!mask.seg && isApproxMaskType(mask.type)) {
    try {
      const img = await loadImage(photo.src);
      const c = makeCanvas(w, h);
      c.getContext("2d")!.drawImage(img,
        crop.x * img.naturalWidth, crop.y * img.naturalHeight,
        Math.max(1, crop.w * img.naturalWidth), Math.max(1, crop.h * img.naturalHeight),
        0, 0, w, h);
      base = canvasToFloat(c);
    } catch { base = undefined; }
  }
  const segImg = mask.seg ? await loadImage(mask.seg.png).catch(() => null) : null;
  const alpha = maskAlpha(mask, w, h, base, segImg, crop);
  const c = makeCanvas(w, h), x = c.getContext("2d")!;
  const out = x.createImageData(w, h);
  for (let i = 0; i < alpha.length; i++) {
    const o = i * 4;
    out.data[o] = 208; out.data[o + 1] = 80; out.data[o + 2] = 50;
    out.data[o + 3] = Math.round(alpha[i] * 0.55 * 255);
  }
  x.putImageData(out, 0, 0);
  return c.toDataURL("image/png");
}

/** Apply a mask's exposure/contrast/saturation inside its alpha, in
 *  encoded float space (no clipping), blended over the current image. */
async function applyMask(img: FloatImage, mask: Mask, alpha: Float32Array, signal?: AbortSignal) {
  if (mask.type === "brush" && !mask.points.length && !(mask.components?.length)) return;
  if (mask.exposure === 0 && mask.contrast === 0 && mask.saturation === 0) return;
  const bright = Math.max(0, 1 + mask.exposure / 100);
  const contrast = 1 + mask.contrast / 100;
  const sat = Math.max(0, 1 + mask.saturation / 100);
  const d = img.data;
  const tick = makeYielder(signal);
  for (let y = 0; y < img.h; y++) {
    await tick(y);
    for (let x = 0; x < img.w; x++) {
      const p = y * img.w + x, a = alpha[p];
      if (a <= 0.001) continue;
      const i = p * 4;
      let r = linearToSrgb(d[i]) * bright;
      let g = linearToSrgb(d[i + 1]) * bright;
      let b = linearToSrgb(d[i + 2]) * bright;
      r = (r - 0.5) * contrast + 0.5;
      g = (g - 0.5) * contrast + 0.5;
      b = (b - 0.5) * contrast + 0.5;
      const lum = lumEncoded(r, g, b);
      r = lum + (r - lum) * sat; g = lum + (g - lum) * sat; b = lum + (b - lum) * sat;
      d[i] += (srgbToLinear(r) - d[i]) * a;
      d[i + 1] += (srgbToLinear(g) - d[i + 1]) * a;
      d[i + 2] += (srgbToLinear(b) - d[i + 2]) * a;
    }
  }
}

/* ---------- healing / clone / content-aware fill approximation ---------- */
/**
 * Content fill (approximation, not generative AI): sample the ring of
 * pixels just outside the spot, average it into angular sectors, then
 * fill the disc by interpolating those sector colours toward the ring
 * average at the centre, with deterministic noise so it is not flat.
 * Works in linear float, so healed highlights are not clipped.
 */
async function applyHeals(img: FloatImage, e: Edits, crop: CropFractions, signal?: AbortSignal) {
  if (!e.heals.length) return;
  const { w, h } = img;
  const snapshot = cloneFloat(img);
  const sd = snapshot.data, d = img.data;
  const fullWidthPx = w / Math.max(1e-9, crop.w);
  for (const spot of e.heals) {
    checkAbort(signal);
    const dest = fullFrameToCrop(spot, crop);
    const src = fullFrameToCrop({ x: spot.sx, y: spot.sy }, crop);
    const dx = (dest.x / 100) * w, dy = (dest.y / 100) * h;
    const sx = (src.x / 100) * w, sy = (src.y / 100) * h;
    const r = Math.max(2, (spot.r / 100) * fullWidthPx);
    const mode = spot.mode === "content" || (spot.mode === "heal" && e.enhance.contentAware)
      ? "content" : spot.mode;
    const feather = Math.max(0.02, spot.feather / 100);
    const strength = mode === "content"
      ? clamp01((spot.strength ?? e.enhance.contentAwareStrength) / 100) : 1;
    // Content-fill sector colours from the ring around the destination.
    let sectorColor: number[][] | null = null, ringAvg = [0, 0, 0];
    if (mode === "content") {
      const SECTORS = 36;
      const sums = Array.from({ length: SECTORS }, () => [0, 0, 0, 0]);
      let an = 0;
      const pad = Math.ceil(r * 1.65);
      for (let y = Math.max(0, Math.floor(dy - pad)); y <= Math.min(h - 1, Math.ceil(dy + pad)); y++) {
        for (let x = Math.max(0, Math.floor(dx - pad)); x <= Math.min(w - 1, Math.ceil(dx + pad)); x++) {
          const dist = Math.hypot(x - dx, y - dy);
          if (dist < r * 1.08 || dist > r * 1.65) continue;
          const i = (y * w + x) * 4;
          const sector = ((Math.floor(((Math.atan2(y - dy, x - dx) + Math.PI) / (2 * Math.PI)) * SECTORS) % SECTORS) + SECTORS) % SECTORS;
          sums[sector][0] += sd[i]; sums[sector][1] += sd[i + 1];
          sums[sector][2] += sd[i + 2]; sums[sector][3]++;
          ringAvg[0] += sd[i]; ringAvg[1] += sd[i + 1]; ringAvg[2] += sd[i + 2]; an++;
        }
      }
      if (an) ringAvg = ringAvg.map((v) => v / an); else ringAvg = [0.18, 0.18, 0.18];
      sectorColor = sums.map((s) => s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : ringAvg);
    }
    // Heal softens the copied texture with a small blur of the patch.
    let patch: FloatImage | null = null;
    if (mode === "heal") {
      const size = Math.max(4, Math.round(r * 2));
      patch = newFloatImage(size, size);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const o = (y * size + x) * 4;
        for (let ch = 0; ch < 4; ch++)
          patch.data[o + ch] = bilinearChannel(sd, w, h, 4, ch, sx - r + x, sy - r + y, true).value;
      }
      patch = await blurFloat(patch, Math.max(1, r * 0.08), signal);
    }
    const x0 = Math.max(0, Math.floor(dx - r)), x1 = Math.min(w - 1, Math.ceil(dx + r));
    const y0 = Math.max(0, Math.floor(dy - r)), y1 = Math.min(h - 1, Math.ceil(dy + r));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dist = Math.hypot(x - dx, y - dy) / r;
        if (dist > 1) continue;
        const a = featherAlpha(dist, feather * 100) * strength;
        if (a <= 0.001) continue;
        const o = (y * w + x) * 4;
        let pr: number, pg: number, pb: number;
        if (mode === "content" && sectorColor) {
          const SECTORS = sectorColor.length;
          const angle = ((Math.atan2(y - dy, x - dx) + Math.PI) / (2 * Math.PI)) * SECTORS;
          const s0 = Math.floor(angle) % SECTORS, s1 = (s0 + 1) % SECTORS, f = angle - Math.floor(angle);
          const noise = (Math.sin(x * 12.9898 + y * 78.233) * 43758.5453 % 1) * 0.012;
          const edge = [0, 1, 2].map((ch) => sectorColor![s0][ch] * (1 - f) + sectorColor![s1][ch] * f);
          pr = ringAvg[0] + (edge[0] - ringAvg[0]) * dist + noise;
          pg = ringAvg[1] + (edge[1] - ringAvg[1]) * dist + noise;
          pb = ringAvg[2] + (edge[2] - ringAvg[2]) * dist + noise;
        } else if (patch) {
          const px = clamp(Math.round(x - (dx - r)), 0, patch.w - 1);
          const py = clamp(Math.round(y - (dy - r)), 0, patch.h - 1);
          const pi = (py * patch.w + px) * 4;
          pr = patch.data[pi]; pg = patch.data[pi + 1]; pb = patch.data[pi + 2];
        } else { // clone: copy as-is, bilinear
          pr = bilinearChannel(sd, w, h, 4, 0, sx + (x - dx), sy + (y - dy), true).value;
          pg = bilinearChannel(sd, w, h, 4, 1, sx + (x - dx), sy + (y - dy), true).value;
          pb = bilinearChannel(sd, w, h, 4, 2, sx + (x - dx), sy + (y - dy), true).value;
        }
        d[o] += (pr - d[o]) * a;
        d[o + 1] += (pg - d[o + 1]) * a;
        d[o + 2] += (pb - d[o + 2]) * a;
      }
    }
  }
}
function applyRedEye(img: FloatImage, e: Edits, crop: CropFractions) {
  if (!e.redeye.length) return;
  const { w, h } = img, d = img.data;
  const fullWidthPx = w / Math.max(1e-9, crop.w);
  for (const spot of e.redeye) {
    const c = fullFrameToCrop(spot, crop);
    const cx = (c.x / 100) * w, cy = (c.y / 100) * h;
    const r = Math.max(2, (spot.r / 100) * fullWidthPx);
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (Math.hypot(x - cx, y - cy) > r) continue;
      const i = (y * w + x) * 4;
      const rE = linearToSrgb(d[i]), gE = linearToSrgb(d[i + 1]), bE = linearToSrgb(d[i + 2]);
      const lum = lumEncoded(rE, gE, bE);
      if (rE > lum * 1.25 && rE > 0.24) {
        d[i] = srgbToLinear(lum * 0.72);
        d[i + 1] = srgbToLinear(gE * 0.82);
        d[i + 2] = srgbToLinear(bE * 0.82);
      }
    }
  }
}

/**
 * Smooth, monotonic Highlights/Shadows curve. Each control peaks inside
 * its tonal region and returns to zero at the nearest rail, so cloud
 * detail and true blacks survive even at +/-100 and brighter tones stay
 * brighter than darker tones. Exported for verification.
 */
export function toneCurveDelta(lum: number, basic: Edits["basic"]): number {
  const l = clamp01(lum);
  const g = (x: number, p: number, a = 1.5) =>
    x <= 0 ? 0 : Math.pow(x / p, a) * Math.exp(a * (1 - x / p));
  return (basic.shadows / 100) * 0.12 * g(l, 0.10, 1.2)
    + (basic.blacks / 100) * 0.08 * g(l, 0.12)
    + (basic.highlights / 100) * 0.16 * g(1 - l, 0.22)
    + (basic.whites / 100) * 0.08 * g(1 - l, 0.12)
    - (basic.dehaze / 100) * 0.035 * g(l, 0.3);
}

/* ---------- global float pass: exposure / WB / tone / curves / colour ---------- */
async function globalPass(img: FloatImage, e: Edits, signal?: AbortSignal) {
  const { basic, grading, calibration } = e;
  const gradingOn = grading.shadows.saturation > 0 || grading.midtones.saturation > 0
    || grading.highlights.saturation > 0;
  const hslOn = HSL_BANDS.some((b) => {
    const v = grading.hsl[b]; return v.hue || v.saturation || v.luminance;
  });
  const curveOn = (["rgb", "r", "g", "b"] as const).some((ch) => !isIdentityCurve(e.curves[ch]));
  const toneOn = [basic.temp, basic.tint, basic.highlights, basic.shadows, basic.whites,
    basic.blacks, basic.dehaze, basic.vibrance].some((v) => v !== 0);
  const calibOn = Object.values(calibration).some((v) => v !== 0);
  if (!e.exposure && !e.contrast && !e.saturation && !toneOn && !calibOn
      && !curveOn && !gradingOn && !hslOn) return;
  const curveRgb = makeCurveEvaluator(e.curves.rgb);
  const curveR = makeCurveEvaluator(e.curves.r);
  const curveG = makeCurveEvaluator(e.curves.g);
  const curveB = makeCurveEvaluator(e.curves.b);
  const zones = [grading.shadows, grading.midtones, grading.highlights].map((z) => ({
    rgb: hslToRgb(z.hue, 1, 0.5), amt: (z.saturation / 100) * 0.55,
  }));
  const spread = 0.55 + ((grading.blending ?? 50) / 100) * 0.9;
  const shift = ((grading.balance ?? 0) / 100) * 0.2;
  const centres = [0 + shift, 0.5 + shift, 1 + shift];
  const widths = [0.4545 * spread, 0.4167 * spread, 0.4545 * spread];
  // Exposure: slider +100 doubles encoded brightness ≈ ×4 linear.
  const exposureGain = Math.pow(Math.max(0, 1 + e.exposure / 100), 2.2);
  const contrastSlope = 1 + e.contrast / 100;
  const satFactor = Math.max(0, 1 + e.saturation / 100);
  const d = img.data;
  const tick = makeYielder(signal);
  for (let y = 0; y < img.h; y++) {
    await tick(y);
    for (let x = 0; x < img.w; x++) {
      const i = (y * img.w + x) * 4;
      if (d[i + 3] <= 0) continue;
      let r = d[i], g = d[i + 1], b = d[i + 2];
      /* White balance + calibration gains in linear light, BEFORE any
         clipping: a warm cast can be removed from highlights that an
         8-bit bake would already have clipped to white. */
      r *= exposureGain * (1 + basic.temp / 160 + calibration.redSat / 400);
      b *= exposureGain * Math.max(0.05, 1 - basic.temp / 160 + calibration.blueSat / 400);
      g *= exposureGain * (1 + basic.tint / 220 + calibration.greenSat / 400);
      /* Highlights/shadows/whites/blacks on encoded luminance, scaling
         linear channels together (hue-preserving). Values above white
         are pulled back by negative Highlights instead of clipping. */
      let lumE = lumEncoded(linearToSrgb(r), linearToSrgb(g), linearToSrgb(b));
      const delta = toneCurveDelta(Math.min(lumE, 1.15), basic)
        + (lumE > 1 ? (basic.highlights / 100) * 0.35 * Math.min(0.6, lumE - 1) : 0);
      if (delta && lumE > 0.001) {
        const target = Math.max(0, lumE + delta);
        const scale = Math.pow(target / lumE, 2.2);
        r *= scale; g *= scale; b *= scale;
      }
      // Encoded-space adjustments (float, unclipped).
      let er = linearToSrgb(r), eg = linearToSrgb(g), eb = linearToSrgb(b);
      if (basic.dehaze) {
        // Contrast around an encoded airlight estimate: positive dehaze
        // pushes haze-grey toward saturation/dark, negative adds haze.
        // (Doing this in linear light around 0.55 crushed shadows.)
        const f = 1 + basic.dehaze / 220, air = 0.72;
        er = (er - air) * f + air; eg = (eg - air) * f + air; eb = (eb - air) * f + air;
      }
      // Calibration hue: rotate each primary toward its neighbour,
      // weighted by that primary's dominance (neutrals stay neutral).
      if (calibration.redHue || calibration.greenHue || calibration.blueHue) {
        const mx = Math.max(er, eg, eb), mn = Math.min(er, eg, eb);
        const spread = Math.max(0, mx - mn);
        if (spread > 0.01) {
          const wr = Math.max(0, er - Math.max(eg, eb)) / spread;
          const wg = Math.max(0, eg - Math.max(er, eb)) / spread;
          const wb = Math.max(0, eb - Math.max(er, eg)) / spread;
          const kr = calibration.redHue / 100 * 0.18 * wr;
          const kg = calibration.greenHue / 100 * 0.18 * wg;
          const kb = calibration.blueHue / 100 * 0.18 * wb;
          const nr = er + (eg - er) * Math.max(0, kr) + (eb - er) * Math.max(0, -kr);
          const ng = eg + (eb - eg) * Math.max(0, kg) + (er - eg) * Math.max(0, -kg);
          const nb = eb + (er - eb) * Math.max(0, kb) + (eg - eb) * Math.max(0, -kb);
          er = nr; eg = ng; eb = nb;
        }
      }
      if (calibration.shadowTint) {
        const wgt = Math.max(0, 1 - lumEncoded(er, eg, eb) * 2.4)
          * calibration.shadowTint / 100 * 0.1;
        er += wgt; eb -= wgt;
      }
      if (e.contrast) {
        er = (er - 0.5) * contrastSlope + 0.5;
        eg = (eg - 0.5) * contrastSlope + 0.5;
        eb = (eb - 0.5) * contrastSlope + 0.5;
      }
      if (e.saturation || basic.vibrance) {
        lumE = lumEncoded(er, eg, eb);
        const mx = Math.max(er, eg, eb), mn = Math.min(er, eg, eb);
        const sat = mx > 0 ? (mx - mn) / mx : 0;
        const f = satFactor * (1 + (basic.vibrance / 100) * (1 - clamp01(sat)) * 0.9);
        er = lumE + (er - lumE) * f;
        eg = lumE + (eg - lumE) * f;
        eb = lumE + (eb - lumE) * f;
      }
      if (hslOn) {
        const [hh, ss, ll] = rgbToHsl(er, eg, eb);
        if (ss > 0.02) {
          let dh = 0, ds = 0, dl = 0;
          for (const band of HSL_BANDS) {
            const v = grading.hsl[band];
            if (!v.hue && !v.saturation && !v.luminance) continue;
            const weight = Math.max(0, 1 - hueDistance(hh, BAND_CENTRES[band]) / 55);
            dh += (v.hue / 100) * 45 * weight;
            ds += (v.saturation / 100) * weight;
            dl += (v.luminance / 100) * 0.35 * weight;
          }
          const [nr, ng, nb] = hslToRgb(hh + dh,
            clamp01(ss * (1 + ds)),
            clamp01(ll + dl * (ll < 0.5 ? ll : 1 - ll) * 2));
          // Preserve above-white / below-black excursion magnitude.
          const mxE = Math.max(er, eg, eb), mnE = Math.min(er, eg, eb);
          const exc = mxE > 1 ? mxE : 1;
          const below = mnE < 0 ? mnE : 0;
          er = nr * exc + below * (1 - nr);
          eg = ng * exc + below * (1 - ng);
          eb = nb * exc + below * (1 - nb);
        }
      }
      if (gradingOn) {
        lumE = lumEncoded(er, eg, eb);
        for (let zi = 0; zi < 3; zi++) {
          const weight = Math.max(0, 1 - Math.abs(lumE - centres[zi]) / widths[zi]);
          const a = weight * zones[zi].amt * (zi === 1 ? 0.6 : 1);
          if (!a) continue;
          er += (zones[zi].rgb[0] - er) * a;
          eg += (zones[zi].rgb[1] - eg) * a;
          eb += (zones[zi].rgb[2] - eb) * a;
        }
      }
      if (curveOn) {
        // Curves operate on encoded 0..255 float; above-white values
        // are extrapolated by the end segment, not clipped to 255.
        er = curveRgb(curveR(er * 255)) / 255;
        eg = curveRgb(curveG(eg * 255)) / 255;
        eb = curveRgb(curveB(eb * 255)) / 255;
      }
      d[i] = srgbToLinear(er); d[i + 1] = srgbToLinear(eg); d[i + 2] = srgbToLinear(eb);
    }
  }
}

/* ---------- detail overlays: clarity / texture / sharpen / noise ---------- */
async function detailPass(img: FloatImage, e: Edits, signal?: AbortSignal) {
  const { basic, detail, enhance } = e;
  const unit = Math.max(0.5, Math.min(img.w, img.h) / 900);
  const blendBlur = async (radius: number, amount: number, mode: "overlay" | "soft" | "normal",
    saturationScale = 1) => {
    if (!amount) return;
    const blurred = await blurFloat(img, radius, signal);
    const a = Math.min(1, Math.abs(amount));
    const d = img.data, bd = blurred.data;
    for (let i = 0; i < d.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) {
        let bv = bd[i + ch];
        if (saturationScale !== 1) {
          const lum = 0.2126 * bd[i] + 0.7152 * bd[i + 1] + 0.0722 * bd[i + 2];
          bv = lum + (bv - lum) * saturationScale;
        }
        if (mode === "normal") {
          d[i + ch] += (bv - d[i + ch]) * a;
        } else {
          // Unsharp-style: move away from (overlay) or toward (soft)
          // the blurred version, in linear light.
          const diff = d[i + ch] - bv;
          d[i + ch] += (mode === "overlay" ? diff : -diff) * a;
        }
      }
    }
  };
  if (basic.clarity) await blendBlur(6 * unit, basic.clarity / 130,
    basic.clarity > 0 ? "overlay" : "soft");
  if (basic.texture) await blendBlur(1.6 * unit, basic.texture / 160,
    basic.texture > 0 ? "overlay" : "soft");
  if (detail.sharpen) await blendBlur(Math.max(0.6, detail.radius * unit), detail.sharpen / 180, "overlay");
  if (detail.noise) await blendBlur(1.2 * unit, detail.noise / 130, "normal");
  if (detail.noiseColor) await blendBlur(2.4 * unit, detail.noiseColor / 160, "normal", 0.35);
  // Enhance approximations: denoise is a blur blend; enhanceSharpen an
  // unsharp mask. Neither is an AI model and neither invents detail.
  if (enhance.denoise) await blendBlur((0.8 + enhance.denoise / 45) * unit,
    enhance.denoise / 125, "normal", 0.96);
  if (enhance.enhanceSharpen) await blendBlur(0.9 * unit, enhance.enhanceSharpen / 140, "overlay");
}

/* ---------- warps: lens / geometry (bilinear, transparent outside) ---------- */
function samplePremultiplied(
  img: FloatImage, x: number, y: number, out: Float32Array, o: number,
) {
  if (x < -0.5 || y < -0.5 || x > img.w - 0.5 || y > img.h - 0.5) {
    out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
    return;
  }
  const cx = clamp(x, 0, img.w - 1), cy = clamp(y, 0, img.h - 1);
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const x1 = Math.min(img.w - 1, x0 + 1), y1 = Math.min(img.h - 1, y0 + 1);
  const fx = cx - x0, fy = cy - y0;
  const acc = [0, 0, 0, 0];
  const taps: [number, number, number][] = [
    [x0, y0, (1 - fx) * (1 - fy)], [x1, y0, fx * (1 - fy)],
    [x0, y1, (1 - fx) * fy], [x1, y1, fx * fy],
  ];
  for (const [tx, ty, weight] of taps) {
    const i = (ty * img.w + tx) * 4, a = img.data[i + 3] * weight;
    acc[0] += img.data[i] * a; acc[1] += img.data[i + 1] * a;
    acc[2] += img.data[i + 2] * a; acc[3] += a;
  }
  out[o + 3] = acc[3];
  for (let ch = 0; ch < 3; ch++) out[o + ch] = acc[3] > 1e-6 ? acc[ch] / acc[3] : 0;
}
async function warpFloat(
  img: FloatImage, outW: number, outH: number,
  map: (x: number, y: number) => [number, number] | null,
  signal?: AbortSignal,
): Promise<FloatImage> {
  const out = newFloatImage(outW, outH);
  const tick = makeYielder(signal);
  for (let y = 0; y < outH; y++) {
    await tick(y);
    for (let x = 0; x < outW; x++) {
      const src = map(x, y);
      const o = (y * outW + x) * 4;
      if (!src) { out.data[o + 3] = 0; continue; }
      samplePremultiplied(img, src[0], src[1], out.data, o);
    }
  }
  return out;
}
/** Lens distortion / chromatic aberration / lens vignette. The optical
 *  centre is the FULL frame centre mapped through the crop, not the
 *  crop centre, so cropping does not move the correction. */
async function lensPass(img: FloatImage, e: Edits, crop: CropFractions, signal?: AbortSignal): Promise<FloatImage> {
  const { lens } = e;
  if (!lens.distortion && !lens.chromatic && !lens.vignette) return img;
  const centreX = ((0.5 - crop.x) / Math.max(1e-9, crop.w)) * img.w;
  const centreY = ((0.5 - crop.y) / Math.max(1e-9, crop.h)) * img.h;
  const maxR = Math.hypot(Math.max(centreX, img.w - centreX),
    Math.max(centreY, img.h - centreY)) || 1;
  const out = newFloatImage(img.w, img.h);
  const tick = makeYielder(signal);
  for (let y = 0; y < img.h; y++) {
    await tick(y);
    for (let x = 0; x < img.w; x++) {
      const o = (y * img.w + x) * 4;
      const pts = lensSamplePoint(x, y, img.w, img.h,
        lens.distortion, lens.chromatic, centreX, centreY);
      const a = bilinearChannel(img.data, img.w, img.h, 4, 3, pts.g[0], pts.g[1]);
      if (!a.inside) { out.data[o + 3] = 0; continue; }
      out.data[o + 3] = a.value;
      const samples: [number, number][] = [pts.r, pts.g, pts.b];
      for (let ch = 0; ch < 3; ch++) {
        const s = bilinearChannel(img.data, img.w, img.h, 4, ch,
          samples[ch][0], samples[ch][1]);
        out.data[o + ch] = s.inside ? s.value : 0;
      }
      if (lens.vignette) {
        const r2 = ((x - centreX) / maxR) ** 2 + ((y - centreY) / maxR) ** 2;
        const f = 1 + (lens.vignette / 100) * 0.75 * Math.min(1, r2 * 1.6);
        out.data[o] *= f; out.data[o + 1] *= f; out.data[o + 2] *= f;
      }
    }
  }
  return out;
}
/** Flip / rotate / straighten (one affine warp) then perspective
 *  (homography warp). Outside the warped frame is transparent, not
 *  the old flat #888 fill. */
async function geometryPass(img: FloatImage, e: Edits, signal?: AbortSignal): Promise<FloatImage> {
  const t = e.transform;
  let cur = img;
  if (e.flipH || e.flipV || e.rotate || e.straighten) {
    const swap = e.rotate === 90 || e.rotate === 270;
    const outW = swap ? cur.h : cur.w, outH = swap ? cur.w : cur.h;
    const cover = e.straighten ? straightenCoverScale(outW, outH, e.straighten) : 1;
    const rot = (e.rotate * Math.PI) / 180;
    const str = (e.straighten * Math.PI) / 180;
    const src = cur;
    cur = await warpFloat(src, outW, outH, (x, y) => {
      // Undo straighten (rotate back, un-cover), in output frame.
      let dx = x - (outW - 1) / 2, dy = y - (outH - 1) / 2;
      if (e.straighten) {
        const c = Math.cos(-str), s = Math.sin(-str);
        const ndx = (c * dx - s * dy) / cover, ndy = (s * dx + c * dy) / cover;
        dx = ndx; dy = ndy;
      }
      // Undo rotate, then flips (forward was flip, then rotate).
      if (e.rotate) {
        const c = Math.cos(-rot), s = Math.sin(-rot);
        const ndx = c * dx - s * dy, ndy = s * dx + c * dy;
        dx = ndx; dy = ndy;
      }
      if (e.flipH) dx = -dx;
      if (e.flipV) dy = -dy;
      return [dx + (src.w - 1) / 2, dy + (src.h - 1) / 2];
    }, signal);
  }
  if (t.vertical || t.horizontal || t.scale !== 100) {
    const inv = perspectiveInverse(t.vertical, t.horizontal, t.scale);
    if (inv) {
      const src = cur;
      cur = await warpFloat(src, src.w, src.h, (x, y) => {
        const uv = inv((x + 0.5) / src.w, (y + 0.5) / src.h);
        return uv ? [uv[0] * src.w - 0.5, uv[1] * src.h - 0.5] : null;
      }, signal);
    }
  }
  return cur;
}
/** Creative vignette + grain. Grain cell size scales with output size
 *  (grainCellSize) so preview and export grain match relatively. */
async function effectsPass(img: FloatImage, e: Edits, signal?: AbortSignal) {
  const { effects } = e;
  if (!effects.vignette && !effects.grain) return;
  const { w, h, data } = img;
  const cx = w / 2, cy = h / 2, maxR = Math.hypot(cx, cy) || 1;
  const cell = grainCellSize(effects.grainSize, Math.max(w, h));
  const tick = makeYielder(signal);
  for (let y = 0; y < h; y++) {
    await tick(y);
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] <= 0) continue;
      if (effects.vignette) {
        const r = Math.hypot(x - cx, y - cy) / maxR;
        const mid = effects.vignetteMidpoint / 100;
        const feather = Math.max(0.08, effects.vignetteFeather / 100);
        const fall = clamp01((r - mid * 0.72) / feather);
        const f = 1 + (effects.vignette / 100) * 0.8 * fall * fall;
        data[i] *= f; data[i + 1] *= f; data[i + 2] *= f;
      }
      if (effects.grain) {
        const n = grainValue(Math.floor(x / cell), Math.floor(y / cell),
          effects.grainRoughness) * (effects.grain / 100) * 0.55;
        for (let ch = 0; ch < 3; ch++) {
          const enc = linearToSrgb(data[i + ch]);
          // Grain is strongest in midtones, gentler at the rails.
          const weight = 1 - Math.abs(clamp01(enc) - 0.5) * 0.9;
          data[i + ch] = srgbToLinear(enc + n * weight);
        }
      }
    }
  }
}

/** The crop window renderEdited uses, as fractions (ratio = width/height). */
export function cropFractionsFor(e: Edits, ratio: number): CropFractions {
  const W = Math.max(0.05, ratio), H = 1;
  let cw = W, ch = H, cx = 0, cy = 0;
  if (e.aspect === "free" && e.cropRect) {
    cw = clamp((e.cropRect.w / 100) * W, 0.01, W);
    ch = clamp((e.cropRect.h / 100) * H, 0.01, H);
    cx = clamp((e.cropRect.x / 100) * W, 0, W - cw);
    cy = clamp((e.cropRect.y / 100) * H, 0, H - ch);
  } else {
    const target = aspectValue(e.aspect);
    if (target) { if (cw / ch > target) cw = ch * target; else ch = cw / target; }
    const zoom = clamp(e.zoom || 1, 1, 3);
    cw /= zoom; ch /= zoom;
    cx = clamp((e.focalX / 100) * W - cw / 2, 0, W - cw);
    cy = clamp((e.focalY / 100) * H - ch / 2, 0, H - ch);
  }
  return { x: cx / W, y: cy / H, w: cw / W, h: ch / H };
}

/* ---------- full render (preview / export / publish) ---------- */
async function renderFloatImage(
  photo: Photo, maxDim: number, options: RenderOptions, warnings: string[],
): Promise<FloatImage> {
  const signal = options.signal;
  checkAbort(signal);
  const e = normalizeEdits(photo.edits, warnings);
  const img = await loadImage(photo.src);
  checkAbort(signal);
  const crop = cropFractionsFor(e, img.naturalWidth / Math.max(1, img.naturalHeight));
  const cx = crop.x * img.naturalWidth, cy = crop.y * img.naturalHeight;
  const cw = Math.max(1, crop.w * img.naturalWidth), ch = Math.max(1, crop.h * img.naturalHeight);
  /* Pixel-level edits are capped so export stays responsive on a phone;
     the cap is reported, never silent. */
  const advanced = hasAdvancedEdits(e) && !options.nativeOriginal;
  const capLong = advanced ? Math.min(maxDim, 3000) : maxDim;
  const budget = renderPixelBudget();
  const capped = capDimensions(cw, ch, capLong, budget);
  if (capped.capped && ((advanced && Math.max(cw, ch) > 3000) || cw * ch > budget))
    warnings.push(advanced && Math.max(cw, ch) > 3000
      ? `Render capped at ${capped.width} × ${capped.height} (advanced edits cap the long edge at 3000px); the stored photo is ${img.naturalWidth} × ${img.naturalHeight}.`
      : `Render capped at ${capped.width} × ${capped.height} by the ${Math.round(budget / 1e6)}MP working-area limit for this device.`);
  if (photo.raw?.fullWidth && photo.raw.fullWidth > img.naturalWidth &&
      !options.nativeOriginal)
    warnings.push(photo.originalPathname || photo.raw.originalPathname
      ? `RAW native size is ${photo.raw.fullWidth} × ${photo.raw.fullHeight ?? "?"}; ` +
        `this render used the ${img.naturalWidth} × ${img.naturalHeight} working copy ` +
        `(export re-decodes the retained original).`
      : `RAW native size is ${photo.raw.fullWidth} × ${photo.raw.fullHeight ?? "?"} but only the ` +
        `${img.naturalWidth} × ${img.naturalHeight} working copy is stored; export cannot exceed the working copy.`);
  if (photo.raw?.placeholder)
    warnings.push("This RAW photo is a placeholder frame with no decoded image data.");
  const canvas = makeCanvas(capped.width, capped.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  // No CSS filter bake: exposure/contrast/saturation run in float below.
  ctx.drawImage(img, cx, cy, cw, ch, 0, 0, canvas.width, canvas.height);
  let float = canvasToFloat(canvas);
  applyRedEye(float, e, crop);
  await applyHeals(float, e, crop, signal);
  await globalPass(float, e, signal);
  if (e.masks.length) {
    // Same pre-mask base for range/approx detection — cloned only when
    // a mask actually needs it (shape/seg masks skip the extra buffer).
    const maskBase = e.masks.some((m) => !m.seg && isApproxMaskType(m.type))
      ? cloneFloat(float) : undefined;
    for (const mask of e.masks) {
      checkAbort(signal);
      const segImg = mask.seg ? await loadImage(mask.seg.png).catch(() => null) : null;
      if (mask.seg && !segImg)
        warnings.push(`Segmentation data for "${mask.name}" could not be loaded; mask skipped.`);
      const alpha = maskAlpha(mask, float.w, float.h, maskBase, segImg, crop, signal);
      await applyMask(float, mask, alpha, signal);
    }
  }
  await detailPass(float, e, signal);
  float = await lensPass(float, e, crop, signal);
  float = await geometryPass(float, e, signal);
  await effectsPass(float, e, signal);
  return float;
}

const bytesToBase64 = (bytes: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 32768)
    s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
};
async function deflateBytes(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([bytes as BlobPart]).stream()
      .pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch { return null; }
}

/**
 * Render the edited photo. Existing callers pass (photo) or
 * (photo, maxDim); the optional third argument adds export-time
 * watermark / colour-space / upscale / quality / cancellation without
 * changing stored edits. Returns blob + dataUrl as before, plus
 * `warnings` (caps, disabled colour spaces, RAW working-copy limits)
 * that the UI should surface. Upscale draws the finished float image
 * at 2x with bilinear interpolation — larger file, no invented detail.
 */
export async function renderEdited(
  photo: Photo, maxDim = 4000, options: RenderOptions = {},
): Promise<{ blob: Blob; dataUrl: string; warnings: string[] }> {
  const warnings: string[] = [];
  const warn = (msg: string) => {
    if (!warnings.includes(msg)) warnings.push(msg);
    options.onWarning?.(msg);
  };
  const signal = options.signal;
  let float = await renderFloatImage(photo, maxDim, options, warnings);
  warnings.forEach((msg) => options.onWarning?.(msg));
  const e = normalizeEdits(photo.edits);
  if (options.colorSpace && options.colorSpace !== "srgb")
    warn(`${options.colorSpace === "display-p3" ? "Display P3" : "Adobe RGB"} export is disabled: ` +
      "this renderer cannot honestly tag those colour spaces, so the file is sRGB with an embedded sRGB ICC profile.");
  // Final size first: compute the delivered dimensions (upscale, then
  // long-edge, then area/long caps) and resize ONCE from the working
  // buffer — never materialise a huge upscaled intermediate only to
  // shrink it again.
  const upscale = options.upscale ?? e.enhance.upscale;
  let targetW = float.w * upscale, targetH = float.h * upscale;
  const longEdge = Math.round(options.longEdge || 0);
  if (longEdge > 0 && Math.max(targetW, targetH) > longEdge) {
    const k = longEdge / Math.max(targetW, targetH);
    targetW = Math.round(targetW * k); targetH = Math.round(targetH * k);
  }
  const finalBudget = finalPixelBudget();
  const finalCap = capDimensions(targetW, targetH, MAX_FINAL_LONG_EDGE, finalBudget);
  if (finalCap.capped) {
    warn(`Final size capped at ${finalCap.width} × ${finalCap.height} ` +
      `(${MAX_FINAL_LONG_EDGE}px long edge / ${Math.round(finalBudget / 1e6)}MP area limit for this device).`);
    targetW = finalCap.width; targetH = finalCap.height;
  }
  if (targetW !== float.w || targetH !== float.h)
    float = await resizeFloat(float, targetW, targetH, signal);
  /* Output sharpening at the delivered size: unsharp mask in linear
     light. Print gets a stronger amount than screen. */
  const sharpenTarget = options.outputSharpen || "none";
  const sharpenAmount = clamp(options.outputSharpenAmount ?? 50, 0, 100);
  if (sharpenTarget !== "none" && sharpenAmount > 0 && float.w > 2 && float.h > 2) {
    const blurred = await blurFloat(float, 1, signal);
    const k = (sharpenAmount / 100) * (sharpenTarget === "print" ? 0.85 : 0.5);
    for (let i = 0; i < float.data.length; i += 4)
      for (let ch = 0; ch < 3; ch++)
        float.data[i + ch] += (float.data[i + ch] - blurred.data[i + ch]) * k;
  }
  checkAbort(signal);
  const format = options.format || "jpeg";
  const mime = format === "png" ? "image/png" : format === "webp" ? "image/webp" : "image/jpeg";
  const canvas = floatToCanvas(float, format === "jpeg");
  if (options.watermarkText?.trim()) {
    drawWatermark(canvas, options.watermarkText, {
      opacity: options.watermarkOpacity, position: options.watermarkPosition,
    });
  }
  const quality = clamp(options.quality ?? 0.92, 0.1, 1);
  let blob = await new Promise<Blob>((res, rej) =>
    canvas.toBlob((b) => b && b.size ? res(b)
      : rej(new Error("Export failed: the browser could not encode that image. Try a smaller size.")), mime, quality));
  checkAbort(signal);
  // Embed the sRGB ICC profile so the file is honestly tagged.
  let bytes: Uint8Array = new Uint8Array(await blob.arrayBuffer());
  const profile = buildSrgbIccProfile();
  if (format === "jpeg") {
    bytes = insertJpegIcc(bytes, profile);
  } else if (format === "png") {
    const compressed = await deflateBytes(profile);
    if (compressed) bytes = insertPngIcc(bytes, compressed);
    else warn("Could not embed the sRGB ICC profile in this PNG (no CompressionStream); file is untagged sRGB.");
  } else {
    warn("WebP export is untagged sRGB (ICC embedding is not implemented for WebP here).");
  }
  blob = new Blob([bytes as BlobPart], { type: mime });
  return { blob, dataUrl: `data:${mime};base64,${bytesToBase64(bytes)}`, warnings };
}

/** Render several photos strictly sequentially (batch export). */
export async function renderEditedSequential(
  photos: Photo[], maxDim: number, options: RenderOptions,
  onEach: (photo: Photo, result: { blob: Blob; dataUrl: string; warnings: string[] },
    index: number) => void | Promise<void>,
): Promise<void> {
  await renderSequential(photos, async (photo, index) => {
    const result = await renderEdited(photo, maxDim, options);
    await onEach(photo, result, index);
  }, options.signal);
}

/** Histogram from the float render directly (no JPEG round-trip).
 *  Transparent pixels are excluded; clip percentages count any
 *  channel at the rail. */
export async function histogramData(photo: Photo): Promise<{
  r: number[]; g: number[]; b: number[]; lum: number[];
  shadowClip: number; highlightClip: number;
}> {
  const warnings: string[] = [];
  const float = await renderFloatImage(photo, 320, { upscale: 1 }, warnings);
  const r = new Array(256).fill(0), g = new Array(256).fill(0),
    b = new Array(256).fill(0), lum = new Array(256).fill(0);
  let shadows = 0, highlights = 0, total = 0;
  const d = float.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 0.5) continue;
    const er = Math.round(clamp01(linearToSrgb(d[i])) * 255);
    const eg = Math.round(clamp01(linearToSrgb(d[i + 1])) * 255);
    const eb = Math.round(clamp01(linearToSrgb(d[i + 2])) * 255);
    r[er]++; g[eg]++; b[eb]++;
    const l = Math.round(lumEncoded(er, eg, eb));
    lum[l]++; total++;
    if (er <= 2 || eg <= 2 || eb <= 2) shadows++;
    if (er >= 253 || eg >= 253 || eb >= 253) highlights++;
  }
  const pct = (n: number) => total ? (n / total) * 100 : 0;
  return { r, g, b, lum, shadowClip: pct(shadows), highlightClip: pct(highlights) };
}
