"use client";
/* Canvas rendering of the non-destructive edit stack.
 * Order: crop + light/color, healing/clone, local masks, then a pixel pass
 * for lens distortion / chromatic shift / vignette / color grading / HSL.
 * RAW imports are decoded with LibRaw WASM at import time (lib/rawdecode.ts)
 * or, when decode fails, show their embedded JPEG preview (lib/audit.ts);
 * either way editing works on the stored working copy.
 * Subject/sky/background/people masks with a `seg` payload use the real
 * SegFormer segmentation alpha stored on the mask (lib/segment.ts); older
 * masks without one use the labelled color/position heuristic below.
 * Content-aware fill, denoise/sharpen/upscale remain labelled
 * approximations built from blur blends, not AI models.
 * Originals are never modified. */
import {
  Edits, HSL_BANDS, Mask, MaskComponent, Photo, RenderOptions, aspectValue, filterCss, hasAdvancedEdits,
  isApproxMaskType, normalizeEdits,
} from "./types";
import { applyColorSpaceApprox, drawWatermark } from "./audit";

export type { RenderOptions } from "./types";

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}
const makeCanvas = (w: number, h: number) => {
  const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c;
};

/* ---------- color helpers ---------- */
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360 / 360;
  if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
}
const BAND_CENTRES: Record<string, number> = {
  red: 0, orange: 30, yellow: 60, green: 120, aqua: 180, blue: 240, purple: 275, magenta: 315,
};
const hueDistance = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

/* ---------- masks ---------- */
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / Math.max(1e-6, b - a)); return t * t * (3 - 2 * t);
};
/**
 * Approximate subject/sky/background/people masks. NOT AI segmentation:
 * each pixel of a downscaled copy is scored with color/luminance/position
 * heuristics, then thresholded (mask.threshold, higher = stricter) with a
 * feather-wide soft edge, and the small alpha map is scaled back up.
 * - sky: blue/cyan-dominant or bright pale pixels, weighted toward the top
 * - subject: centre-weighted pixels whose color differs from the frame edges
 * - background: the inverse of the subject score
 * - people: user ellipse zones (mask.zones, else points, else cx/cy/rx/ry),
 *   boosted where the hue looks skin-like; zones carry most of the weight
 */
