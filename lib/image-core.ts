/* Pure image math shared by render / rawdecode / segment / autograde.
 * No DOM, no imports: tests/image.test.mjs imports this file directly
 * under Node's type stripping, so keep it erasable-types-only.
 *
 * Coordinate convention (mask anchoring): brush / radial / linear /
 * heal / redeye coordinates stored in edits are percentages of the
 * FULL, uncropped, unflipped frame. Render maps them through the crop
 * window with the helpers below; flip / rotate / straighten /
 * perspective are applied after local edits, so local edits move with
 * the image. UI pointer handling must convert display percentages back
 * with displayToFullFrame() before storing them. */

export const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
export const clamp01 = (v: number) => clamp(v, 0, 1);
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / Math.max(1e-9, b - a));
  return t * t * (3 - 2 * t);
};

/* ---------- sRGB transfer (float, values may leave 0..1) ---------- */
export const srgbToLinear = (v: number) =>
  v <= 0.04045 ? v / 12.92 : Math.pow(Math.max(0, (v + 0.055) / 1.055), 2.4);
export const linearToSrgb = (v: number) =>
  v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(Math.max(0, v), 1 / 2.4) - 0.055;

/* ---------- tone curves: monotone cubic (PCHIP), exact endpoints ---------- */
export type CurvePointLike = { x: number; y: number };

/**
 * Sanitise curve control points: clamp to 0..255, sort by x, merge
 * duplicate x by averaging y, and guarantee endpoints at x=0 and x=255
 * (extrapolated from the nearest segment, clamped) so the curve is
 * defined over the whole domain instead of flat-clipping outside the
 * outermost points. Returns warnings for anything it had to change.
 */
export function sanitizeCurvePoints(
  raw: CurvePointLike[] | undefined, warnings?: string[],
): CurvePointLike[] {
  const pts = (Array.isArray(raw) ? raw : [])
    .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => ({ x: clamp(p.x, 0, 255), y: clamp(p.y, 0, 255) }))
    .sort((a, b) => a.x - b.x);
  if (pts.length < 2) return [{ x: 0, y: 0 }, { x: 255, y: 255 }];
  const merged: CurvePointLike[] = [];
  for (const p of pts) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.5) {
      last.y = (last.y + p.y) / 2;
      warnings?.push("Curve points at the same x were merged.");
    } else merged.push({ ...p });
  }
  if (merged.length < 2) return [{ x: 0, y: 0 }, { x: 255, y: 255 }];
  if (merged[0].x > 0) {
    const [a, b] = merged;
    const slope = (b.y - a.y) / Math.max(1, b.x - a.x);
    merged.unshift({ x: 0, y: clamp(a.y - slope * a.x, 0, 255) });
    warnings?.push("Curve had no point at x=0; endpoint extrapolated.");
  }
  const lastPt = merged[merged.length - 1];
  if (lastPt.x < 255) {
    const a = merged[merged.length - 2];
    const slope = (lastPt.y - a.y) / Math.max(1, lastPt.x - a.x);
    merged.push({ x: 255, y: clamp(lastPt.y + slope * (255 - lastPt.x), 0, 255) });
    warnings?.push("Curve had no point at x=255; endpoint extrapolated.");
  }
  return merged;
}

/** Fritsch–Carlson slopes: interpolation never overshoots or reverses
 *  direction between two control points (locally monotone). */
function pchipSlopes(pts: CurvePointLike[]): number[] {
  const n = pts.length, d: number[] = [], m: number[] = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++)
    d.push((pts[i + 1].y - pts[i].y) / Math.max(1e-9, pts[i + 1].x - pts[i].x));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) m[i] = 0;
    else {
      const h0 = pts[i].x - pts[i - 1].x, h1 = pts[i + 1].x - pts[i].x;
      const w0 = 2 * h1 + h0, w1 = h1 + 2 * h0;
      m[i] = (w0 + w1) / (w0 / d[i - 1] + w1 / d[i]);
    }
  }
  return m;
}

/** Evaluate a curve at x (0..255 domain, float). Outside the domain the
 *  end segments are extended linearly so float pipeline values above
 *  white / below black are shaped, not hard-clipped, by the curve. */
