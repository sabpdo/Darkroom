export type Flag = "none" | "pick" | "reject";
export type Aspect = "free" | "original" | "1:1" | "4:5" | "3:2" | "16:9";

/* ---------- local masks ---------- */
/**
 * Subject / sky / background / people masks created now carry a real
 * segmentation result in `seg` (SegFormer ADE20K run in the browser,
 * see lib/segment.ts): an alpha PNG of the detected region, stored as
 * an edit parameter so the original is untouched and preview/export
 * share the same math.
 *
 * Older masks of those types (and the explicit no-model fallback) have
 * no `seg` and remain APPROXIMATIONS: render.ts scores each pixel with
 * color / luminance / position heuristics (sky = blue + bright + near
 * the top, subject = centre-weighted and unlike the frame edges,
 * background = inverse of subject, people = user-placed ellipse zones
 * boosted by skin-tone hues). The UI labels which is which.
 */
export type SegMaskData = {
  label: string; // detected region, e.g. "sky", "person", "mountain"
  model: string; // model that produced it, for honest labelling
  /** Alpha PNG data URL, full-frame, white = inside the region. */
  png: string;
};
export type MaskType = "brush" | "radial" | "linear" | "subject" | "sky" | "background" | "people" | "luminance" | "color";
export const MASK_TYPES: MaskType[] = ["brush", "radial", "linear", "subject", "sky", "background", "people", "luminance", "color"];
export const APPROX_MASK_TYPES: MaskType[] = ["subject", "sky", "background", "people", "luminance", "color"];
export const isApproxMaskType = (t: MaskType) => APPROX_MASK_TYPES.includes(t);
export type MaskPoint = { x: number; y: number; r: number }; // % of frame, r = % of width
/** Ellipse zone for a "people" mask, % of frame (rx = % of width, ry = % of height). */
export type MaskZone = { x: number; y: number; rx: number; ry: number };
/** Extra shape added to / subtracted from a mask (manual shapes only). */
export type MaskComponent = {
  id: string;
  mode: "add" | "subtract";
  type: "brush" | "radial" | "linear";
  points: MaskPoint[];
  cx: number; cy: number; rx: number; ry: number; angle: number;
};
export type Mask = {
  id: string;
  name: string;
  type: MaskType;
  exposure: number; // -100..100, applied only inside the mask
  contrast: number;
  saturation: number;
  feather: number; // 0..100
  points: MaskPoint[]; // brush strokes; also accepted as people zones (r used for both radii)
  cx: number; cy: number; // radial / linear centre, %
  rx: number; ry: number; // radial radii, % ; linear uses rx as length
  angle: number; // linear gradient direction, degrees
  invert?: boolean;
  /** Approx masks only: 0..100 strictness. Higher = smaller, stricter mask. Default 50. */
  threshold?: number;
  /** People masks only: ellipse zones, one per person. Falls back to points, then cx/cy/rx/ry. */
  zones?: MaskZone[];
  /** Add/subtract shapes combined with the base shape. Absent on older saves. */
  components?: MaskComponent[];
  /** Real segmentation result; absent = heuristic approximation (older saves). */
  seg?: SegMaskData;
};
const MASK_LABELS: Record<MaskType, string> = {
  brush: "Brush", radial: "Radial", linear: "Linear",
  subject: "Subject", sky: "Sky",
  background: "Background", people: "People",
  luminance: "Luminance", color: "Color range",
};
export const newMask = (type: MaskType, id: string, n: number): Mask => ({
  id, name: `${MASK_LABELS[type]} mask ${n}`,
  type, exposure: 30, contrast: 0, saturation: 0, feather: 50,
  points: [], cx: 50, cy: type === "people" ? 42 : 50, rx: 32, ry: 32, angle: 90,
  ...(isApproxMaskType(type) ? { threshold: 50 } : {}),
  ...(type === "people" ? { zones: [{ x: 50, y: 42, rx: 18, ry: 26 }] } : {}),
});

/* ---------- healing / clone / content-aware fill ---------- */
export type HealMode = "heal" | "clone" | "content";
export type HealSpot = {
  id: string;
  /**
   * "content" is an approximation, not generative fill: the patch is
   * inpainted from the ring of pixels surrounding the spot (per-angle
   * sector averages blended toward the centre). sx/sy are ignored for it.
   */
  mode: HealMode;
  x: number; y: number; // destination, % of frame
  sx: number; sy: number; // source, % of frame (heal/clone only)
  r: number; // radius, % of width
  feather: number; // 0..100
  strength?: number; // 0..100, content mode only; default from edits.enhance.contentAwareStrength
};

/* ---------- Enhance (approximations, not AI models) ---------- */
export type Enhance = {
  denoise: number; // 0..100, blur-blend noise reduction approximation
  enhanceSharpen: number; // 0..100, overlay sharpening approximation (not AI sharpening)
  upscale: 1 | 2; // 2 = export canvas drawn at 2x with smooth interpolation (no new detail)
  contentAware: boolean; // when on, "heal" spots render as content-aware fill approximations
  contentAwareStrength: number; // 0..100, default strength for content fills
};
export const defaultEnhance = (): Enhance => ({
  denoise: 0, enhanceSharpen: 0, upscale: 1, contentAware: false, contentAwareStrength: 80,
});
export type ColorSpace = "srgb" | "display-p3" | "adobe-rgb";
/** Optional export-time options for renderEdited; every field is optional. */
export type OutputSharpenTarget = "none" | "screen" | "print";
export type RenderOptions = {
  watermarkText?: string;
  watermarkOpacity?: number; // 0..1 (values > 1 are read as 0..100)
  watermarkPosition?: "bottom-right" | "bottom-left" | "top-right" | "top-left" | "center";
  colorSpace?: ColorSpace; // default "srgb". Display P3 / Adobe RGB are DISABLED in the render
  // layer (no honest ICC-tagged conversion is available): requesting one exports
  // sRGB with an embedded sRGB ICC profile plus a warning, never mislabelled values.
  signal?: AbortSignal; // cancels between/inside render stages (AbortError)
  onWarning?: (message: string) => void; // caps, colour-space and RAW working-copy warnings
  upscale?: 1 | 2 | 4; // overrides edits.enhance.upscale for this render
  quality?: number; // JPEG/WebP quality 0..1, default 0.92
  format?: "jpeg" | "png" | "webp"; // encoded format of blob/dataUrl, default jpeg
  longEdge?: number; // resize so the long edge is at most this many px (0/absent = original)
  outputSharpen?: OutputSharpenTarget; // export sharpening applied after any resize
  outputSharpenAmount?: number; // 0..100, default 50
  nativeOriginal?: boolean; // src is a native-size re-decode of a retained
  // original: lift the advanced-edits 3000px cap to maxDim (the device
  // pixel-area budget still applies and still warns when it bites)
};
export type ExportOptions = RenderOptions;

/* ---------- lens correction ---------- */
export type Lens = {
  distortion: number; // -100..100 manual slider, not a lens profile
  vignette: number; // -100 darken corners .. 100 lighten corners
  chromatic: number; // -100..100 red/blue fringe shift, manual
};
export const defaultLens = (): Lens => ({ distortion: 0, vignette: 0, chromatic: 0 });
/**
 * Built-in lens profiles: generic focal-length approximations that set the
 * manual lens sliders. These are NOT measured per-lens profiles like
 * Adobe's — the note on each one says so, and the UI should too.
 */
export type LensProfile = { id: string; name: string; lens: Lens; note: string };
export const LENS_PROFILES: LensProfile[] = [
  { id: "none", name: "None (manual)", lens: { distortion: 0, vignette: 0, chromatic: 0 },
    note: "No profile; the manual sliders below are left as they are." },
  { id: "phone-ultrawide", name: "Phone ultrawide ~13mm", lens: { distortion: 38, vignette: 34, chromatic: 18 },
    note: "Phone ultrawide." },
  { id: "phone-main", name: "Phone main ~24mm", lens: { distortion: 14, vignette: 16, chromatic: 8 },
    note: "Phone main camera." },
  { id: "wide-16", name: "Wide 16mm", lens: { distortion: 30, vignette: 28, chromatic: 16 },
    note: "16mm wide angle." },
  { id: "wide-24", name: "Wide 24mm", lens: { distortion: 16, vignette: 18, chromatic: 10 },
    note: "24mm lens." },
  { id: "prime-35", name: "Prime 35mm", lens: { distortion: 7, vignette: 12, chromatic: 6 },
    note: "35mm prime." },
  { id: "prime-50", name: "Prime 50mm", lens: { distortion: 3, vignette: 8, chromatic: 4 },
    note: "50mm prime." },
  { id: "prime-85", name: "Portrait 85mm", lens: { distortion: -4, vignette: 10, chromatic: 8 },
    note: "85mm portrait lens." },
  { id: "tele-135", name: "Telephoto 135mm", lens: { distortion: -6, vignette: 8, chromatic: 10 },
    note: "135mm telephoto." },
];