function approxMaskAlpha(mask: Mask, base: HTMLCanvasElement): HTMLCanvasElement {
  const { width: w, height: h } = base;
  const sw = Math.max(8, Math.min(w, 512)), sh = Math.max(8, Math.round((h / w) * sw));
  const small = makeCanvas(sw, sh), sx = small.getContext("2d")!;
  sx.drawImage(base, 0, 0, sw, sh);
  const data = sx.getImageData(0, 0, sw, sh).data;
  // Average color of the frame border: the "background" reference.
  let br = 0, bg = 0, bb = 0, bn = 0;
  for (let x = 0; x < sw; x++) for (const y of [0, sh - 1]) {
    const i = (y * sw + x) * 4; br += data[i]; bg += data[i + 1]; bb += data[i + 2]; bn++;
  }
  for (let y = 0; y < sh; y++) for (const x of [0, sw - 1]) {
    const i = (y * sw + x) * 4; br += data[i]; bg += data[i + 1]; bb += data[i + 2]; bn++;
  }
  br /= bn; bg /= bn; bb /= bn;
  const zones = mask.type !== "people" ? []
    : mask.zones?.length ? mask.zones
    : mask.points.length ? mask.points.map((p) => ({ x: p.x, y: p.y, rx: p.r, ry: p.r * 1.4 }))
    : [{ x: mask.cx, y: mask.cy, rx: Math.max(8, mask.rx * 0.6), ry: Math.max(10, mask.ry * 0.8) }];
  const out = sx.createImageData(sw, sh), od = out.data;
  const threshold = (mask.threshold ?? 50) / 100;
  const soft = 0.08 + (mask.feather / 100) * 0.3;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const fx = x / sw, fy = y / sh;
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const [hue, sat] = rgbToHsl(r, g, b);
      let score = 0;
      if (mask.type === "sky" || mask.type === "subject" || mask.type === "background") {
        const blueDom = clamp01(((b - Math.max(r, g)) / 255) * 3 + (hue > 185 && hue < 265 ? 0.35 : 0));
        const paleBright = clamp01((lum - 0.55) * 1.6) * clamp01(1 - sat * 1.8);
        const skyScore = clamp01(Math.max(blueDom, paleBright * 0.8) * (1.15 - fy * 0.9));
        const edgeDist = clamp01(Math.hypot(r - br, g - bg, b - bb) / 190);
        const centre = Math.exp(-(((fx - 0.5) ** 2) / 0.09 + ((fy - 0.48) ** 2) / 0.11));
        const subjectScore = clamp01(centre * 0.55 + edgeDist * 0.45 + sat * 0.12 - skyScore * 0.35);
        score = mask.type === "sky" ? skyScore
          : mask.type === "subject" ? subjectScore : 1 - subjectScore;
      } else if (mask.type === "luminance") {
        // cx = target brightness 0..100, rx = range width; feather softens.
        const target = mask.cx / 100, range = Math.max(0.04, mask.rx / 100);
        score = clamp01(1 - Math.abs(lum - target) / range);
      } else if (mask.type === "color") {
        // angle = target hue, rx = hue range; gray pixels never match.
        const range = Math.max(8, mask.rx * 2.2);
        score = clamp01(1 - hueDistance(hue, mask.angle) / range) * clamp01(sat * 2.4);
      } else { // people
        let zoneScore = 0;
        for (const z of zones) {
          const d = ((fx * 100 - z.x) / Math.max(2, z.rx)) ** 2 + ((fy * 100 - z.y) / Math.max(2, z.ry)) ** 2;
          zoneScore = Math.max(zoneScore, Math.exp(-d * 1.15));
        }
        const skin = r > g && g > b && hue >= 8 && hue <= 48 && sat > 0.08 && sat < 0.75 && lum > 0.12
          ? 1 : 0;
        score = clamp01(zoneScore * (0.72 + skin * 0.38));
      }
      const a = smoothstep(threshold - soft, threshold + soft, score);
      od[i] = od[i + 1] = od[i + 2] = 255; od[i + 3] = Math.round(a * 255);
    }
  }
  sx.putImageData(out, 0, 0);
  const full = makeCanvas(w, h), fx2 = full.getContext("2d")!;
  fx2.imageSmoothingEnabled = true; fx2.imageSmoothingQuality = "high";
  fx2.drawImage(small, 0, 0, w, h);
  return full;
}
type ShapeGeom = { points: Mask["points"]; cx: number; cy: number; rx: number; ry: number; angle: number };
function shapeAlpha(type: "brush" | "radial" | "linear", geom: ShapeGeom, featherPct: number, w: number, h: number): HTMLCanvasElement {
  const c = makeCanvas(w, h), x = c.getContext("2d")!;
  const feather = Math.max(0.02, featherPct / 100);
  if (type === "brush") {
    for (const p of geom.points) {
      const px = (p.x / 100) * w, py = (p.y / 100) * h, r = Math.max(2, (p.r / 100) * w);
      const g = x.createRadialGradient(px, py, r * (1 - feather), px, py, r);
      g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(1, "rgba(255,255,255,0)");
      x.fillStyle = g; x.beginPath(); x.arc(px, py, r, 0, 7); x.fill();
    }
  } else if (type === "radial") {
    const cx = (geom.cx / 100) * w, cy = (geom.cy / 100) * h;
    const rx = Math.max(4, (geom.rx / 100) * w), ry = Math.max(4, (geom.ry / 100) * h);
    x.save(); x.translate(cx, cy); x.scale(1, ry / rx);
    const g = x.createRadialGradient(0, 0, rx * (1 - feather), 0, 0, rx);
    g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(1, "rgba(255,255,255,0)");
    x.fillStyle = g; x.beginPath(); x.arc(0, 0, rx, 0, 7); x.fill(); x.restore();
  } else {
    const rad = (geom.angle * Math.PI) / 180;
    const cx = (geom.cx / 100) * w, cy = (geom.cy / 100) * h;
    const half = Math.max(10, (geom.rx / 100) * Math.max(w, h) * (0.25 + feather));
    const dx = Math.cos(rad), dy = Math.sin(rad);
    const g = x.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
    g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(1, "rgba(255,255,255,0)");
    x.fillStyle = g; x.fillRect(0, 0, w, h);
  }
  return c;
}
/** Crop window as fractions of the full frame, for full-frame seg masks. */
export type CropFractions = { x: number; y: number; w: number; h: number };
/** The crop window renderEdited uses, as fractions (ratio = width/height). */
export function cropFractionsFor(e: Edits, ratio: number): CropFractions {
  const W = Math.max(0.05, ratio), H = 1;
  let cw = W, ch = H, cx = 0, cy = 0;
  if (e.aspect === "free" && e.cropRect) {
    cw = (e.cropRect.w / 100) * W; ch = (e.cropRect.h / 100) * H;
    cx = Math.min((e.cropRect.x / 100) * W, W - cw);
    cy = Math.min((e.cropRect.y / 100) * H, H - ch);
  } else {
    const target = aspectValue(e.aspect);
    if (target) { if (cw / ch > target) cw = ch * target; else ch = cw / target; }
    cw /= e.zoom; ch /= e.zoom;
    cx = Math.min(Math.max((e.focalX / 100) * W - cw / 2, 0), W - cw);
    cy = Math.min(Math.max((e.focalY / 100) * H - ch / 2, 0), H - ch);
  }
  return { x: cx / W, y: cy / H, w: cw / W, h: ch / H };
}
function maskAlpha(
  mask: Mask, w: number, h: number, base?: HTMLCanvasElement,
  segImg?: HTMLImageElement | null, crop?: CropFractions,
): HTMLCanvasElement {
  let c: HTMLCanvasElement;
  if (mask.seg && segImg) {
    // Real segmentation alpha, stored full-frame: draw only the cropped
    // window so it lines up with the cropped render. Feather blurs the
    // model's hard edge.
    c = makeCanvas(w, h);
    const x = c.getContext("2d")!;
    const cf = crop || { x: 0, y: 0, w: 1, h: 1 };
    const blur = (mask.feather / 100) * Math.min(w, h) * 0.02;
    if (blur > 0.3) x.filter = `blur(${blur.toFixed(1)}px)`;
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";
    x.drawImage(segImg,
      cf.x * segImg.naturalWidth, cf.y * segImg.naturalHeight,
      Math.max(1, cf.w * segImg.naturalWidth), Math.max(1, cf.h * segImg.naturalHeight),
      0, 0, w, h);
    x.filter = "none";
  }
  else if (isApproxMaskType(mask.type) && base) c = approxMaskAlpha(mask, base);
  else if (mask.type === "brush" || mask.type === "radial" || mask.type === "linear")
    c = shapeAlpha(mask.type, mask, mask.feather, w, h);
  else c = makeCanvas(w, h); // approx mask without a base renders empty
  const x = c.getContext("2d")!;
  for (const comp of mask.components || []) {
    const alpha = shapeAlpha(comp.type, comp, mask.feather, w, h);
    x.globalCompositeOperation = comp.mode === "subtract" ? "destination-out" : "source-over";
    x.drawImage(alpha, 0, 0);
  }
  x.globalCompositeOperation = "source-over";
  if (mask.invert) {
    const inv = makeCanvas(w, h), ix = inv.getContext("2d")!;
    ix.fillStyle = "#fff"; ix.fillRect(0, 0, w, h);
    ix.globalCompositeOperation = "destination-out"; ix.drawImage(c, 0, 0);
    return inv;
  }
  return c;
}
/** Red overlay preview of a mask (alpha = mask strength), for the editor. */
export async function maskOverlayUrl(
  mask: Mask, photo: Photo, aspect: number, crop?: CropFractions,
): Promise<string> {
  const w = 640, h = Math.max(80, Math.round(w / Math.max(0.2, aspect)));
  let base: HTMLCanvasElement | undefined;
  if (!mask.seg && isApproxMaskType(mask.type)) {
    try {
      const img = await loadImage(photo.src);
      base = makeCanvas(w, h);
      base.getContext("2d")!.drawImage(img, 0, 0, w, h);
    } catch { base = undefined; }
  }
  const segImg = mask.seg ? await loadImage(mask.seg.png).catch(() => null) : null;
  const alpha = maskAlpha(mask, w, h, base, segImg, crop);
  const c = makeCanvas(w, h), x = c.getContext("2d")!;
  x.fillStyle = "rgba(208,80,50,0.55)"; x.fillRect(0, 0, w, h);
  x.globalCompositeOperation = "destination-in"; x.drawImage(alpha, 0, 0);
  return c.toDataURL("image/png");
}
function applyMask(
  base: HTMLCanvasElement, mask: Mask,
  segImg?: HTMLImageElement | null, crop?: CropFractions,
) {
  if (mask.type === "brush" && !mask.points.length) return;
  if (mask.exposure === 0 && mask.contrast === 0 && mask.saturation === 0) return;
  const { width: w, height: h } = base;
  const layer = makeCanvas(w, h), lx = layer.getContext("2d")!;
  lx.filter = filterCss(mask); lx.drawImage(base, 0, 0);
  lx.globalCompositeOperation = "destination-in";
  lx.drawImage(maskAlpha(mask, w, h, base, segImg, crop), 0, 0);
  base.getContext("2d")!.drawImage(layer, 0, 0);
}