/** Pre-sanitised curve evaluator for per-pixel use. */
export function makeCurveEvaluator(rawPts: CurvePointLike[]): (x: number) => number {
  const pts = sanitizeCurvePoints(rawPts);
  const m = pchipSlopes(pts);
  return (x: number) => evaluateSanitized(pts, m, x);
}
function evaluateSanitized(pts: CurvePointLike[], m: number[], x: number): number {
  if (x <= pts[0].x) return pts[0].y + m[0] * (x - pts[0].x);
  const last = pts[pts.length - 1];
  if (x >= last.x) return last.y + m[m.length - 1] * (x - last.x);
  let i = 1;
  while (i < pts.length - 1 && x > pts[i].x) i++;
  const a = pts[i - 1], b = pts[i], h = b.x - a.x, t = (x - a.x) / h;
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * a.y + (t3 - 2 * t2 + t) * h * m[i - 1]
    + (-2 * t3 + 3 * t2) * b.y + (t3 - t2) * h * m[i];
}
export function evaluateCurve(rawPts: CurvePointLike[], x: number): number {
  return makeCurveEvaluator(rawPts)(x);
}
export const isIdentityCurve = (pts: CurvePointLike[] | undefined) => {
  const p = sanitizeCurvePoints(pts);
  return p.length === 2 && p[0].y === 0 && p[1].y === 255;
};

/* ---------- crop / geometry anchoring ---------- */
export type CropFractions = { x: number; y: number; w: number; h: number };
export const FULL_CROP: CropFractions = { x: 0, y: 0, w: 1, h: 1 };

/** Full-frame % point -> % of the cropped frame (may leave 0..100). */
export function fullFrameToCrop(p: { x: number; y: number }, crop: CropFractions) {
  return {
    x: ((p.x / 100 - crop.x) / Math.max(1e-9, crop.w)) * 100,
    y: ((p.y / 100 - crop.y) / Math.max(1e-9, crop.h)) * 100,
  };
}
/** % of the cropped frame -> full-frame % point. */
export function cropToFullFrame(p: { x: number; y: number }, crop: CropFractions) {
  return {
    x: (crop.x + (p.x / 100) * crop.w) * 100,
    y: (crop.y + (p.y / 100) * crop.h) * 100,
  };
}
export type ShapeGeomLike = {
  points: { x: number; y: number; r: number }[];
  cx: number; cy: number; rx: number; ry: number; angle: number;
};
/**
 * Map a stored full-frame shape into cropped-frame percentages.
 * Radii are % of frame width/height, so they rescale by the crop
 * fraction; the angle is corrected for the anisotropic rescale so a
 * rotated radial / linear gradient keeps its on-image direction.
 */
export function shapeToCrop<T extends ShapeGeomLike>(g: T, crop: CropFractions): T {
  const c = fullFrameToCrop({ x: g.cx, y: g.cy }, crop);
  const rad = (g.angle * Math.PI) / 180;
  // Direction vector in full-frame % space, rescaled into crop % space.
  const dx = Math.cos(rad) / Math.max(1e-9, crop.w);
  const dy = Math.sin(rad) / Math.max(1e-9, crop.h);
  return {
    ...g,
    points: g.points.map((p) => {
      const q = fullFrameToCrop(p, crop);
      return { x: q.x, y: q.y, r: p.r / Math.max(1e-9, crop.w) };
    }),
    cx: c.x, cy: c.y,
    rx: g.rx / Math.max(1e-9, crop.w),
    ry: g.ry / Math.max(1e-9, crop.h),
    angle: (Math.atan2(dy, dx) * 180) / Math.PI,
  };
}
/** Inverse of shapeToCrop, for UI code storing a shape painted on the crop. */
export function shapeFromCrop<T extends ShapeGeomLike>(g: T, crop: CropFractions): T {
  const c = cropToFullFrame({ x: g.cx, y: g.cy }, crop);
  const rad = (g.angle * Math.PI) / 180;
  const dx = Math.cos(rad) * crop.w, dy = Math.sin(rad) * crop.h;
  return {
    ...g,
    points: g.points.map((p) => {
      const q = cropToFullFrame(p, crop);
      return { x: q.x, y: q.y, r: p.r * crop.w };
    }),
    cx: c.x, cy: c.y, rx: g.rx * crop.w, ry: g.ry * crop.h,
    angle: (Math.atan2(dy, dx) * 180) / Math.PI,
  };
}
export type DisplayGeometry = {
  crop: CropFractions;
  flipH?: boolean; flipV?: boolean; rotate?: number; // 0|90|180|270, applied after crop
};
/**
 * Convert a pointer position (% of the displayed, cropped, flipped /
 * rotated preview) to stored full-frame %. Straighten and perspective
 * are not inverted here (perspective has no cheap exact inverse in
 * % space); painting while those are active is approximate.
 */