/* ---------- color grading + HSL ---------- */
export type GradeZone = { hue: number; saturation: number }; // hue 0..360, saturation 0..100
export type HslBand = { hue: number; saturation: number; luminance: number }; // each -100..100
export const HSL_BANDS = ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"] as const;
export type HslBandName = (typeof HSL_BANDS)[number];
export type Grading = {
  shadows: GradeZone;
  midtones: GradeZone;
  highlights: GradeZone;
  hsl: Record<HslBandName, HslBand>;
  blending: number; // 0..100, zone overlap; 50 = original behaviour
  balance: number; // -100..100, shifts zones toward shadows/highlights
};
export const defaultGrading = (): Grading => ({
  shadows: { hue: 220, saturation: 0 },
  midtones: { hue: 40, saturation: 0 },
  highlights: { hue: 45, saturation: 0 },
  hsl: Object.fromEntries(HSL_BANDS.map((b) => [b, { hue: 0, saturation: 0, luminance: 0 }])) as Grading["hsl"],
  blending: 50, balance: 0,
});

/* ---------- Develop panels ---------- */
export type Basic = { temp: number; tint: number; highlights: number; shadows: number;
  whites: number; blacks: number; texture: number; clarity: number; dehaze: number; vibrance: number };
export const defaultBasic = (): Basic => ({ temp: 0, tint: 0, highlights: 0, shadows: 0,
  whites: 0, blacks: 0, texture: 0, clarity: 0, dehaze: 0, vibrance: 0 });
export type CurvePoint = { x: number; y: number }; // 0..255
export type Curves = Record<"rgb" | "r" | "g" | "b", CurvePoint[]>;
export const defaultCurves = (): Curves => ({ rgb: [{x:0,y:0},{x:255,y:255}],
  r: [{x:0,y:0},{x:255,y:255}], g: [{x:0,y:0},{x:255,y:255}], b: [{x:0,y:0},{x:255,y:255}] });
export type Detail = { sharpen: number; radius: number; noise: number; noiseColor: number };
export const defaultDetail = (): Detail => ({ sharpen: 0, radius: 1, noise: 0, noiseColor: 0 });
export type Transform = { vertical: number; horizontal: number; scale: number };
export const defaultTransform = (): Transform => ({ vertical: 0, horizontal: 0, scale: 100 });
export type Effects = { grain: number; grainSize: number; grainRoughness: number;
  vignette: number; vignetteMidpoint: number; vignetteFeather: number };
export const defaultEffects = (): Effects => ({ grain: 0, grainSize: 25, grainRoughness: 50,
  vignette: 0, vignetteMidpoint: 50, vignetteFeather: 50 });
export type Calibration = { shadowTint: number; redHue: number; redSat: number;
  greenHue: number; greenSat: number; blueHue: number; blueSat: number };
export const defaultCalibration = (): Calibration => ({ shadowTint: 0, redHue: 0, redSat: 0,
  greenHue: 0, greenSat: 0, blueHue: 0, blueSat: 0 });
export type CropRect = { x: number; y: number; w: number; h: number }; // % of frame
export type RedEyeSpot = { id: string; x: number; y: number; r: number };