/* ---------- healing / clone / content-aware fill approximation ---------- */
/**
 * Content fill (approximation, not generative AI): sample the ring of
 * pixels just outside the spot, average it into angular sectors, then fill
 * the disc by interpolating those sector colors toward the ring average
 * at the centre, with a whisper of deterministic noise so it is not flat.
 */
function contentPatch(snapshot: HTMLCanvasElement, dx: number, dy: number, r: number): HTMLCanvasElement {
  const size = Math.max(4, Math.round(r * 2));
  const patch = makeCanvas(size, size), px = patch.getContext("2d")!;
  const sctx = snapshot.getContext("2d")!;
  const pad = Math.ceil(r * 1.7);
  const x0 = Math.max(0, Math.floor(dx - pad)), y0 = Math.max(0, Math.floor(dy - pad));
  const x1 = Math.min(snapshot.width, Math.ceil(dx + pad)), y1 = Math.min(snapshot.height, Math.ceil(dy + pad));
  const ring = sctx.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
  const SECTORS = 36;
  const sums = Array.from({ length: SECTORS }, () => [0, 0, 0, 0]);
  let ar = 0, ag = 0, ab = 0, an = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const d = Math.hypot(x - dx, y - dy);
    if (d < r * 1.08 || d > r * 1.65) continue;
    const i = ((y - y0) * ring.width + (x - x0)) * 4;
    const sector = ((Math.floor(((Math.atan2(y - dy, x - dx) + Math.PI) / (2 * Math.PI)) * SECTORS) % SECTORS) + SECTORS) % SECTORS;
    sums[sector][0] += ring.data[i]; sums[sector][1] += ring.data[i + 1];
    sums[sector][2] += ring.data[i + 2]; sums[sector][3]++;
    ar += ring.data[i]; ag += ring.data[i + 1]; ab += ring.data[i + 2]; an++;
  }
  if (an) { ar /= an; ag /= an; ab /= an; } else { ar = ag = ab = 128; }
  const sectorColor = sums.map((s) => s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : [ar, ag, ab]);
  const img = px.createImageData(size, size), od = img.data;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const nx = (x - size / 2) / (size / 2), ny = (y - size / 2) / (size / 2);
    const dist = Math.min(1, Math.hypot(nx, ny));
    const angle = ((Math.atan2(ny, nx) + Math.PI) / (2 * Math.PI)) * SECTORS;
    const s0 = Math.floor(angle) % SECTORS, s1 = (s0 + 1) % SECTORS, f = angle - Math.floor(angle);
    const edge = [0, 1, 2].map((ch) => sectorColor[s0][ch] * (1 - f) + sectorColor[s1][ch] * f);
    const avg = [ar, ag, ab];
    const noise = (Math.sin(x * 12.9898 + y * 78.233) * 43758.5453 % 1) * 7;
    const o = (y * size + x) * 4;
    for (let ch = 0; ch < 3; ch++) od[o + ch] = avg[ch] + (edge[ch] - avg[ch]) * dist + noise;
    od[o + 3] = 255;
  }
  px.putImageData(img, 0, 0);
  return patch;
}
function applyHeals(base: HTMLCanvasElement, e: Edits) {
  if (!e.heals.length) return;
  const { width: w, height: h } = base;
  const snapshot = makeCanvas(w, h); snapshot.getContext("2d")!.drawImage(base, 0, 0);
  const ctx = base.getContext("2d")!;
  for (const spot of e.heals) {
    const dx = (spot.x / 100) * w, dy = (spot.y / 100) * h;
    const sx = (spot.sx / 100) * w, sy = (spot.sy / 100) * h;
    const r = Math.max(2, (spot.r / 100) * w);
    // Enhance's content-aware toggle upgrades plain heal spots to content fill.
    const mode = spot.mode === "content" || (spot.mode === "heal" && e.enhance.contentAware)
      ? "content" : spot.mode;
    let patch: HTMLCanvasElement;
    if (mode === "content") {
      patch = contentPatch(snapshot, dx, dy, r);
    } else {
      patch = makeCanvas(r * 2, r * 2);
      const px0 = patch.getContext("2d")!;
      // Heal softens the copied texture; clone copies it as-is.
      if (mode === "heal") px0.filter = `blur(${Math.max(0.6, r * 0.08)}px) saturate(0.92)`;
      px0.drawImage(snapshot, sx - r, sy - r, r * 2, r * 2, 0, 0, r * 2, r * 2);
      px0.filter = "none";
    }
    const px = patch.getContext("2d")!;
    const pr = patch.width / 2;
    const feather = Math.max(0.05, spot.feather / 100);
    const strength = mode === "content"
      ? Math.min(1, Math.max(0, (spot.strength ?? e.enhance.contentAwareStrength) / 100)) : 1;
    const g = px.createRadialGradient(pr, pr, pr * (1 - feather), pr, pr, pr);
    g.addColorStop(0, `rgba(0,0,0,${strength})`); g.addColorStop(1, "rgba(0,0,0,0)");
    px.globalCompositeOperation = "destination-in"; px.fillStyle = g;
    px.fillRect(0, 0, patch.width, patch.height);
    ctx.drawImage(patch, dx - pr, dy - patch.height / 2);
  }
}