export function displayToFullFrame(p: { x: number; y: number }, g: DisplayGeometry) {
  let { x, y } = p;
  const rot = ((g.rotate || 0) % 360 + 360) % 360;
  // Undo rotate (display -> pre-rotate crop space), then flips.
  if (rot === 90) { const t = x; x = y; y = 100 - t; }
  else if (rot === 180) { x = 100 - x; y = 100 - y; }
  else if (rot === 270) { const t = x; x = 100 - y; y = t; }
  if (g.flipH) x = 100 - x;
  if (g.flipV) y = 100 - y;
  return cropToFullFrame({ x, y }, g.crop);
}
export function fullFrameToDisplay(p: { x: number; y: number }, g: DisplayGeometry) {
  let { x, y } = fullFrameToCrop(p, g.crop);
  if (g.flipH) x = 100 - x;
  if (g.flipV) y = 100 - y;
  const rot = ((g.rotate || 0) % 360 + 360) % 360;
  if (rot === 90) { const t = x; x = 100 - y; y = t; }
  else if (rot === 180) { x = 100 - x; y = 100 - y; }
  else if (rot === 270) { const t = x; x = y; y = 100 - t; }
  return { x, y };
}

/* ---------- EXIF orientation ---------- */
/** EXIF orientation 1..8 -> transform that makes the image upright. */
export function orientationTransform(orientation: number | undefined) {
  switch (orientation) {
    case 2: return { rotateDeg: 0, flipH: true, flipV: false, swapsAxes: false };
    case 3: return { rotateDeg: 180, flipH: false, flipV: false, swapsAxes: false };
    case 4: return { rotateDeg: 0, flipH: false, flipV: true, swapsAxes: false };
    case 5: return { rotateDeg: 90, flipH: true, flipV: false, swapsAxes: true };
    case 6: return { rotateDeg: 90, flipH: false, flipV: false, swapsAxes: true };
    case 7: return { rotateDeg: 270, flipH: true, flipV: false, swapsAxes: true };
    case 8: return { rotateDeg: 270, flipH: false, flipV: false, swapsAxes: true };
    default: return { rotateDeg: 0, flipH: false, flipV: false, swapsAxes: false };
  }
}
export function orientedDimensions(w: number, h: number, orientation: number | undefined) {
  return orientationTransform(orientation).swapsAxes
    ? { width: h, height: w } : { width: w, height: h };
}
/** LibRaw `flip` code (dcraw -t values) -> nearest EXIF orientation. */
export function rawFlipToExifOrientation(flip: number | undefined): number {
  switch (flip) {
    case 3: return 3; case 5: return 8; case 6: return 6;
    case 1: return 2; case 2: return 4; case 4: return 5; case 7: return 7;
    default: return 1;
  }
}
/**
 * Honest import note about orientation / ICC. Browsers apply EXIF
 * orientation when decoding an <img> (image-orientation: from-image)
 * and report oriented natural sizes, so render must NOT rotate again;
 * canvas re-encode drops the source ICC profile and the working copy
 * is treated as sRGB, so Display P3 / Adobe RGB sources lose their
 * tagging (and any out-of-sRGB colours are clipped by the decode).
 */
export function importColorNote(opts: {
  format?: string; orientation?: number; iccProfile?: string | null;
  colorSpaceTag?: string | null;
}): string {
  const parts: string[] = [];
  if (opts.orientation && opts.orientation !== 1)
    parts.push(`EXIF orientation ${opts.orientation} is applied by the browser decode; dimensions shown are the oriented size and no extra rotation is applied.`);
  const tag = opts.iccProfile || opts.colorSpaceTag;
  if (tag && !/srgb/i.test(tag))
    parts.push(`Source is tagged ${tag}; the stored working copy is sRGB, so colours outside sRGB are clipped at import and the original profile is not retained.`);
  else
    parts.push("Working copy is treated as sRGB; any embedded ICC profile is not retained on re-encode.");
  return parts.join(" ");
}

/* ---------- lens distortion / chromatic aberration ---------- */
/**
 * Source sample point for an output pixel under manual lens correction.
 * Sign convention: positive distortion corrects BARREL distortion
 * (wide lenses; the built-in wide profiles use positive values), so an
 * output pixel samples closer to the centre and the image is stretched
 * outward. Negative corrects pincushion. (The previous implementation
 * had this sign backwards.) Chromatic splits red/blue radially:
 * positive moves the red sample outward and blue inward.
 * Coordinates are pixels; centre may be offset (crop window).
 */
export function lensSamplePoint(
  x: number, y: number, w: number, h: number,
  distortion: number, chromatic: number,
  centreX = w / 2, centreY = h / 2,
): { r: [number, number]; g: [number, number]; b: [number, number] } {
  const maxR = Math.hypot(Math.max(centreX, w - centreX), Math.max(centreY, h - centreY)) || 1;
  const nx = (x - centreX) / maxR, ny = (y - centreY) / maxR;
  const r2 = nx * nx + ny * ny;
  const k = clamp(distortion, -100, 100) / 100 * 0.45;
  const scale = 1 - k * r2; // barrel correction samples inward
  const sx = centreX + (x - centreX) * scale;
  const sy = centreY + (y - centreY) * scale;
  const ca = clamp(chromatic, -100, 100) / 100 * 0.012;
  return {
    r: [centreX + (sx - centreX) * (1 + ca), centreY + (sy - centreY) * (1 + ca)],
    g: [sx, sy],
    b: [centreX + (sx - centreX) * (1 - ca), centreY + (sy - centreY) * (1 - ca)],
  };
}