/* ---------- the non-destructive edit stack, stored per photo ---------- */
export type Edits = {
  exposure: number; // -100..100
  contrast: number; // -100..100
  saturation: number; // -100..100
  focalX: number; // 0..100
  focalY: number; // 0..100
  zoom: number; // 1..3 crop zoom
  aspect: Aspect;
  lens: Lens;
  grading: Grading;
  masks: Mask[];
  heals: HealSpot[];
  basic: Basic;
  curves: Curves;
  detail: Detail;
  transform: Transform;
  effects: Effects;
  calibration: Calibration;
  straighten: number; // degrees -45..45
  flipH: boolean; flipV: boolean;
  rotate: number; // 0 | 90 | 180 | 270
  cropRect: CropRect | null; // free crop, % of frame
  redeye: RedEyeSpot[];
  enhance: Enhance; // denoise / sharpen / upscale / content-aware approximations
};
export const defaultEdits = (): Edits => ({
  exposure: 0, contrast: 0, saturation: 0, focalX: 50, focalY: 50, zoom: 1, aspect: "original",
  lens: defaultLens(), grading: defaultGrading(), masks: [], heals: [],
  basic: defaultBasic(), curves: defaultCurves(), detail: defaultDetail(),
  transform: defaultTransform(), effects: defaultEffects(), calibration: defaultCalibration(),
  straighten: 0, flipH: false, flipV: false, rotate: 0, cropRect: null, redeye: [],
  enhance: defaultEnhance(),
});
const num = (v: any, fallback: number, lo: number, hi: number) => {
  const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
/** Warnings collected while normalising: every truncation / clamp /
 *  dropped payload is reported here instead of happening silently.
 *  Pass an array to collect them; omit it for the old silent behaviour
 *  on hot paths (render). UI import/load paths should pass one and
 *  surface the messages. */
export type NormalizeWarnings = string[];
const warnCap = (warnings: NormalizeWarnings | undefined, arr: unknown, cap: number, label: string) => {
  if (warnings && Array.isArray(arr) && arr.length > cap && warnings.length < 50)
    warnings.push(`${label}: kept ${cap} of ${arr.length} (cap).`);
};
const warnMsg = (warnings: NormalizeWarnings | undefined, msg: string) => {
  if (warnings && warnings.length < 50 && !warnings.includes(msg)) warnings.push(msg);
};
/** Fill in fields older saved libraries do not have yet. */
export function normalizeEdits(raw: any, warnings?: NormalizeWarnings): Edits {
  const d = defaultEdits(); if (!raw || typeof raw !== "object") return d;
  const g = raw.grading || {}, zone = (z: any, dz: GradeZone): GradeZone => ({
    hue: num(z?.hue, dz.hue, 0, 360), saturation: num(z?.saturation, 0, 0, 100),
  });
  warnCap(warnings, raw.masks, 24, "Masks");
  warnCap(warnings, raw.heals, 200, "Heal spots");
  warnCap(warnings, raw.redeye, 50, "Red-eye spots");
  if (Array.isArray(raw.masks)) for (const m of raw.masks) {
    warnCap(warnings, m?.points, 600, "Brush points");
    warnCap(warnings, m?.components, 24, "Mask components");
    warnCap(warnings, m?.zones, 24, "People zones");
    if (m?.seg && !(typeof m.seg.png === "string" && m.seg.png.startsWith("data:image/png")
        && m.seg.png.length <= 600_000))
      warnMsg(warnings, "A segmentation mask payload was dropped (missing or over the 600k cap); that mask falls back to the labelled approximation.");
  }
  return {
    exposure: num(raw.exposure, 0, -100, 100),
    contrast: num(raw.contrast, 0, -100, 100),
    saturation: num(raw.saturation, 0, -100, 100),
    focalX: num(raw.focalX, 50, 0, 100), focalY: num(raw.focalY, 50, 0, 100),
    zoom: num(raw.zoom, 1, 1, 3),
    aspect: ["free", "original", "1:1", "4:5", "3:2", "16:9"].includes(raw.aspect) ? raw.aspect : "original",
    lens: {
      distortion: num(raw.lens?.distortion, 0, -100, 100),
      vignette: num(raw.lens?.vignette, 0, -100, 100),
      chromatic: num(raw.lens?.chromatic, 0, -100, 100),
    },
    grading: {
      shadows: zone(g.shadows, d.grading.shadows),
      midtones: zone(g.midtones, d.grading.midtones),
      highlights: zone(g.highlights, d.grading.highlights),
      hsl: Object.fromEntries(HSL_BANDS.map((b) => [b, {
        hue: num(g.hsl?.[b]?.hue, 0, -100, 100),
        saturation: num(g.hsl?.[b]?.saturation, 0, -100, 100),
        luminance: num(g.hsl?.[b]?.luminance, 0, -100, 100),
      }])) as Grading["hsl"],
      blending: num(g.blending, 50, 0, 100),
      balance: num(g.balance, 0, -100, 100),
    },
    masks: Array.isArray(raw.masks) ? raw.masks.slice(0, 24).map((m: any, i: number) => ({
      ...newMask(MASK_TYPES.includes(m?.type) ? m.type : "brush", String(m?.id || `mask-${i}`), i + 1),
      name: String(m?.name || `Mask ${i + 1}`).slice(0, 60),
      exposure: num(m?.exposure, 0, -100, 100), contrast: num(m?.contrast, 0, -100, 100),
      saturation: num(m?.saturation, 0, -100, 100), feather: num(m?.feather, 50, 0, 100),
      points: Array.isArray(m?.points) ? m.points.slice(0, 600).map((p: any) => ({
        x: num(p?.x, 50, 0, 100), y: num(p?.y, 50, 0, 100), r: num(p?.r, 6, 0.5, 40),
      })) : [],
      cx: num(m?.cx, 50, 0, 100), cy: num(m?.cy, 50, 0, 100),
      rx: num(m?.rx, 32, 2, 90), ry: num(m?.ry, 32, 2, 90),
      angle: num(m?.angle, 90, 0, 360), invert: Boolean(m?.invert),
      ...(m?.threshold !== undefined || isApproxMaskType(m?.type)
        ? { threshold: num(m?.threshold, 50, 0, 100) } : {}),
      ...(Array.isArray(m?.components) ? { components: m.components.slice(0, 24).map((c: any, j: number) => ({
        id: str(c?.id, `component-${j}`, 80) || `component-${j}`,
        mode: c?.mode === "subtract" ? "subtract" as const : "add" as const,
        type: (["brush", "radial", "linear"].includes(c?.type) ? c.type : "brush") as MaskComponent["type"],
        points: Array.isArray(c?.points) ? c.points.slice(0, 600).map((pt: any) => ({
          x: num(pt?.x, 50, 0, 100), y: num(pt?.y, 50, 0, 100), r: num(pt?.r, 6, 0.5, 40),
        })) : [],
        cx: num(c?.cx, 50, 0, 100), cy: num(c?.cy, 50, 0, 100),
        rx: num(c?.rx, 32, 2, 90), ry: num(c?.ry, 32, 2, 90),
        angle: num(c?.angle, 90, 0, 360),
      })) } : {}),
      ...(Array.isArray(m?.zones) ? { zones: m.zones.slice(0, 24).map((z: any) => ({
        x: num(z?.x, 50, 0, 100), y: num(z?.y, 42, 0, 100),
        rx: num(z?.rx, 18, 2, 90), ry: num(z?.ry, 26, 2, 90),
      })) } : {}),
      ...(m?.seg && typeof m.seg.png === "string" &&
          m.seg.png.startsWith("data:image/png") && m.seg.png.length <= 600_000
        ? { seg: { label: String(m.seg.label || "region").slice(0, 60),
            model: String(m.seg.model || "segmentation").slice(0, 80),
            png: m.seg.png } }
        : {}),
    })) : [],
    heals: Array.isArray(raw.heals) ? raw.heals.slice(0, 200).map((h: any, i: number) => ({
      id: String(h?.id || `heal-${i}`),
      mode: (h?.mode === "clone" || h?.mode === "content" ? h.mode : "heal") as HealMode,
      x: num(h?.x, 50, 0, 100), y: num(h?.y, 50, 0, 100),
      sx: num(h?.sx, 50, 0, 100), sy: num(h?.sy, 50, 0, 100),
      r: num(h?.r, 4, 0.5, 30), feather: num(h?.feather, 60, 0, 100),
      ...(h?.strength !== undefined ? { strength: num(h.strength, 80, 0, 100) } : {}),
    })) : [],
    basic: { temp: num(raw.basic?.temp,0,-100,100), tint: num(raw.basic?.tint,0,-100,100),
      highlights: num(raw.basic?.highlights,0,-100,100), shadows: num(raw.basic?.shadows,0,-100,100),
      whites: num(raw.basic?.whites,0,-100,100), blacks: num(raw.basic?.blacks,0,-100,100),
      texture: num(raw.basic?.texture,0,-100,100), clarity: num(raw.basic?.clarity,0,-100,100),
      dehaze: num(raw.basic?.dehaze,0,-100,100), vibrance: num(raw.basic?.vibrance,0,-100,100) },
    curves: (() => { const dc = defaultCurves(); const out: any = {};
      for (const ch of ["rgb","r","g","b"] as const) {
        const pts = Array.isArray(raw.curves?.[ch]) ? raw.curves[ch] : dc[ch];
        warnCap(warnings, pts, 16, `Curve points (${ch})`);
        const sorted = pts.slice(0,16).map((pt:any)=>({x:num(pt?.x,0,0,255),y:num(pt?.y,0,0,255)}))
          .sort((a:any,b:any)=>a.x-b.x);
        // Merge duplicate x (average y) and guarantee x=0 / x=255
        // endpoints by extrapolation, matching lib/image-core.ts.
        const merged: CurvePoint[] = [];
        for (const pt of sorted) {
          const last = merged[merged.length - 1];
          if (last && Math.abs(last.x - pt.x) < 0.5) {
            last.y = (last.y + pt.y) / 2;
            warnMsg(warnings, "Curve points at the same x were merged.");
          } else merged.push({ ...pt });
        }
        if (merged.length < 2) { out[ch] = dc[ch]; continue; }
        if (merged[0].x > 0) {
          const [a, b] = merged, slope = (b.y - a.y) / Math.max(1, b.x - a.x);
          merged.unshift({ x: 0, y: Math.min(255, Math.max(0, a.y - slope * a.x)) });
          warnMsg(warnings, "Curve had no point at x=0; endpoint extrapolated.");
        }
        const tail = merged[merged.length - 1];
        if (tail.x < 255) {
          const a = merged[merged.length - 2], slope = (tail.y - a.y) / Math.max(1, tail.x - a.x);
          merged.push({ x: 255, y: Math.min(255, Math.max(0, tail.y + slope * (255 - tail.x))) });
          warnMsg(warnings, "Curve had no point at x=255; endpoint extrapolated.");
        }
        out[ch] = merged;
      } return out as Curves; })(),
    detail: { sharpen: num(raw.detail?.sharpen,0,0,150), radius: num(raw.detail?.radius,1,0.5,3),
      noise: num(raw.detail?.noise,0,0,100), noiseColor: num(raw.detail?.noiseColor,0,0,100) },
    transform: { vertical: num(raw.transform?.vertical,0,-100,100),
      horizontal: num(raw.transform?.horizontal,0,-100,100), scale: num(raw.transform?.scale,100,50,150) },
    effects: { grain: num(raw.effects?.grain,0,0,100), grainSize: num(raw.effects?.grainSize,25,0,100),
      grainRoughness: num(raw.effects?.grainRoughness,50,0,100),
      vignette: num(raw.effects?.vignette,0,-100,100),
      vignetteMidpoint: num(raw.effects?.vignetteMidpoint,50,0,100),
      vignetteFeather: num(raw.effects?.vignetteFeather,50,0,100) },
    calibration: { shadowTint: num(raw.calibration?.shadowTint,0,-100,100),
      redHue: num(raw.calibration?.redHue,0,-100,100), redSat: num(raw.calibration?.redSat,0,-100,100),
      greenHue: num(raw.calibration?.greenHue,0,-100,100), greenSat: num(raw.calibration?.greenSat,0,-100,100),
      blueHue: num(raw.calibration?.blueHue,0,-100,100), blueSat: num(raw.calibration?.blueSat,0,-100,100) },
    straighten: num(raw.straighten,0,-45,45),
    flipH: Boolean(raw.flipH), flipV: Boolean(raw.flipV),
    rotate: [0,90,180,270].includes(raw.rotate) ? raw.rotate : 0,
    cropRect: raw.cropRect ? (() => {
      // Preserve the crop SIZE and shift the origin back inside the
      // frame; only shrink when the size itself exceeds the frame.
      let w = num(raw.cropRect.w,100,5,100), h = num(raw.cropRect.h,100,5,100);
      let x = num(raw.cropRect.x,0,0,100), y = num(raw.cropRect.y,0,0,100);
      if (x + w > 100 || y + h > 100)
        warnMsg(warnings, "Crop rectangle extended past the frame; origin shifted inside, size preserved.");
      x = Math.min(x, 100 - w); y = Math.min(y, 100 - h);
      return { x: Math.max(0, x), y: Math.max(0, y), w, h };
    })() : null,
    redeye: Array.isArray(raw.redeye) ? raw.redeye.slice(0,50).map((r:any,i:number)=>({
      id: String(r?.id||`redeye-${i}`), x: num(r?.x,50,0,100), y: num(r?.y,50,0,100), r: num(r?.r,2,0.5,15) })) : [],
    enhance: {
      denoise: num(raw.enhance?.denoise, 0, 0, 100),
      enhanceSharpen: num(raw.enhance?.enhanceSharpen, 0, 0, 100),
      upscale: raw.enhance?.upscale === 2 ? 2 as const : 1 as const,
      contentAware: Boolean(raw.enhance?.contentAware),
      contentAwareStrength: num(raw.enhance?.contentAwareStrength, 80, 0, 100),
    },
  };
}
const curveMoved = (pts: CurvePoint[]) => pts.length !== 2 || pts[0].x !== 0 || pts[0].y !== 0 || pts[1].x !== 255 || pts[1].y !== 255;
export const hasAdvancedEdits = (raw: Edits) => { const e = normalizeEdits(raw); return (
  e.masks.length > 0 || e.heals.length > 0 || e.redeye.length > 0 ||
  Object.values(e.basic).some((v) => v !== 0) ||
  (["rgb","r","g","b"] as const).some((ch) => curveMoved(e.curves[ch])) ||
  e.detail.sharpen > 0 || e.detail.noise > 0 || e.detail.noiseColor > 0 ||
  e.transform.vertical !== 0 || e.transform.horizontal !== 0 || e.transform.scale !== 100 ||
  e.effects.grain > 0 || e.effects.vignette !== 0 ||
  Object.values(e.calibration).some((v) => v !== 0) ||
  e.straighten !== 0 || e.flipH || e.flipV || e.rotate !== 0 || Boolean(e.cropRect) ||
  e.enhance.denoise > 0 || e.enhance.enhanceSharpen > 0 || e.enhance.upscale !== 1 || e.enhance.contentAware ||
  e.lens.distortion !== 0 || e.lens.vignette !== 0 || e.lens.chromatic !== 0 ||
  e.grading.shadows.saturation > 0 || e.grading.midtones.saturation > 0 || e.grading.highlights.saturation > 0 ||
  HSL_BANDS.some((b) => { const h = e.grading.hsl[b]; return h.hue !== 0 || h.saturation !== 0 || h.luminance !== 0; })); };

/* ---------- presets ---------- */
/** A preset stores light / color / crop / lens / grading settings.
 *  Masks and healing stay with their own photo, since their positions
 *  belong to that photo. */
export type PresetSettings = Omit<Edits, "masks" | "heals" | "redeye" | "cropRect" | "focalX" | "focalY">;
export type Preset = { id: string; name: string; createdAt: number; settings: PresetSettings };
export const presetFromEdits = (e: Edits): PresetSettings => {
  const { masks: _m, heals: _h, redeye: _r, cropRect: _c, focalX: _x, focalY: _y, ...rest } = normalizeEdits(e);
  return JSON.parse(JSON.stringify(rest));
};
export const applyPreset = (e: Edits, p: Preset): Edits => {
  const cur = normalizeEdits(e);
  return normalizeEdits({ ...cur, ...JSON.parse(JSON.stringify(p.settings)), focalX: cur.focalX, focalY: cur.focalY, masks: cur.masks, heals: cur.heals, redeye: cur.redeye, cropRect: cur.cropRect });
};
/* ---------- sync settings groups (Stage 5) ---------- */
/** Setting groups offered by the Sync checklist. Each group maps to the
 *  Edits fields it copies; anything not checked stays with each photo. */
export type SyncGroupId =
  | "whiteBalance" | "tone" | "presence" | "curve" | "colorMixer" | "grading"
  | "detail" | "lens" | "geometry" | "effects" | "calibration" | "crop" | "masksHeal";
export const SYNC_GROUPS: { id: SyncGroupId; label: string; hint: string; defaultOn: boolean }[] = [
  { id: "whiteBalance", label: "White balance", hint: "Temperature, tint", defaultOn: true },
  { id: "tone", label: "Tone", hint: "Exposure, contrast, highlights, shadows, whites, blacks", defaultOn: true },
  { id: "presence", label: "Presence", hint: "Texture, clarity, dehaze, vibrance, saturation", defaultOn: true },
  { id: "curve", label: "Curve", hint: "Tone curves (RGB and channels)", defaultOn: true },
  { id: "colorMixer", label: "Color mixer", hint: "HSL bands", defaultOn: true },
  { id: "grading", label: "Grading", hint: "Shadow, midtone and highlight color, blending, balance", defaultOn: true },
  { id: "detail", label: "Detail", hint: "Sharpening, noise, enhance", defaultOn: true },
  { id: "lens", label: "Lens", hint: "Distortion, lens vignette, chromatic fringe", defaultOn: true },
  { id: "geometry", label: "Geometry", hint: "Transform, straighten, flip, rotate", defaultOn: true },
  { id: "effects", label: "Effects", hint: "Grain and vignette", defaultOn: true },
  { id: "calibration", label: "Calibration", hint: "Shadow tint and primaries", defaultOn: true },
  { id: "crop", label: "Crop", hint: "Shape, zoom, focal point, crop frame", defaultOn: false },
  { id: "masksHeal", label: "Masks / Heal", hint: "Optional: positions belong to the source photo", defaultOn: false },
];
/** Copy only the checked groups from source edits onto target edits. */
export function applySyncGroups(sourceRaw: Edits, targetRaw: Edits, groups: SyncGroupId[]): Edits {
  const src = normalizeEdits(JSON.parse(JSON.stringify(sourceRaw)));
  const out = normalizeEdits(JSON.parse(JSON.stringify(targetRaw)));
  const on = new Set(groups);
  if (on.has("whiteBalance")) { out.basic.temp = src.basic.temp; out.basic.tint = src.basic.tint; }
  if (on.has("tone")) {
    out.exposure = src.exposure; out.contrast = src.contrast;
    out.basic.highlights = src.basic.highlights; out.basic.shadows = src.basic.shadows;
    out.basic.whites = src.basic.whites; out.basic.blacks = src.basic.blacks;
  }
  if (on.has("presence")) {
    out.saturation = src.saturation;
    out.basic.texture = src.basic.texture; out.basic.clarity = src.basic.clarity;
    out.basic.dehaze = src.basic.dehaze; out.basic.vibrance = src.basic.vibrance;
  }
  if (on.has("curve")) out.curves = src.curves;
  if (on.has("colorMixer")) out.grading.hsl = src.grading.hsl;
  if (on.has("grading")) {
    out.grading.shadows = src.grading.shadows; out.grading.midtones = src.grading.midtones;
    out.grading.highlights = src.grading.highlights;
    out.grading.blending = src.grading.blending; out.grading.balance = src.grading.balance;
  }
  if (on.has("detail")) { out.detail = src.detail; out.enhance = src.enhance; }
  if (on.has("lens")) out.lens = src.lens;
  if (on.has("geometry")) {
    out.transform = src.transform; out.straighten = src.straighten;
    out.flipH = src.flipH; out.flipV = src.flipV; out.rotate = src.rotate;
  }
  if (on.has("effects")) out.effects = src.effects;
  if (on.has("calibration")) out.calibration = src.calibration;
  if (on.has("crop")) {
    out.aspect = src.aspect; out.zoom = src.zoom;
    out.focalX = src.focalX; out.focalY = src.focalY; out.cropRect = src.cropRect;
  }
  if (on.has("masksHeal")) { out.masks = src.masks; out.heals = src.heals; out.redeye = src.redeye; }
  return normalizeEdits(out);
}
export function normalizePreset(raw: any, i: number): Preset | null {
  if (!raw || typeof raw !== "object" || !raw.settings) return null;
  return {
    id: String(raw.id || `preset-${i}-${Date.now()}`),
    name: String(raw.name || `Preset ${i + 1}`).slice(0, 60),
    createdAt: num(raw.createdAt, Date.now(), 0, Number.MAX_SAFE_INTEGER),
    settings: presetFromEdits(normalizeEdits(raw.settings)),
  };
}

/* ---------- built-in camera profiles + calibration presets ---------- */
/**
 * Camera profiles are starting-point looks (partial preset settings), not
 * measured camera color profiles. Applying one merges its settings over
 * the photo's current edits, keeping masks/heals/crop like a preset does.
 */
export type CameraProfile = { id: string; name: string; note: string; settings: Partial<PresetSettings> };
export const CAMERA_PROFILES: CameraProfile[] = [
  { id: "standard", name: "Standard", note: "Balanced starting point; tone and color back to neutral.",
    settings: { exposure: 0, contrast: 0, saturation: 0,
      basic: { ...defaultBasic() } } },
  { id: "neutral", name: "Neutral", note: "Flat, faithful starting point; minimal color push.",
    settings: { exposure: 0, contrast: -6, saturation: -8,
      basic: { ...defaultBasic(), highlights: -10, shadows: 8, vibrance: 4 } } },
  { id: "vivid", name: "Vivid", note: "Punchy color and contrast for landscapes.",
    settings: { contrast: 14, saturation: 16,
      basic: { ...defaultBasic(), clarity: 12, vibrance: 22, dehaze: 8 } } },
  { id: "portrait", name: "Portrait", note: "Softer contrast, gentler skin tones.",
    settings: { contrast: -8, saturation: -4,
      basic: { ...defaultBasic(), texture: -10, clarity: -8, vibrance: 8, highlights: -14 } } },
  { id: "landscape", name: "Landscape", note: "Deeper greens/blues, crisper detail.",
    settings: { contrast: 10, saturation: 10,
      basic: { ...defaultBasic(), clarity: 16, texture: 14, dehaze: 14, vibrance: 14 },
      detail: { ...defaultDetail(), sharpen: 45 } } },
  { id: "mono", name: "Monochrome", note: "Black and white with lifted shadows.",
    settings: { contrast: 16, saturation: -100,
      basic: { ...defaultBasic(), clarity: 14, shadows: 12, blacks: -10 } } },
  { id: "warm-film", name: "Warm Film", note: "Warm white balance, faded blacks, a little grain.",
    settings: { contrast: -6, saturation: -6,
      basic: { ...defaultBasic(), temp: 14, tint: 4, blacks: 16, highlights: -12 },
      effects: { ...defaultEffects(), grain: 22 } } },
];
export type CalibrationPreset = { id: string; name: string; note: string;
  calibration: Calibration; basic?: Partial<Basic> };
export const CALIBRATION_PRESETS: CalibrationPreset[] = [
  { id: "cal-neutral", name: "Neutral calibration", note: "Resets calibration sliders to zero.",
    calibration: defaultCalibration() },
  { id: "cal-teal-orange", name: "Teal & orange", note: "Shifts blues toward teal and warms reds.",
    calibration: { shadowTint: -18, redHue: 14, redSat: 12, greenHue: -8, greenSat: -6, blueHue: -22, blueSat: 10 } },
  { id: "cal-faded-film", name: "Faded film", note: "Muted primaries with a green-leaning shadow tint.",
    calibration: { shadowTint: 16, redHue: -10, redSat: -18, greenHue: 8, greenSat: -12, blueHue: 6, blueSat: -16 },
    basic: { blacks: 18, highlights: -10 } },
  { id: "cal-vivid-primaries", name: "Vivid primaries", note: "Pushes all three primaries harder.",
    calibration: { shadowTint: 0, redHue: 0, redSat: 22, greenHue: 0, greenSat: 18, blueHue: 0, blueSat: 22 } },
  { id: "cal-soft-pastel", name: "Soft pastel", note: "Desaturated primaries, gentle shadow tint.",
    calibration: { shadowTint: 8, redHue: 6, redSat: -22, greenHue: -6, greenSat: -20, blueHue: -8, blueSat: -18 } },
];
/** Apply a built-in lens profile's sliders, leaving everything else alone. */
export const applyLensProfile = (e: Edits, profileId: string): Edits => {
  const p = LENS_PROFILES.find((x) => x.id === profileId);
  const cur = normalizeEdits(e);
  return p ? { ...cur, lens: { ...p.lens } } : cur;
};
/** Merge a camera profile over current edits (masks/heals/crop/focal kept). */
export const applyCameraProfile = (e: Edits, profileId: string): Edits => {
  const p = CAMERA_PROFILES.find((x) => x.id === profileId);
  const cur = normalizeEdits(e);
  if (!p) return cur;
  return normalizeEdits({ ...cur, ...JSON.parse(JSON.stringify(p.settings)),
    focalX: cur.focalX, focalY: cur.focalY, masks: cur.masks, heals: cur.heals,
    redeye: cur.redeye, cropRect: cur.cropRect });
};
/** Apply a calibration preset (calibration sliders, plus its basic tweaks if any). */
export const applyCalibrationPreset = (e: Edits, presetId: string): Edits => {
  const p = CALIBRATION_PRESETS.find((x) => x.id === presetId);
  const cur = normalizeEdits(e);
  if (!p) return cur;
  return normalizeEdits({ ...cur, calibration: { ...p.calibration },
    basic: { ...cur.basic, ...(p.basic || {}) } });
};

/* ---------- publish queue + cover crops ---------- */
export type QueueStatus = "queued" | "waiting-setup" | "publishing" | "published" | "failed";
export type QueueItem = {
  id: string;
  photoId: string;
  photoName: string;
  sectionId: string; // portfolio section id, or "" when only a name was typed before setup
  sectionTitle: string;
  status: QueueStatus;
  message?: string;
  createdAt: number;
  updatedAt: number;
};
export type CoverCrop = {
  targetType: "collection" | "section";
  targetId: string; // collection id, or portfolio section id ("" until setup, then matched by name)
  targetName: string;
  photoId: string; // photo the crop was framed on ("" = first photo)
  focalX: number; focalY: number; zoom: number; // 0..100, 0..100, 1..2.5
  syncState: "local" | "waiting-setup" | "synced";
  updatedAt: number;
};

export type Membership = { collectionId: string; sort: number };

/* ---------- photo metadata / organisation (all optional, added v2) ---------- */
export type FaceTag = { id: string; name: string; x: number; y: number; r: number }; // % of frame, r = % of width
export type GpsCoord = { lat: number; lng: number; altitude?: number };
export type ExifRecord = Record<string, string | number | boolean | null>;
export type RawInfo = {
  format: string; // e.g. "CR2", "DNG", "CR3", "NEF", "ARW" (upper-case, no dot)
  preview: boolean; // src is the embedded JPEG preview (not a decode)
  /** True when src is a real LibRaw decode of the sensor data. */
  decoded?: boolean;
  /** Working-copy size stored in src, when decoded. */
  workingWidth?: number; workingHeight?: number;
  /** Sensor output size, when decoded. */
  fullWidth?: number; fullHeight?: number;
  note: string; // honest note: decoded working copy vs embedded preview
  /** True when src is a generated placeholder frame, not image data. */
  placeholder?: boolean;
  /** EXIF orientation (1..8) reported by the decoder, when known. */
  orientation?: number;
  /** Embedded preview size, when the preview path was used / reported. */
  previewWidth?: number; previewHeight?: number;
  /** Bit depth of the decode the working copy was made from (16 for LibRaw). */
  bitDepth?: number;
  /** The Photo model has no original-file field, so this is normally
   *  false/absent: the original RAW bytes are not retained. */
  originalRetained?: boolean;
  /** Private Blob pathname of the retained original RAW file, if uploaded. */
  originalPathname?: string;
  /** Session cache key for the 16-bit decode (lib/rawdecode.ts), if cached. */
  cacheKey?: string;
  warnings?: string[];
};
export type Snapshot = { id: string; name: string; createdAt: number; edits: Edits };
export type HistoryEntry = { id: string; label: string; at: number; edits: Edits };
export type PhotoComment = { id: string; author: string; text: string; at: number };
/** Caps enforced by normalizeLibrary so a corrupt/huge save cannot wedge the app. */
export const PHOTO_CAPS = {
  keywords: 100, faceTags: 50, snapshots: 30, history: 100, comments: 200,
  memberships: 100, exifEntries: 80, smartPreviewChars: 2_500_000,
  // Byte budgets (JSON chars) on top of count caps: one segmentation mask
  // can be ~600k chars, so 100 history entries could otherwise reach
  // tens of MB for a single photo and break every library save.
  historyBytes: 1_500_000, snapshotBytes: 1_000_000,
} as const;
/** EXIF keys never retained: device serials, unique ids, maker notes,
 *  embedded XML, and GPS duplicates (location lives only in Photo.gps). */
export const EXIF_DENY_KEY =
  /serial|gps|xml|packet|makernote|unique|ownername|internal|uuid|guid|latitude|longitude|cameradisplayname/i;
const jsonChars = (value: unknown): number => {
  try { return JSON.stringify(value)?.length || 0; } catch { return Number.MAX_SAFE_INTEGER; }
};
/** Prune history to the byte budget, keeping the newest entries and, for
 *  virtual copies, the copied-settings floor. Returns the adjusted index. */
export function pruneHistory(
  history: HistoryEntry[], historyIndex: number, keepFloor: boolean,
): { history: HistoryEntry[]; historyIndex: number; dropped: number } {
  if (!history.length) return { history, historyIndex: -1, dropped: 0 };
  const sizes = history.map(jsonChars);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total <= PHOTO_CAPS.historyBytes)
    return { history, historyIndex, dropped: 0 };
  const keep = new Set<number>();
  let used = 0;
  if (keepFloor) { keep.add(0); used += sizes[0]; }
  // Always keep the entry the current edits match, then newest-first.
  const priority = [historyIndex, ...history.map((_, i) => i).reverse()];
  for (const i of priority) {
    if (i < 0 || i >= history.length || keep.has(i)) continue;
    if (used + sizes[i] > PHOTO_CAPS.historyBytes && keep.size > (keepFloor ? 1 : 0)) continue;
    keep.add(i); used += sizes[i];
  }
  const keptIdx = [...keep].sort((a, b) => a - b);
  const pruned = keptIdx.map((i) => history[i]);
  const newIndex = keptIdx.indexOf(historyIndex);
  return { history: pruned,
    historyIndex: newIndex >= 0 ? newIndex : pruned.length - 1,
    dropped: history.length - pruned.length };
}
export function pruneSnapshots(snapshots: Snapshot[]): Snapshot[] {
  const sizes = snapshots.map(jsonChars);
  if (sizes.reduce((a, b) => a + b, 0) <= PHOTO_CAPS.snapshotBytes) return snapshots;
  const keep: Snapshot[] = [];
  let used = 0;
  for (let i = snapshots.length - 1; i >= 0; i -= 1) {
    if (used + sizes[i] > PHOTO_CAPS.snapshotBytes && keep.length) continue;
    keep.unshift(snapshots[i]); used += sizes[i];
  }
  return keep;
}