/* ---------- geometry: flip / rotate / straighten / perspective ---------- */
function geometryPass(canvas: HTMLCanvasElement, e: Edits): HTMLCanvasElement {
  const t = e.transform;
  if (!e.flipH && !e.flipV && !e.rotate && !e.straighten && !t.vertical && !t.horizontal && t.scale === 100) return canvas;
  let cur = canvas;
  if (e.flipH || e.flipV || e.rotate) {
    const swap = e.rotate === 90 || e.rotate === 270;
    const out = makeCanvas(swap ? cur.height : cur.width, swap ? cur.width : cur.height);
    const x = out.getContext("2d")!;
    x.translate(out.width / 2, out.height / 2);
    x.rotate((e.rotate * Math.PI) / 180);
    x.scale(e.flipH ? -1 : 1, e.flipV ? -1 : 1);
    x.drawImage(cur, -cur.width / 2, -cur.height / 2);
    cur = out;
  }
  if (e.straighten) {
    const out = makeCanvas(cur.width, cur.height), x = out.getContext("2d")!;
    const rad = (e.straighten * Math.PI) / 180;
    const cover = Math.abs(Math.cos(rad)) + Math.abs(Math.sin(rad)) * Math.max(cur.width, cur.height) / Math.min(cur.width, cur.height);
    x.translate(out.width / 2, out.height / 2); x.rotate(rad); x.scale(cover, cover);
    x.drawImage(cur, -cur.width / 2, -cur.height / 2);
    cur = out;
  }
  if (t.vertical || t.horizontal || t.scale !== 100) {
    // Slice warp approximation of perspective correction.
    const out = makeCanvas(cur.width, cur.height), x = out.getContext("2d")!;
    x.fillStyle = "#888"; x.fillRect(0, 0, out.width, out.height);
    const slices = 48;
    for (let i = 0; i < slices; i++) {
      const f = i / slices; // 0 top .. 1 bottom
      const scaleX = (t.scale / 100) * (1 + (t.vertical / 100) * 0.35 * (f - 0.5));
      const wSlice = cur.width * scaleX;
      const yOff = (t.horizontal / 100) * 0.12 * cur.height * (f - 0.5);
      x.drawImage(cur, 0, f * cur.height, cur.width, cur.height / slices + 1,
        (out.width - wSlice) / 2, f * out.height + yOff, wSlice, out.height / slices + 1);
    }
    if (t.horizontal) {
      const src2 = makeCanvas(out.width, out.height); src2.getContext("2d")!.drawImage(out, 0, 0);
      x.fillStyle = "#888"; x.fillRect(0, 0, out.width, out.height);
      for (let i = 0; i < slices; i++) {
        const f = i / slices;
        const scaleY = 1 + (t.horizontal / 100) * 0.35 * (f - 0.5);
        const hSlice = src2.height * scaleY;
        x.drawImage(src2, f * src2.width, 0, src2.width / slices + 1, src2.height,
          f * out.width, (out.height - hSlice) / 2, out.width / slices + 1, hSlice);
      }
    }
    cur = out;
  }
  return cur;
}