/** Bilinear sample of one channel of an interleaved float buffer.
 *  Outside the frame returns 0 and inside=false (transparency, not
 *  edge-smearing), unless clampEdges is set. */
export function bilinearChannel(
  data: Float32Array, w: number, h: number, channels: number, ch: number,
  x: number, y: number, clampEdges = false,
): { value: number; inside: boolean } {
  if (!clampEdges && (x < -0.5 || y < -0.5 || x > w - 0.5 || y > h - 0.5))
    return { value: 0, inside: false };
  const cx = clamp(x, 0, w - 1), cy = clamp(y, 0, h - 1);
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = cx - x0, fy = cy - y0;
  const at = (xx: number, yy: number) => data[(yy * w + xx) * channels + ch];
  const v = at(x0, y0) * (1 - fx) * (1 - fy) + at(x1, y0) * fx * (1 - fy)
    + at(x0, y1) * (1 - fx) * fy + at(x1, y1) * fx * fy;
  return { value: v, inside: true };
}

/* ---------- mask shape alpha (distance-field, union not accumulate) ---------- */
/** Alpha for a normalised distance d (1 = shape edge) and feather
 *  0..100. Feather 0 is a hard edge with ~1px anti-aliasing handled by
 *  the caller passing d in pixel units via featherPx. */
export function featherAlpha(d: number, featherPct: number): number {
  const f = clamp(featherPct, 0, 100) / 100;
  if (f <= 0.001) return d <= 1 ? 1 : 0;
  return 1 - smoothstep(1 - f, 1, d);
}
/** Elliptical radial alpha at a pixel, honouring rotation angle. */
export function radialAlphaAt(
  px: number, py: number, cx: number, cy: number,
  rx: number, ry: number, angleDeg: number, featherPct: number,
): number {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = px - cx, dy = py - cy;
  const u = (dx * Math.cos(rad) + dy * Math.sin(rad)) / Math.max(1, rx);
  const v = (-dx * Math.sin(rad) + dy * Math.cos(rad)) / Math.max(1, ry);
  return featherAlpha(Math.hypot(u, v), featherPct);
}
/** Brush dab alpha at a pixel (union across dabs is the caller's max). */
export function brushAlphaAt(
  px: number, py: number, cx: number, cy: number, r: number, featherPct: number,
): number {
  return featherAlpha(Math.hypot(px - cx, py - cy) / Math.max(1, r), featherPct);
}
/**
 * Linear gradient alpha: 1 on the side opposite `angleDeg`, 0 along
 * it, transitioning over a band of half-width `halfWidthPx` centred on
 * (cx, cy). Feather softens the transition profile (0 = linear ramp
 * across the band, 100 = smoothstep across the whole band).
 */
export function linearAlphaAt(
  px: number, py: number, cx: number, cy: number,
  angleDeg: number, halfWidthPx: number, featherPct: number,
): number {
  const rad = (angleDeg * Math.PI) / 180;
  const signed = (px - cx) * Math.cos(rad) + (py - cy) * Math.sin(rad);
  const t = clamp01(0.5 - signed / (2 * Math.max(1, halfWidthPx)));
  const f = clamp(featherPct, 0, 100) / 100;
  const smooth = t * t * (3 - 2 * t);
  return t * (1 - f) + smooth * f;
}

/* ---------- geometry: straighten cover + perspective homography ---------- */
/** Scale needed so a straightened (rotated) image still covers w x h. */
export function straightenCoverScale(w: number, h: number, deg: number): number {
  const rad = Math.abs((deg * Math.PI) / 180);
  return Math.cos(rad) + Math.sin(rad) * Math.max(w / Math.max(1, h), h / Math.max(1, w));
}
export type Mat3 = [number, number, number, number, number, number, number, number, number];
export function invertMat3(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const s = 1 / det;
  return [
    A * s, -(b * i - c * h) * s, (b * f - c * e) * s,
    B * s, (a * i - c * g) * s, -(a * f - c * d) * s,
    C * s, -(a * h - b * g) * s, (a * e - b * d) * s,
  ];
}
export function applyMat3(m: Mat3, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}
/** Homography mapping the unit square to four corners (TL,TR,BR,BL). */
export function homographyFromCorners(
  corners: [number, number][], // 4 corners in unit-square order
): Mat3 | null {
  // Solve with the standard 8x8 linear system (Gaussian elimination).
  const src: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const A: number[][] = [], rhs: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = corners[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); rhs.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); rhs.push(v);
  }
  for (let col = 0; col < 8; col++) {
    let piv = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    if (Math.abs(A[piv][col]) < 1e-12) return null;
    [A[col], A[piv]] = [A[piv], A[col]];
    [rhs[col], rhs[piv]] = [rhs[piv], rhs[col]];
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = A[r][col] / A[col][col];
      for (let c = col; c < 8; c++) A[r][c] -= f * A[col][c];
      rhs[r] -= f * rhs[col];
    }
  }
  const s = A.map((row, i) => rhs[i] / row[i]);
  return [s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7], 1];
}
/**
 * Inverse perspective map for Transform sliders: given an output
 * pixel, where to sample the source. Vertical keystone narrows /
 * widens the top edge relative to the bottom, horizontal does the
 * same for the left edge, scale zooms about the centre. Returns null
 * outside the warped quad (caller leaves transparency there).
 */