export type Photo = {
  id: string;
  name: string;
  caption: string;
  src: string; // data URL on this device, or /api/photo?path=... when stored privately in the cloud
  pathname?: string; // private Blob pathname (cloud mode only)
  rating: number; // 0..5
  flag: Flag;
  edits: Edits;
  memberships: Membership[]; // empty = unassigned pool
  sort: number; // order in All / Pool
  createdAt: number;
  sample?: boolean;
  keywords?: string[];
  faceTags?: FaceTag[]; // manually placed name tags (no face recognition)
  gps?: GpsCoord | null;
  exif?: ExifRecord;
  raw?: RawInfo | null;
  virtualCopyOf?: string | null; // id of the photo this is a virtual copy of
  snapshots?: Snapshot[];
  history?: HistoryEntry[]; // newest last, capped at PHOTO_CAPS.history
  historyIndex?: number; // entry the current edits match; -1 = before first entry (original).
  // For a virtual copy, entry 0 is the "Copied settings" floor: undo never goes past it.
  comments?: PhotoComment[];
  smartPreview?: string; // small data URL preview for offline/quick browsing
  folder?: string; // folder path label, e.g. "2026/California"
  colorLabel?: string; // red/yellow/green/blue/purple or ""
  stackId?: string; // photos sharing a stackId form one stack
  stackTop?: boolean; // shown when the stack is collapsed
  /** SHA-256 (hex) of the imported file bytes; keys preview caches. */
  contentHash?: string;
  /** Retained original file (RAW or oversized original) in private storage. */
  originalPathname?: string;
  originalName?: string;
  originalBytes?: number;
  /** Set while the photo sits in Library.trash. */
  deletedAt?: number;
};
export type Collection = { id: string; name: string; sort: number };
export type SharedAlbum = {
  id: string; name: string; collectionId: string;
  createdAt: number; updatedAt: number;
  comments: PhotoComment[]; // album-level comments (same shape as photo comments)
  note?: string;
};
export type BackupMeta = {
  id: string; createdAt: number; label: string;
  photoCount: number; collectionCount: number;
  sizeBytes?: number; note?: string;
};
export const LIBRARY_VERSION = 2;
export type Library = {
  collections: Collection[];
  photos: Photo[];
  presets: Preset[];
  publishQueue: QueueItem[];
  coverCrops: CoverCrop[];
  /**
   * The fields below are optional in the type so older saved libraries (and
   * code that builds a Library literal without them) still typecheck, but
   * emptyLibrary() and normalizeLibrary() always populate them.
   */
  version?: number; // LIBRARY_VERSION for current saves; absent/1 = legacy
  catalogName?: string;
  sharedAlbums?: SharedAlbum[];
  backups?: BackupMeta[]; // metadata about catalog backups, not the backups themselves
  /** Soft-deleted photos. Originals are kept until permanently deleted. */
  trash?: Photo[];
};
export const emptyLibrary = (): Library => ({
  collections: [], photos: [], presets: [], publishQueue: [], coverCrops: [],
  version: LIBRARY_VERSION, catalogName: "My Catalog", sharedAlbums: [], backups: [],
  trash: [],
});