/* ---------- detail overlays: clarity / texture / sharpen / noise ---------- */
function overlayPass(canvas: HTMLCanvasElement, e: Edits) {
  const { basic, detail } = e;
  const ctx = canvas.getContext("2d")!;
  const blend = (blurPx: number, alpha: number, mode: GlobalCompositeOperation, filter = "") => {
    if (!alpha) return;
    const layer = makeCanvas(canvas.width, canvas.height), lx = layer.getContext("2d")!;
    lx.filter = `blur(${blurPx}px) ${filter}`; lx.drawImage(canvas, 0, 0);
    ctx.save(); ctx.globalAlpha = Math.min(1, Math.abs(alpha)); ctx.globalCompositeOperation = mode;
    ctx.drawImage(layer, 0, 0); ctx.restore();
  };
  const unit = Math.max(1, canvas.width / 900);
  if (basic.clarity) blend(6 * unit, basic.clarity / 160, basic.clarity > 0 ? "overlay" : "soft-light");
  if (basic.texture) blend(1.6 * unit, basic.texture / 200, basic.texture > 0 ? "overlay" : "soft-light");
  if (detail.sharpen) blend(Math.max(0.6, detail.radius * unit), detail.sharpen / 220, "overlay", "contrast(1.25)");
  if (detail.noise) blend(1.2 * unit, detail.noise / 160, "source-over");
  if (detail.noiseColor) blend(2.4 * unit, detail.noiseColor / 200, "color");
  // Enhance approximations: denoise is a blur blend (softens grain and real
  // detail alike); enhanceSharpen is an overlay-contrast sharpen. Neither
  // is an AI model and neither invents detail.
  const enhance = e.enhance;
  if (enhance.denoise) blend((0.8 + enhance.denoise / 45) * unit, enhance.denoise / 150, "source-over", "saturate(0.96)");
  if (enhance.enhanceSharpen) blend(0.9 * unit, enhance.enhanceSharpen / 170, "overlay", "contrast(1.35)");
}
function applyRedEye(canvas: HTMLCanvasElement, e: Edits) {
  if (!e.redeye.length) return;
  const ctx = canvas.getContext("2d")!;
  for (const spot of e.redeye) {
    const cx = (spot.x / 100) * canvas.width, cy = (spot.y / 100) * canvas.height;
    const r = Math.max(2, (spot.r / 100) * canvas.width);
    const x0 = Math.max(0, Math.floor(cx - r)), y0 = Math.max(0, Math.floor(cy - r));
    const w = Math.min(canvas.width - x0, Math.ceil(r * 2)), h = Math.min(canvas.height - y0, Math.ceil(r * 2));
    if (w <= 0 || h <= 0) continue;
    const img = ctx.getImageData(x0, y0, w, h), d = img.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (Math.hypot(x0 + x - cx, y0 + y - cy) > r) continue;
      const i = (y * w + x) * 4, lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      if (d[i] > lum * 1.25 && d[i] > 60) { d[i] = lum * 0.72; d[i + 1] *= 0.82; d[i + 2] *= 0.82; }
    }
    ctx.putImageData(img, x0, y0);
  }
}
function curveLut(points: { x: number; y: number }[]): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256);
  const pts = [...points].sort((a, b) => a.x - b.x);
  for (let v = 0; v < 256; v++) {
    if (v <= pts[0].x) { lut[v] = pts[0].y; continue; }
    if (v >= pts[pts.length - 1].x) { lut[v] = pts[pts.length - 1].y; continue; }
    for (let i = 1; i < pts.length; i++) {
      if (v <= pts[i].x) {
        const a = pts[i - 1], b = pts[i], f = (v - a.x) / Math.max(1, b.x - a.x);
        // Smoothstep interpolation keeps the curve gentle between points.
        lut[v] = a.y + (b.y - a.y) * (f * f * (3 - 2 * f)); break;
      }
    }
  }
  return lut;
}

/**
 * Smooth, monotonic Highlights/Shadows curve. Each control peaks inside
 * its tonal region and returns to zero at the nearest rail, so cloud
 * detail and true blacks survive even at +/-100 and brighter tones stay
 * brighter than darker tones. Exported for verification.
 */