export function perspectiveInverse(
  vertical: number, horizontal: number, scalePct: number,
): ((u: number, v: number) => [number, number] | null) | null {
  const kv = clamp(vertical, -100, 100) / 100 * 0.35;
  const kh = clamp(horizontal, -100, 100) / 100 * 0.35;
  const zoom = clamp(scalePct, 50, 150) / 100;
  // Forward corners of the source unit square in output space.
  const corners: [number, number][] = [
    [0.5 + (-0.5 + kv / 2) / zoom, 0.5 + (-0.5 + kh / 2) / zoom],
    [0.5 + (0.5 - kv / 2) / zoom, 0.5 + (-0.5 - kh / 2) / zoom],
    [0.5 + (0.5 + kv / 2) / zoom, 0.5 + (0.5 + kh / 2) / zoom],
    [0.5 + (-0.5 - kv / 2) / zoom, 0.5 + (0.5 - kh / 2) / zoom],
  ];
  const fwd = homographyFromCorners(corners);
  const inv = fwd && invertMat3(fwd);
  if (!inv) return null;
  return (u, v) => {
    const [x, y] = applyMat3(inv, u, v);
    return x < -0.001 || y < -0.001 || x > 1.001 || y > 1.001 ? null : [x, y];
  };
}

/* ---------- size caps / grain scale ---------- */
/** Fit w x h inside a long-edge cap and a total-pixel cap. */
export function capDimensions(
  w: number, h: number, maxLongEdge: number, maxPixels: number,
): { width: number; height: number; scale: number; capped: boolean } {
  let scale = 1;
  if (maxLongEdge > 0) scale = Math.min(scale, maxLongEdge / Math.max(w, h));
  if (maxPixels > 0 && w * h * scale * scale > maxPixels)
    scale = Math.min(scale, Math.sqrt(maxPixels / (w * h)));
  scale = Math.min(1, scale);
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale, capped: scale < 0.999,
  };
}
/**
 * Grain cell size in pixels, scaled with output size so grain looks
 * the same relative size in preview and export (previously it was a
 * fixed pixel size, so export grain looked finer than preview).
 * grainSize 25 (default) = 1px cells at a 1600px long edge.
 */
export function grainCellSize(grainSize: number, longEdge: number): number {
  const cell = (clamp(grainSize, 0, 100) / 25) * (Math.max(1, longEdge) / 1600);
  return clamp(Math.round(cell), 1, 12);
}
/** Deterministic per-cell grain value in -0.5..0.5. */
export function grainValue(cellX: number, cellY: number, roughness: number): number {
  let s = (cellX * 374761393 + cellY * 668265263) >>> 0;
  s = ((s ^ (s >> 13)) * 1274126177) >>> 0;
  const u = ((s ^ (s >> 16)) >>> 0) / 4294967295;
  // Roughness blends uniform noise toward a clumpier distribution.
  const clumped = Math.sign(u - 0.5) * Math.pow(Math.abs(u - 0.5) * 2, 0.55) / 2;
  const f = clamp(roughness, 0, 100) / 100;
  return (u - 0.5) * (1 - f) + clumped * f;
}

/* ---------- hashing (cache keys) ---------- */
/** FNV-1a 64-bit over a string, hex. Fallback when SubtleCrypto is
 *  unavailable; segment/raw caches prefer SHA-256 (see those files). */