const str = (v: any, fallback: string, max: number) =>
  typeof v === "string" ? v.slice(0, max) : fallback;
const normalizeComment = (c: any, i: number): PhotoComment => ({
  id: str(c?.id, `comment-${i}`, 80) || `comment-${i}`,
  author: str(c?.author, "You", 60),
  text: str(c?.text, "", 2000),
  at: num(c?.at, 0, 0, Number.MAX_SAFE_INTEGER),
});
const normalizeComments = (raw: any, cap: number): PhotoComment[] =>
  Array.isArray(raw) ? raw.slice(-cap).map(normalizeComment).filter((c) => c.text) : [];
export function normalizePhoto(raw: any, i = 0, warnings?: NormalizeWarnings): Photo {
  const p = raw && typeof raw === "object" ? raw : {};
  warnCap(warnings, p.keywords, PHOTO_CAPS.keywords, "Keywords");
  warnCap(warnings, p.faceTags, PHOTO_CAPS.faceTags, "Face tags");
  warnCap(warnings, p.snapshots, PHOTO_CAPS.snapshots, "Snapshots (oldest dropped)");
  warnCap(warnings, p.history, PHOTO_CAPS.history, "History (oldest dropped)");
  warnCap(warnings, p.comments, PHOTO_CAPS.comments, "Comments (oldest dropped)");
  warnCap(warnings, p.memberships, PHOTO_CAPS.memberships, "Memberships");
  if (p.exif && typeof p.exif === "object")
    warnCap(warnings, Object.keys(p.exif), PHOTO_CAPS.exifEntries, "EXIF entries");
  if (typeof p.smartPreview === "string" && p.smartPreview.length > PHOTO_CAPS.smartPreviewChars)
    warnMsg(warnings, "Smart preview dropped (over size cap).");
  if (typeof p.name === "string" && p.name.length > 200)
    warnMsg(warnings, "Photo name truncated to 200 characters.");
  if (typeof p.caption === "string" && p.caption.length > 2000)
    warnMsg(warnings, "Caption truncated to 2000 characters.");
  const keywords: string[] = [];
  if (Array.isArray(p.keywords)) {
    const seen = new Set<string>();
    for (const k of p.keywords) {
      const kw = str(k, "", 60).trim();
      if (kw && !seen.has(kw.toLowerCase())) { seen.add(kw.toLowerCase()); keywords.push(kw); }
      if (keywords.length >= PHOTO_CAPS.keywords) break;
    }
  }
  const exif: ExifRecord = {};
  if (p.exif && typeof p.exif === "object") {
    for (const [k, v] of Object.entries(p.exif).slice(0, PHOTO_CAPS.exifEntries)) {
      if (EXIF_DENY_KEY.test(k)) continue;
      if (typeof v === "string") exif[k.slice(0, 60)] = v.slice(0, 300);
      else if (typeof v === "number" && Number.isFinite(v)) exif[k.slice(0, 60)] = v;
      else if (typeof v === "boolean" || v === null) exif[k.slice(0, 60)] = v as boolean | null;
    }
  }
  const rawHistory: HistoryEntry[] = (() => {
    const hist = Array.isArray(p.history) ? p.history.slice(-PHOTO_CAPS.history).map((h: any, j: number) => ({
      id: str(h?.id, `history-${j}`, 80) || `history-${j}`,
      label: str(h?.label, "Edit", 120),
      at: num(h?.at, 0, 0, Number.MAX_SAFE_INTEGER),
      edits: normalizeEdits(h?.edits),
    })) : [];
    if (typeof p.virtualCopyOf === "string" && p.virtualCopyOf && hist.length === 0)
      hist.push({ id: "history-copied-settings", label: "Copied settings",
        at: num(p.createdAt, 0, 0, Number.MAX_SAFE_INTEGER), edits: normalizeEdits(p.edits) });
    return hist;
  })();
  const rawHistoryIndex = (() => {
    const idx = typeof p.historyIndex === "number" && Number.isFinite(p.historyIndex)
      ? Math.round(p.historyIndex) : rawHistory.length - 1;
    return Math.min(rawHistory.length - 1, Math.max(-1, idx));
  })();
  const prunedHistory = pruneHistory(rawHistory, rawHistoryIndex,
    typeof p.virtualCopyOf === "string" && Boolean(p.virtualCopyOf));
  if (prunedHistory.dropped)
    warnMsg(warnings, `History pruned to fit the size budget (${prunedHistory.dropped} oldest dropped).`);
  const gps = p.gps && Number.isFinite(Number(p.gps.lat)) && Number.isFinite(Number(p.gps.lng)) &&
    Math.abs(Number(p.gps.lat)) <= 90 && Math.abs(Number(p.gps.lng)) <= 180
    ? { lat: Number(p.gps.lat), lng: Number(p.gps.lng),
        ...(Number.isFinite(Number(p.gps.altitude)) && p.gps.altitude !== undefined
          ? { altitude: Number(p.gps.altitude) } : {}) }
    : null;
  return {
    ...p, // keep unknown fields for forward compatibility; known fields below win
    id: str(p.id, `photo-${i}`, 120) || `photo-${i}`,
    name: str(p.name, "Untitled", 200),
    caption: str(p.caption, "", 2000),
    src: typeof p.src === "string" ? p.src : "",
    ...(typeof p.pathname === "string" && p.pathname ? { pathname: p.pathname.slice(0, 500) } : { pathname: undefined }),
    rating: Math.round(num(p.rating, 0, 0, 5)),
    flag: p.flag === "pick" || p.flag === "reject" ? p.flag : "none",
    edits: normalizeEdits(p.edits, warnings),
    memberships: Array.isArray(p.memberships)
      ? p.memberships.slice(0, PHOTO_CAPS.memberships)
          .filter((m: any) => m && typeof m.collectionId === "string")
          .map((m: any) => ({ collectionId: m.collectionId.slice(0, 120), sort: num(m.sort, 0, -1e9, 1e9) }))
      : [],
    sort: num(p.sort, i * 10, -1e9, 1e9),
    createdAt: num(p.createdAt, 0, 0, Number.MAX_SAFE_INTEGER),
    sample: Boolean(p.sample) || undefined,
    keywords,
    faceTags: Array.isArray(p.faceTags) ? p.faceTags.slice(0, PHOTO_CAPS.faceTags).map((f: any, j: number) => ({
      id: str(f?.id, `face-${j}`, 80) || `face-${j}`, name: str(f?.name, "", 60),
      x: num(f?.x, 50, 0, 100), y: num(f?.y, 50, 0, 100), r: num(f?.r, 6, 0.5, 40),
    })) : [],
    gps,
    exif,
    raw: p.raw && typeof p.raw === "object" && typeof p.raw.format === "string"
      ? { format: p.raw.format.slice(0, 12).toUpperCase(), preview: Boolean(p.raw.preview),
          ...(p.raw.decoded ? { decoded: true } : {}),
          ...(Number.isFinite(Number(p.raw.workingWidth)) && p.raw.workingWidth
            ? { workingWidth: Math.round(Number(p.raw.workingWidth)),
                workingHeight: Math.round(Number(p.raw.workingHeight) || 0) } : {}),
          ...(Number.isFinite(Number(p.raw.fullWidth)) && p.raw.fullWidth
            ? { fullWidth: Math.round(Number(p.raw.fullWidth)),
                fullHeight: Math.round(Number(p.raw.fullHeight) || 0) } : {}),
          ...(p.raw.placeholder ? { placeholder: true } : {}),
          ...(Number.isFinite(Number(p.raw.orientation)) && p.raw.orientation
            ? { orientation: Math.round(Number(p.raw.orientation)) } : {}),
          ...(Number.isFinite(Number(p.raw.previewWidth)) && p.raw.previewWidth
            ? { previewWidth: Math.round(Number(p.raw.previewWidth)),
                previewHeight: Math.round(Number(p.raw.previewHeight) || 0) } : {}),
          ...(Number.isFinite(Number(p.raw.bitDepth)) && p.raw.bitDepth
            ? { bitDepth: Math.round(Number(p.raw.bitDepth)) } : {}),
          ...(p.raw.originalRetained ? { originalRetained: true } : {}),
          ...(typeof p.raw.originalPathname === "string" && p.raw.originalPathname
            ? { originalPathname: p.raw.originalPathname.slice(0, 500) } : {}),
          ...(typeof p.raw.cacheKey === "string" && p.raw.cacheKey
            ? { cacheKey: p.raw.cacheKey.slice(0, 128) } : {}),
          ...(Array.isArray(p.raw.warnings)
            ? { warnings: p.raw.warnings.slice(0, 10).map((w: any) => String(w).slice(0, 300)) } : {}),
          note: str(p.raw.note, "", 300) }
      : null,
    virtualCopyOf: typeof p.virtualCopyOf === "string" && p.virtualCopyOf ? p.virtualCopyOf.slice(0, 120) : null,
    snapshots: pruneSnapshots(Array.isArray(p.snapshots) ? p.snapshots.slice(-PHOTO_CAPS.snapshots).map((s: any, j: number) => ({
      id: str(s?.id, `snapshot-${j}`, 80) || `snapshot-${j}`,
      name: str(s?.name, `Snapshot ${j + 1}`, 80),
      createdAt: num(s?.createdAt, 0, 0, Number.MAX_SAFE_INTEGER),
      edits: normalizeEdits(s?.edits),
    })) : []),
    history: prunedHistory.history,
    historyIndex: prunedHistory.historyIndex,
    comments: normalizeComments(p.comments, PHOTO_CAPS.comments),
    // Keep a smart preview only while it stays small; a huge one is dropped, not kept.
    ...(typeof p.smartPreview === "string" && p.smartPreview.startsWith("data:image/") &&
        p.smartPreview.length <= PHOTO_CAPS.smartPreviewChars
      ? { smartPreview: p.smartPreview } : { smartPreview: undefined }),
    folder: str(p.folder, "", 200),
    colorLabel: ["red","yellow","green","blue","purple"].includes(p.colorLabel) ? p.colorLabel : "",
    stackId: typeof p.stackId === "string" ? p.stackId.slice(0, 120) : "",
    stackTop: Boolean(p.stackTop),
    ...(typeof p.contentHash === "string" && /^[a-f0-9]{16,128}$/i.test(p.contentHash)
      ? { contentHash: p.contentHash.toLowerCase() } : { contentHash: undefined }),
    ...(typeof p.originalPathname === "string" && p.originalPathname
      ? { originalPathname: p.originalPathname.slice(0, 500) } : { originalPathname: undefined }),
    ...(typeof p.originalName === "string" && p.originalName
      ? { originalName: p.originalName.slice(0, 240) } : { originalName: undefined }),
    ...(Number.isFinite(Number(p.originalBytes)) && Number(p.originalBytes) > 0
      ? { originalBytes: Math.round(Number(p.originalBytes)) } : { originalBytes: undefined }),
    ...(Number.isFinite(Number(p.deletedAt)) && Number(p.deletedAt) > 0
      ? { deletedAt: Number(p.deletedAt) } : { deletedAt: undefined }),
  };
}
/** A virtual copy: same src/metadata, its own edits, pointing back at the original. */
export const makeVirtualCopy = (photo: Photo, id: string): Photo => normalizePhoto({
  ...JSON.parse(JSON.stringify(photo)), id,
  name: `${photo.name} (copy)`, virtualCopyOf: photo.virtualCopyOf || photo.id,
  snapshots: [], comments: [],
  // The copy's history starts at the copied settings; undo stops there.
  history: [{ id: "history-copied-settings", label: "Copied settings", at: Date.now(),
    edits: JSON.parse(JSON.stringify(normalizeEdits(photo.edits))) }],
  historyIndex: 0,
});
export const makeSnapshot = (photo: Photo, id: string, name: string, at = Date.now()): Snapshot => ({
  id, name: name.slice(0, 80) || "Snapshot", createdAt: at,
  edits: JSON.parse(JSON.stringify(normalizeEdits(photo.edits))),
});
/** Return the photo with a history entry for its current edits appended (capped). */
export const withHistory = (photo: Photo, label: string, at = Date.now()): Photo => {
  const idx = Math.min((photo.history || []).length - 1, photo.historyIndex ?? (photo.history || []).length - 1);
  const kept = (photo.history || []).slice(0, idx + 1); // a new step drops the redo tail
  const edits = JSON.parse(JSON.stringify(normalizeEdits(photo.edits)));
  // Unchanged edits never append a duplicate entry.
  if (idx >= 0 && JSON.stringify(kept[idx]?.edits) === JSON.stringify(edits))
    return { ...photo, history: kept, historyIndex: idx };
  const history = [...kept, {
    id: `history-${at}-${kept.length}`, label: label.slice(0, 120), at, edits,
  }].slice(-PHOTO_CAPS.history);
  const pruned = pruneHistory(history, history.length - 1, Boolean(photo.virtualCopyOf));
  return { ...photo, history: pruned.history, historyIndex: pruned.historyIndex };
};
export const makeSharedAlbum = (id: string, name: string, collectionId: string, at = Date.now()): SharedAlbum => ({
  id, name: name.slice(0, 80) || "Shared album", collectionId,
  createdAt: at, updatedAt: at, comments: [],
});