export function toneCurveDelta(lum: number, basic: Edits["basic"]): number {
  const l = clamp01(lum);
  // Gamma-shaped tonal weight: 0 at the rail, peak 1 at p, smooth decay.
  // Verified monotonic (brighter stays brighter) for Highlights/Shadows
  // at +/-100 together; true black and white are untouched.
  const g = (x: number, p: number, a = 1.5) =>
    x <= 0 ? 0 : Math.pow(x / p, a) * Math.exp(a * (1 - x / p));
  /* Shadows peaks at 10% luminance and decays fast, so it lifts the
     darkest tones far more than the midtones: at +100, 5% tones gain
     +0.095 while 50% tones gain only +0.007. True black stays put. */
  return (basic.shadows / 100) * 0.12 * g(l, 0.10, 1.2)
    + (basic.blacks / 100) * 0.08 * g(l, 0.12)
    + (basic.highlights / 100) * 0.16 * g(1 - l, 0.22)
    + (basic.whites / 100) * 0.08 * g(1 - l, 0.12)
    - (basic.dehaze / 100) * 0.035 * g(l, 0.3);
}

/* ---------- pixel pass: basic / curve / lens / grading / HSL / effects ---------- */
function pixelPass(canvas: HTMLCanvasElement, e: Edits) {
  const { lens, grading, basic, effects, calibration } = e;
  const gradingOn = grading.shadows.saturation > 0 || grading.midtones.saturation > 0 || grading.highlights.saturation > 0;
  const hslOn = HSL_BANDS.some((b) => { const v = grading.hsl[b]; return v.hue || v.saturation || v.luminance; });
  const basicOn = [basic.temp, basic.tint, basic.highlights, basic.shadows, basic.whites,
    basic.blacks, basic.dehaze, basic.vibrance].some((v) => v !== 0);
  const calibOn = Object.values(calibration).some((v) => v !== 0);
  const luts = { rgb: curveLut(e.curves.rgb), r: curveLut(e.curves.r), g: curveLut(e.curves.g), b: curveLut(e.curves.b) };
  const curveOn = (["rgb","r","g","b"] as const).some((ch) => e.curves[ch].length !== 2 || e.curves[ch][0].y !== 0 || e.curves[ch][1].y !== 255);
  if (!lens.distortion && !lens.vignette && !lens.chromatic && !gradingOn && !hslOn &&
      !basicOn && !calibOn && !curveOn && !effects.grain && !effects.vignette) return;
  let grainSeed = 1234567;
  const rand = () => { grainSeed = (grainSeed * 1103515245 + 12345) & 0x7fffffff; return grainSeed / 0x7fffffff; };
  const w = canvas.width, h = canvas.height, ctx = canvas.getContext("2d")!;
  const src = ctx.getImageData(0, 0, w, h), out = ctx.createImageData(w, h);
  const sd = src.data, od = out.data;
  const cx = w / 2, cy = h / 2, maxR = Math.hypot(cx, cy) || 1;
  const k = (lens.distortion / 100) * 0.45; // radial remap strength
  const ca = (lens.chromatic / 100) * 0.012; // red/blue radial scale split
  const sample = (x: number, y: number, ch: number) => {
    const xi = Math.min(w - 1, Math.max(0, Math.round(x))), yi = Math.min(h - 1, Math.max(0, Math.round(y)));
    return sd[(yi * w + xi) * 4 + ch];
  };
  const zones = [grading.shadows, grading.midtones, grading.highlights].map((z) => ({
    rgb: hslToRgb(z.hue, 1, 0.5), amt: (z.saturation / 100) * 0.55,
  }));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / maxR, ny = (y - cy) / maxR;
      const r2 = nx * nx + ny * ny;
      const scale = 1 + k * r2;
      const sx = cx + (x - cx) * scale, sy = cy + (y - cy) * scale;
      let r: number, g: number, b: number;
      if (ca) {
        r = sample(cx + (sx - cx) * (1 + ca), cy + (sy - cy) * (1 + ca), 0);
        g = sample(sx, sy, 1);
        b = sample(cx + (sx - cx) * (1 - ca), cy + (sy - cy) * (1 - ca), 2);
      } else { r = sample(sx, sy, 0); g = sample(sx, sy, 1); b = sample(sx, sy, 2); }
      if (hslOn) {
        const [hh, ss, ll] = rgbToHsl(r, g, b);
        if (ss > 0.02) {
          let dh = 0, ds = 0, dl = 0;
          for (const band of HSL_BANDS) {
            const v = grading.hsl[band]; if (!v.hue && !v.saturation && !v.luminance) continue;
            const weight = Math.max(0, 1 - hueDistance(hh, BAND_CENTRES[band]) / 55);
            dh += (v.hue / 100) * 45 * weight; ds += (v.saturation / 100) * weight; dl += (v.luminance / 100) * 0.35 * weight;
          }
          [r, g, b] = hslToRgb(hh + dh, Math.min(1, Math.max(0, ss * (1 + ds))), Math.min(1, Math.max(0, ll + dl * (ll < 0.5 ? ll : 1 - ll) * 2)));
        }
      }
      if (gradingOn) {
        const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        // Blending widens/narrows zone overlap (50 = original widths);
        // balance shifts zone centres toward shadows (-) or highlights (+).
        const spread = 0.55 + ((grading.blending ?? 50) / 100) * 0.9;
        const shift = ((grading.balance ?? 0) / 100) * 0.2;
        const centres = [0 + shift, 0.5 + shift, 1 + shift];
        const widths = [0.4545 * spread, 0.4167 * spread, 0.4545 * spread];
        const weights = centres.map((c, i) => Math.max(0, 1 - Math.abs(lum - c) / widths[i]));
        for (let i = 0; i < 3; i++) {
          const a = weights[i] * zones[i].amt; if (!a) continue;
          r += (zones[i].rgb[0] - r) * a * (i === 1 ? 0.6 : 1);
          g += (zones[i].rgb[1] - g) * a * (i === 1 ? 0.6 : 1);
          b += (zones[i].rgb[2] - b) * a * (i === 1 ? 0.6 : 1);
        }
      }
      if (basicOn || calibOn || curveOn) {
        // White balance + calibration primaries (channel-gain approximation)
        r *= 1 + basic.temp / 220 + calibration.redSat / 600;
        b *= 1 - basic.temp / 220 + calibration.blueSat / 600;
        g *= 1 + basic.tint / 300 + calibration.greenSat / 600;
        r += calibration.redHue * 0.12; g += calibration.greenHue * 0.12; b += calibration.blueHue * 0.12;
        let lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        const delta = toneCurveDelta(lum, basic);
        if (delta && lum > 0.001) {
          /* Scale channels together: preserves hue instead of adding a
             grey wash, while the curve above preserves tonal order. */
          const scale = Math.max(0, lum + delta) / lum;
          r *= scale; g *= scale; b *= scale;
        }
        if (basic.dehaze) { const f = 1 + basic.dehaze / 260; r = (r - 128) * f + 128; g = (g - 128) * f + 128; b = (b - 128) * f + 128; }
        if (calibration.shadowTint) {
          const wgt = Math.max(0, 1 - lum * 2.4) * calibration.shadowTint / 100 * 26;
          r += wgt; b -= wgt;
        }
        if (basic.vibrance) {
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0;
          const f = 1 + (basic.vibrance / 100) * (1 - sat) * 0.9, avg = (r + g + b) / 3;
          r = avg + (r - avg) * f; g = avg + (g - avg) * f; b = avg + (b - avg) * f;
        }
        if (curveOn) {
          r = luts.r[Math.max(0, Math.min(255, Math.round(r)))];
          g = luts.g[Math.max(0, Math.min(255, Math.round(g)))];
          b = luts.b[Math.max(0, Math.min(255, Math.round(b)))];
          r = luts.rgb[r]; g = luts.rgb[g]; b = luts.rgb[b];
        }
        lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        void lum;
      }
      if (effects.vignette) {
        const mid = effects.vignetteMidpoint / 100, feather = Math.max(0.08, effects.vignetteFeather / 100);
        const fall = Math.min(1, Math.max(0, (Math.sqrt(r2) - mid * 0.72) / feather));
        const f = 1 + (effects.vignette / 100) * 0.8 * fall;
        r *= f; g *= f; b *= f;
      }
      if (effects.grain) {
        const cell = 1 + Math.round(effects.grainSize / 28);
        if ((x % cell === 0 && y % cell === 0) || cell === 1) {
          const n = (rand() - 0.5) * effects.grain * (0.5 + effects.grainRoughness / 100);
          r += n; g += n; b += n;
        }
      }
      if (lens.vignette) {
        const fall = Math.min(1, r2 * 1.6);
        const f = 1 + (lens.vignette / 100) * 0.75 * fall;
        r *= f; g *= f; b *= f;
      }
      const o = (y * w + x) * 4;
      od[o] = r; od[o + 1] = g; od[o + 2] = b; od[o + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

/* ---------- full render (preview / export / publish) ---------- */
/**
 * Render the edited photo. Existing callers pass (photo) or (photo, maxDim);
 * the optional third argument adds export-time watermark / color-space /
 * upscale / quality without changing stored edits. Upscale (from options,
 * else edits.enhance.upscale) draws the finished canvas at 2x with smooth
 * interpolation — larger file, no invented detail.
 */
export async function renderEdited(
  photo: Photo, maxDim = 4000, options: RenderOptions = {},
): Promise<{ blob: Blob; dataUrl: string }> {
  const e = normalizeEdits(photo.edits);
  const img = await loadImage(photo.src);
  const target = aspectValue(e.aspect);
  let cw = img.naturalWidth, ch = img.naturalHeight, cx = 0, cy = 0;
  if (e.aspect === "free" && e.cropRect) {
    cw = (e.cropRect.w / 100) * img.naturalWidth; ch = (e.cropRect.h / 100) * img.naturalHeight;
    cx = (e.cropRect.x / 100) * img.naturalWidth; cy = (e.cropRect.y / 100) * img.naturalHeight;
    cx = Math.min(cx, img.naturalWidth - cw); cy = Math.min(cy, img.naturalHeight - ch);
  } else {
    if (target) { if (cw / ch > target) cw = ch * target; else ch = cw / target; }
    cw /= e.zoom; ch /= e.zoom;
    cx = Math.min(Math.max((e.focalX / 100) * img.naturalWidth - cw / 2, 0), img.naturalWidth - cw);
    cy = Math.min(Math.max((e.focalY / 100) * img.naturalHeight - ch / 2, 0), img.naturalHeight - ch);
  }
  // Pixel-level edits are capped so export stays responsive on a phone.
  const cap = hasAdvancedEdits(e) ? Math.min(maxDim, 3000) : maxDim;
  const scale = Math.min(1, cap / Math.max(cw, ch));
  let canvas = makeCanvas(cw * scale, ch * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.filter = filterCss(e);
  ctx.drawImage(img, cx, cy, cw, ch, 0, 0, canvas.width, canvas.height);
  ctx.filter = "none";
  applyRedEye(canvas, e);
  applyHeals(canvas, e);
  // Segmentation alphas are stored full-frame; map them through the
  // same crop window the base image was drawn with.
  const cropFrac: CropFractions = {
    x: cx / img.naturalWidth, y: cy / img.naturalHeight,
    w: cw / img.naturalWidth, h: ch / img.naturalHeight,
  };
  for (const mask of e.masks) {
    const segImg = mask.seg ? await loadImage(mask.seg.png).catch(() => null) : null;
    applyMask(canvas, mask, segImg, cropFrac);
  }
  overlayPass(canvas, e);
  pixelPass(canvas, e);
  canvas = geometryPass(canvas, e);
  if (options.colorSpace && options.colorSpace !== "srgb") {
    applyColorSpaceApprox(canvas, options.colorSpace);
  }
  const upscale = options.upscale ?? e.enhance.upscale;
  if (upscale === 2) {
    const big = makeCanvas(canvas.width * 2, canvas.height * 2);
    const bx = big.getContext("2d")!;
    bx.imageSmoothingEnabled = true; bx.imageSmoothingQuality = "high";
    bx.drawImage(canvas, 0, 0, big.width, big.height);
    canvas = big;
  }
  /* Output size: shrink so the long edge fits, before sharpening so the
     sharpening works at the delivered size. Never enlarges. */
  const longEdge = Math.round(options.longEdge || 0);
  if (longEdge > 0 && Math.max(canvas.width, canvas.height) > longEdge) {
    const k = longEdge / Math.max(canvas.width, canvas.height);
    const small = makeCanvas(canvas.width * k, canvas.height * k);
    const sx = small.getContext("2d")!;
    sx.imageSmoothingEnabled = true; sx.imageSmoothingQuality = "high";
    sx.drawImage(canvas, 0, 0, small.width, small.height);
    canvas = small;
  }
  /* Output sharpening: a plain 3x3 unsharp kernel. Print gets a stronger
     kernel than screen at the same amount, since paper softens edges. */
  const sharpenTarget = options.outputSharpen || "none";
  const sharpenAmount = Math.min(100, Math.max(0, options.outputSharpenAmount ?? 50));
  if (sharpenTarget !== "none" && sharpenAmount > 0 && canvas.width > 2 && canvas.height > 2) {
    const k = (sharpenAmount / 100) * (sharpenTarget === "print" ? 0.85 : 0.5);
    const cx2 = canvas.getContext("2d")!;
    const imgData = cx2.getImageData(0, 0, canvas.width, canvas.height);
    const srcPx = new Uint8ClampedArray(imgData.data);
    const d = imgData.data, w = canvas.width, h = canvas.height;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const centre = srcPx[i + ch];
          const neighbours = srcPx[i - 4 + ch] + srcPx[i + 4 + ch]
            + srcPx[i - w * 4 + ch] + srcPx[i + w * 4 + ch];
          d[i + ch] = centre + k * (4 * centre - neighbours) / 2;
        }
      }
    }
    cx2.putImageData(imgData, 0, 0);
  }
  if (options.watermarkText?.trim()) {
    drawWatermark(canvas, options.watermarkText, {
      opacity: options.watermarkOpacity, position: options.watermarkPosition,
    });
  }
  const quality = Math.min(1, Math.max(0.1, options.quality ?? 0.92));
  const mime = options.format === "png" ? "image/png"
    : options.format === "webp" ? "image/webp" : "image/jpeg";
  const dataUrl = canvas.toDataURL(mime, quality);
  const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b || new Blob()), mime, quality));
  return { blob, dataUrl };
}

/** Small edited render used for the histogram. */
export async function histogramData(photo: Photo): Promise<{
  r: number[]; g: number[]; b: number[]; lum: number[]; shadowClip: number; highlightClip: number;
}> {
  const { dataUrl } = await renderEdited(photo, 320, { upscale: 1 });
  const img = await loadImage(dataUrl);
  const c = makeCanvas(img.naturalWidth, img.naturalHeight);
  const ctx = c.getContext("2d")!; ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, c.width, c.height).data;
  const r = new Array(256).fill(0), g = new Array(256).fill(0), b = new Array(256).fill(0), lum = new Array(256).fill(0);
  let shadows = 0, highlights = 0; const total = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    r[data[i]]++; g[data[i + 1]]++; b[data[i + 2]]++;
    const l = Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    lum[l]++; if (l <= 2) shadows++; if (l >= 253) highlights++;
  }
  return { r, g, b, lum, shadowClip: (shadows / total) * 100, highlightClip: (highlights / total) * 100 };
}