export function fnv1a64(str: string): string {
  let hi = 0xcbf29ce4, lo = 0x84222325;
  for (let i = 0; i < str.length; i++) {
    lo = (lo ^ (str.charCodeAt(i) & 0xff)) >>> 0;
    // multiply by 0x100000001b3 using 32-bit halves
    const loProd = lo * 0x1b3;
    hi = (hi * 0x1b3 + Math.floor(loProd / 4294967296) + lo * 0x100) >>> 0;
    lo = loProd >>> 0;
    const c = str.charCodeAt(i) >> 8;
    if (c) {
      lo = (lo ^ c) >>> 0;
      const p2 = lo * 0x1b3;
      hi = (hi * 0x1b3 + Math.floor(p2 / 4294967296) + lo * 0x100) >>> 0;
      lo = p2 >>> 0;
    }
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}

/* ---------- sRGB ICC profile + embedding ---------- */
const u32be = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const s15Fixed16 = (v: number) => u32be(Math.round(v * 65536) >>> 0);
function xyzTag(x: number, y: number, z: number): number[] {
  return [..."XYZ ".split("").map((c) => c.charCodeAt(0)), 0, 0, 0, 0,
    ...s15Fixed16(x), ...s15Fixed16(y), ...s15Fixed16(z)];
}
function textTag(text: string): number[] {
  // 'desc' type: signature, reserved, ASCII count incl NUL, ASCII, then
  // Unicode code/language/count and ScriptCode code/count/pad (zeroed).
  const ascii = [...text.split("").map((c) => c.charCodeAt(0)), 0];
  return [..."desc".split("").map((c) => c.charCodeAt(0)), 0, 0, 0, 0,
    ...u32be(ascii.length), ...ascii,
    ...u32be(0), ...u32be(0), 0, 0, 67, ...new Array(67).fill(0)];
}
function srgbTrcTag(): number[] {
  // Parametric curve type 3: Y = (aX + b)^g for X >= d, else cX.
  const params = [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045];
  return [..."para".split("").map((c) => c.charCodeAt(0)), 0, 0, 0, 0,
    0, 3, 0, 0, ...params.flatMap(s15Fixed16)];
}
/**
 * Minimal, valid sRGB ICC v2 profile (D50 PCS, sRGB primaries adapted
 * to D50, parametric sRGB TRC shared by all channels). Built in code
 * so exports can be honestly tagged sRGB instead of untagged.
 */
export function buildSrgbIccProfile(): Uint8Array {
  const tags: [string, number[]][] = [
    ["desc", textTag("sRGB IEC61966-2.1")],
    ["cprt", textTag("Public domain sRGB profile")],
    ["wtpt", xyzTag(0.9642, 1.0, 0.8249)],
    ["bkpt", xyzTag(0, 0, 0)],
    ["rXYZ", xyzTag(0.4360657, 0.2224885, 0.0139160)],
    ["gXYZ", xyzTag(0.3851471, 0.7168732, 0.0970764)],
    ["bXYZ", xyzTag(0.1430664, 0.0606079, 0.7140961)],
    ["rTRC", srgbTrcTag()],
    ["gTRC", srgbTrcTag()],
    ["bTRC", srgbTrcTag()],
  ];
  const headerSize = 128, tableSize = 4 + tags.length * 12;
  let offset = headerSize + tableSize;
  const entries: number[] = [...u32be(tags.length)];
  const body: number[] = [];
  const seen = new Map<string, { offset: number; size: number }>();
  for (const [sig, data] of tags) {
    const key = data.join(",");
    let rec = seen.get(key);
    if (!rec) {
      const padded = [...data];
      while (padded.length % 4) padded.push(0);
      rec = { offset, size: data.length };
      seen.set(key, rec);
      body.push(...padded);
      offset += padded.length;
    }
    entries.push(...sig.split("").map((c) => c.charCodeAt(0)),
      ...u32be(rec.offset), ...u32be(rec.size));
  }
  const total = offset;
  const header = new Array(headerSize).fill(0);
  const put = (at: number, bytes: number[]) => bytes.forEach((b, i) => { header[at + i] = b; });
  const putStr = (at: number, s: string) => put(at, s.split("").map((c) => c.charCodeAt(0)));
  put(0, u32be(total));
  putStr(4, "lcms");           // preferred CMM
  put(8, [0x02, 0x10, 0, 0]);  // ICC v2.1
  putStr(12, "mntr"); putStr(16, "RGB "); putStr(20, "XYZ ");
  put(36, u32be(0x61637370));  // 'acsp'
  putStr(40, "APPL");
  put(64, [0, 0, 0, 0]);       // rendering intent: perceptual
  put(68, s15Fixed16(0.9642)); put(72, s15Fixed16(1)); put(76, s15Fixed16(0.8249));
  putStr(80, "lcms");
  return new Uint8Array([...header, ...entries, ...body]);
}
/** Insert ICC profile as JPEG APP2 segments after SOI. */
export function insertJpegIcc(jpeg: Uint8Array, profile: Uint8Array): Uint8Array {
  if (jpeg.length < 2 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  // Strip any existing APP2 ICC_PROFILE segments first so re-exporting
  // never stacks duplicate/conflicting profiles.
  const kept: Uint8Array[] = [jpeg.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= jpeg.length && jpeg[offset] === 0xff) {
    const marker = jpeg[offset + 1];
    if (marker === 0xda) break; // SOS: scan data verbatim from here
    if (marker >= 0xd0 && marker <= 0xd9) { kept.push(jpeg.subarray(offset, offset + 2)); offset += 2; continue; }
    const segLen = (jpeg[offset + 2] << 8) | jpeg[offset + 3];
    if (segLen < 2 || offset + 2 + segLen > jpeg.length) break;
    const isIcc = marker === 0xe2 && segLen >= 14 &&
      String.fromCharCode(...jpeg.subarray(offset + 4, offset + 15)) === "ICC_PROFILE";
    if (!isIcc) kept.push(jpeg.subarray(offset, offset + 2 + segLen));
    offset += 2 + segLen;
  }
  kept.push(jpeg.subarray(offset));
  const marker = [..."ICC_PROFILE".split("").map((c) => c.charCodeAt(0)), 0];
  const maxChunk = 65533 - marker.length - 2;
  const chunks = Math.ceil(profile.length / maxChunk);
  const parts: Uint8Array[] = [kept[0]];
  for (let i = 0; i < chunks; i++) {
    const slice = profile.subarray(i * maxChunk, (i + 1) * maxChunk);
    const segLen = marker.length + 2 + slice.length + 2;
    parts.push(new Uint8Array([0xff, 0xe2, (segLen >> 8) & 255, segLen & 255,
      ...marker, i + 1, chunks]), slice);
  }
  parts.push(...kept.slice(1));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
/** Insert a PNG iCCP chunk (profile already zlib-deflated by caller)
 *  immediately after IHDR. */
export function insertPngIcc(png: Uint8Array, compressedProfile: Uint8Array): Uint8Array {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (png.length < 33 || sig.some((b, i) => png[i] !== b)) return png;
  // Rebuild without existing colour chunks (iCCP/sRGB/gAMA/cHRM) so the
  // embedded profile is the single colour description, then insert the
  // new iCCP immediately after IHDR.
  const drop = new Set(["iCCP", "sRGB", "gAMA", "cHRM"]);
  const chunks: Uint8Array[] = [];
  let offset = 8;
  while (offset + 12 <= png.length) {
    const len = ((png[offset] << 24) | (png[offset + 1] << 16) |
      (png[offset + 2] << 8) | png[offset + 3]) >>> 0;
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
    if (offset + 12 + len > png.length) break;
    if (!drop.has(type)) chunks.push(png.subarray(offset, offset + 12 + len));
    offset += 12 + len;
    if (type === "IEND") break;
  }
  if (!chunks.length) return png;
  const name = [..."sRGB".split("").map((c) => c.charCodeAt(0)), 0, 0];
  const data = new Uint8Array([...name, ...compressedProfile]);
  const type = new Uint8Array([0x69, 0x43, 0x43, 0x50]); // iCCP
  const crcInput = new Uint8Array(type.length + data.length);
  crcInput.set(type); crcInput.set(data, type.length);
  const iccp = new Uint8Array(12 + data.length);
  iccp.set(u32be(data.length), 0); iccp.set(type, 4);
  iccp.set(data, 8); iccp.set(u32be(crc32(crcInput)), 8 + data.length);
  const parts = [png.subarray(0, 8), chunks[0], iccp, ...chunks.slice(1)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/* ---------- auto-grade pixel analysis (crop-aware, less biased) ---------- */
export type PixelStats = {
  median: number; mean: number; p2: number; p10: number; p90: number; p98: number;
  shadowClip: number; highlightClip: number; saturation: number;
  temp: number; tint: number;
  /** Fraction of sampled pixels that looked near-neutral (WB evidence). */
  neutralFraction: number;
  /** 0..1 confidence in the WB estimate (neutral count + spread). */
  wbConfidence: number;
  sampled: number;
};
export type AnalyzeOptions = {
  width?: number; height?: number;
  /** Analyse only this crop window (fractions of the frame), so auto
   *  grade matches what the cropped photo actually shows. */
  crop?: CropFractions;
  maxSamples?: number;
};
/**
 * Analyse RGBA pixels (0..255). Transparent pixels are ignored (they
 * are not black). Sampling is strided to a cap so a full-res buffer is
 * safe. White balance comes only from near-neutral pixels spread
 * across luminance bands, and the estimate is shrunk toward zero when
 * neutral evidence is thin, instead of confidently "correcting" a
 * green forest or a sunset to grey. Saturation is a trimmed mean over
 * mid-luminance pixels, where saturation is measurable.
 */
export function analyzePixelsCore(
  data: Uint8ClampedArray | number[], opts: AnalyzeOptions = {},
): PixelStats {
  const empty: PixelStats = { median: 0.45, mean: 0.45, p2: 0.05, p10: 0.15,
    p90: 0.8, p98: 0.95, shadowClip: 0, highlightClip: 0, saturation: 0.3,
    temp: 0, tint: 0, neutralFraction: 0, wbConfidence: 0, sampled: 0 };
  const totalPx = Math.floor(data.length / 4);
  if (!totalPx) return empty;
  const w = opts.width && opts.width > 0 ? Math.floor(opts.width) : totalPx;
  const h = opts.height && opts.height > 0 ? Math.floor(opts.height)
    : Math.max(1, Math.floor(totalPx / w));
  const crop = opts.crop || FULL_CROP;
  const x0 = Math.floor(clamp01(crop.x) * w), x1 = Math.max(x0 + 1, Math.ceil(clamp01(crop.x + crop.w) * w));
  const y0 = Math.floor(clamp01(crop.y) * h), y1 = Math.max(y0 + 1, Math.ceil(clamp01(crop.y + crop.h) * h));
  const regionPx = (x1 - x0) * (y1 - y0);
  const maxSamples = opts.maxSamples || 120000;
  const stride = Math.max(1, Math.floor(Math.sqrt(regionPx / maxSamples)));
  const lum: number[] = [];
  const sats: number[] = [];
  let sum = 0, shadowClip = 0, highlightClip = 0, n = 0;
  // Neutral evidence per luminance band (dark / mid / bright): a WB
  // estimate supported in only one band is less trustworthy.
  const bands = [0, 1, 2].map(() => ({ r: 0, g: 0, b: 0, n: 0 }));
  for (let y = y0; y < y1; y += stride) {
    for (let x = x0; x < x1; x += stride) {
      const i = (y * w + x) * 4;
      if (i + 2 >= data.length) continue;
      if (data.length >= i + 4 && data[i + 3] < 250) continue; // transparent != black
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      lum.push(l); sum += l; n++;
      if (l <= 0.01) shadowClip++;
      if (l >= 0.99) highlightClip++;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (l > 0.08 && l < 0.92) sats.push(mx ? (mx - mn) / mx : 0);
      // Near-neutral: channel spread small relative to brightness.
      if (mx - mn < 26 + l * 30 && l > 0.12 && l < 0.92) {
        const band = bands[l < 0.35 ? 0 : l < 0.65 ? 1 : 2];
        band.r += r; band.g += g; band.b += b; band.n++;
      }
    }
  }
  if (!n) return empty;
  lum.sort((a, b) => a - b);
  sats.sort((a, b) => a - b);
  const pct = (p: number) => lum[Math.min(n - 1, Math.max(0, Math.floor(p * n)))];
  const trimmedSat = sats.length
    ? sats.slice(Math.floor(sats.length * 0.1), Math.ceil(sats.length * 0.9))
        .reduce((a, v) => a + v, 0) / Math.max(1, Math.ceil(sats.length * 0.9) - Math.floor(sats.length * 0.1))
    : 0;
  const neutralN = bands.reduce((a, b) => a + b.n, 0);
  const bandsWithEvidence = bands.filter((b) => b.n > n * 0.004).length;
  const neutralFraction = neutralN / n;
  const wbConfidence = clamp01(
    Math.min(1, neutralFraction / 0.12) * (0.45 + 0.55 * (bandsWithEvidence / 3)));
  let temp = 0, tint = 0;
  if (neutralN > n * 0.02 && wbConfidence > 0.15) {
    // Weight bands equally so a bright sky cannot outvote everything.
    let mr = 0, mg = 0, mb = 0, used = 0;
    for (const band of bands) {
      if (!band.n) continue;
      mr += band.r / band.n; mg += band.g / band.n; mb += band.b / band.n; used++;
    }
    mr /= used; mg /= used; mb /= used;
    const mean = (mr + mg + mb) / 3 || 1;
    // Render: temp raises red / lowers blue; tint raises green.
    // Shrink by confidence and cap tighter than before: auto WB is a
    // suggestion, and strongly coloured scenes are usually intentional.
    temp = clamp(((mb - mr) / mean) * 130, -38, 38) * wbConfidence;
    tint = clamp((((mr + mb) / 2 - mg) / mean) * 150, -32, 32) * wbConfidence;
    if (Math.abs(temp) < 3) temp = 0;
    if (Math.abs(tint) < 3) tint = 0;
  }
  return {
    median: pct(0.5), mean: sum / n, p2: pct(0.02), p10: pct(0.1),
    p90: pct(0.9), p98: pct(0.98),
    shadowClip: shadowClip / n, highlightClip: highlightClip / n,
    saturation: trimmedSat, temp, tint,
    neutralFraction, wbConfidence, sampled: n,
  };
}