export function normalizeLibrary(raw: any, warnings?: NormalizeWarnings): Library {
  if (!raw || typeof raw !== "object") return emptyLibrary();
  warnCap(warnings, raw.collections, 500, "Collections");
  warnCap(warnings, raw.photos, 10000, "Photos");
  warnCap(warnings, raw.presets, 500, "Presets");
  warnCap(warnings, raw.publishQueue, 1000, "Publish queue (oldest dropped)");
  warnCap(warnings, raw.coverCrops, 1000, "Cover crops");
  warnCap(warnings, raw.sharedAlbums, 200, "Shared albums");
  warnCap(warnings, raw.backups, 100, "Backups (oldest dropped)");
  warnCap(warnings, raw.trash, 2000, "Trash (oldest dropped)");
  const queueStatuses: QueueStatus[] = ["queued", "waiting-setup", "publishing", "published", "failed"];
  return {
    collections: (Array.isArray(raw.collections) ? raw.collections : []).slice(0, 500)
      .filter((c: any) => c && typeof c === "object")
      .map((c: any, i: number) => ({
        id: str(c.id, `collection-${i}`, 120) || `collection-${i}`,
        name: str(c.name, "Untitled collection", 120),
        sort: num(c.sort, i * 10, -1e9, 1e9),
      })),
    photos: (() => {
      const collectionIds = new Set((Array.isArray(raw.collections) ? raw.collections : [])
        .map((c: any) => String(c?.id || "")));
      return (Array.isArray(raw.photos) ? raw.photos : []).slice(0, 10000).map((photoRaw: any, i: number) => normalizePhoto(photoRaw, i, warnings))
        .map((photo: Photo) => ({ ...photo,
          memberships: photo.memberships.filter((m: Membership) => collectionIds.has(m.collectionId)) }));
    })(),
    presets: (Array.isArray(raw.presets) ? raw.presets : []).slice(0, 500)
      .map(normalizePreset).filter(Boolean) as Preset[],
    publishQueue: (Array.isArray(raw.publishQueue) ? raw.publishQueue : []).slice(-1000).map((q: any, i: number) => ({
      id: str(q?.id, `queue-${i}`, 120) || `queue-${i}`,
      photoId: str(q?.photoId, "", 120), photoName: str(q?.photoName, "", 200),
      sectionId: str(q?.sectionId, "", 120), sectionTitle: str(q?.sectionTitle, "", 200),
      // A reload mid-publish must not claim success or loop forever.
      status: (q?.status === "publishing" ? "queued"
        : queueStatuses.includes(q?.status) ? q.status : "queued") as QueueStatus,
      ...(typeof q?.message === "string" ? { message: q.message.slice(0, 500) } : {}),
      createdAt: num(q?.createdAt, 0, 0, Number.MAX_SAFE_INTEGER),
      updatedAt: num(q?.updatedAt, 0, 0, Number.MAX_SAFE_INTEGER),
    })),
    coverCrops: (Array.isArray(raw.coverCrops) ? raw.coverCrops : []).slice(0, 1000)
      .filter((c: any) => c && typeof c === "object")
      .map((c: any) => ({
        targetType: c.targetType === "section" ? "section" as const : "collection" as const,
        targetId: str(c.targetId, "", 120), targetName: str(c.targetName, "", 200),
        photoId: str(c.photoId, "", 120),
        focalX: num(c.focalX, 50, 0, 100), focalY: num(c.focalY, 50, 0, 100),
        zoom: num(c.zoom, 1, 1, 2.5),
        syncState: (["local", "waiting-setup", "synced"].includes(c.syncState) ? c.syncState : "local") as CoverCrop["syncState"],
        updatedAt: num(c.updatedAt, 0, 0, Number.MAX_SAFE_INTEGER),
      })),
    version: LIBRARY_VERSION,
    catalogName: str(raw.catalogName, "My Catalog", 120) || "My Catalog",
    sharedAlbums: (Array.isArray(raw.sharedAlbums) ? raw.sharedAlbums : []).slice(0, 200)
      .filter((a: any) => a && typeof a === "object")
      .map((a: any, i: number) => ({
        id: str(a.id, `album-${i}`, 120) || `album-${i}`,
        name: str(a.name, "Shared album", 80),
        collectionId: str(a.collectionId, "", 120),
        createdAt: num(a.createdAt, 0, 0, Number.MAX_SAFE_INTEGER),
        updatedAt: num(a.updatedAt, 0, 0, Number.MAX_SAFE_INTEGER),
        comments: normalizeComments(a.comments, PHOTO_CAPS.comments),
        ...(typeof a.note === "string" ? { note: a.note.slice(0, 1000) } : {}),
      })),
    backups: (Array.isArray(raw.backups) ? raw.backups : []).slice(-100)
      .filter((b: any) => b && typeof b === "object")
      .map((b: any, i: number) => ({
        id: str(b.id, `backup-${i}`, 120) || `backup-${i}`,
        createdAt: num(b.createdAt, 0, 0, Number.MAX_SAFE_INTEGER),
        label: str(b.label, "Catalog backup", 120),
        photoCount: Math.round(num(b.photoCount, 0, 0, 1e7)),
        collectionCount: Math.round(num(b.collectionCount, 0, 0, 1e6)),
        ...(Number.isFinite(Number(b.sizeBytes)) && b.sizeBytes !== undefined
          ? { sizeBytes: Math.max(0, Math.round(Number(b.sizeBytes))) } : {}),
        ...(typeof b.note === "string" ? { note: b.note.slice(0, 500) } : {}),
      })),
    trash: (Array.isArray(raw.trash) ? raw.trash : []).slice(-2000)
      .filter((t: any) => t && typeof t === "object")
      .map((t: any, i: number) => normalizePhoto(t, i, warnings)),
  };
}
export const filterCss = (e: Pick<Edits, "exposure" | "contrast" | "saturation">) =>
  `brightness(${(1 + e.exposure / 100).toFixed(3)}) contrast(${(1 + e.contrast / 100).toFixed(3)}) saturate(${Math.max(0, 1 + e.saturation / 100).toFixed(3)})`;
export const aspectValue = (a: Aspect): number | null =>
  a === "1:1" ? 1 : a === "4:5" ? 4 / 5 : a === "3:2" ? 3 / 2 : a === "16:9" ? 16 / 9 : null;

/** normalize* variants that also return every truncation/clamp warning. */
export const normalizeEditsWithReport = (raw: any) => {
  const warnings: NormalizeWarnings = [];
  return { edits: normalizeEdits(raw, warnings), warnings };
};
export const normalizeLibraryWithReport = (raw: any) => {
  const warnings: NormalizeWarnings = [];
  return { library: normalizeLibrary(raw, warnings), warnings };
};
