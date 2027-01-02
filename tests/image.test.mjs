// Pure-helper tests for the image pipeline. Run: node tests/image.test.mjs
// Imports lib/image-core.ts and lib/types.ts directly (Node type
// stripping; both files are import-free by design). No test runner or
// package.json change needed.
import assert from "node:assert/strict";
import zlib from "node:zlib";
import {
  analyzePixelsCore, bilinearChannel, brushAlphaAt, buildSrgbIccProfile,
  capDimensions, cropToFullFrame, displayToFullFrame, evaluateCurve,
  featherAlpha, fnv1a64, fullFrameToCrop, fullFrameToDisplay, grainCellSize,
  grainValue, importColorNote, insertJpegIcc, insertPngIcc, lensSamplePoint,
  linearAlphaAt, linearToSrgb, orientedDimensions, orientationTransform,
  perspectiveInverse, radialAlphaAt, rawFlipToExifOrientation,
  sanitizeCurvePoints, shapeFromCrop, shapeToCrop, srgbToLinear,
  straightenCoverScale,
} from "../lib/image-core.ts";
import {
  defaultEdits, normalizeEdits, normalizeEditsWithReport,
  normalizeLibraryWithReport,
} from "../lib/types.ts";

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log("ok -", name); };
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !~= ${b}`);

/* curves: endpoints, dedupe, local monotonicity, extrapolation */
test("curve endpoints extrapolated and exact", () => {
  const pts = sanitizeCurvePoints([{ x: 10, y: 20 }, { x: 200, y: 180 }]);
  assert.equal(pts[0].x, 0); assert.equal(pts.at(-1).x, 255);
  near(evaluateCurve(pts, 10), 20, 1e-9);
  near(evaluateCurve(pts, 200), 180, 1e-9);
  // Above-white float values are shaped, not clipped to 255.
  assert.ok(evaluateCurve([{ x: 0, y: 0 }, { x: 255, y: 255 }], 300) > 255);
});
test("curve duplicate x merged, no overshoot between points", () => {
  const warnings = [];
  const pts = sanitizeCurvePoints(
    [{ x: 0, y: 0 }, { x: 128, y: 200 }, { x: 128, y: 220 }, { x: 255, y: 255 }], warnings);
  assert.equal(pts.length, 3);
  assert.ok(warnings.length > 0);
  let prev = -Infinity;
  for (let x = 0; x <= 255; x += 3) {
    const y = evaluateCurve(pts, x);
    assert.ok(y >= prev - 1e-9, `curve reversed at ${x}`);
    assert.ok(y <= 255 + 1e-9, `curve overshot at ${x}: ${y}`);
    prev = y;
  }
});

/* anchoring geometry */
test("full-frame <-> crop round trip", () => {
  const crop = { x: 0.25, y: 0.1, w: 0.5, h: 0.8 };
  const p = { x: 40, y: 60 };
  const back = cropToFullFrame(fullFrameToCrop(p, crop), crop);
  near(back.x, p.x); near(back.y, p.y);
  const shape = { points: [{ x: 40, y: 60, r: 5 }], cx: 40, cy: 60, rx: 10, ry: 20, angle: 30 };
  const round = shapeFromCrop(shapeToCrop(shape, crop), crop);
  near(round.cx, 40); near(round.cy, 60); near(round.rx, 10); near(round.ry, 20);
  near(round.points[0].r, 5);
});
test("display <-> full-frame with crop+flip+rotate", () => {
  const g = { crop: { x: 0.1, y: 0, w: 0.8, h: 1 }, flipH: true, rotate: 90 };
  const p = { x: 30, y: 70 };
  const back = displayToFullFrame(fullFrameToDisplay(p, g), g);
  near(back.x, p.x, 1e-9); near(back.y, p.y, 1e-9);
});

/* orientation */
test("orientation transforms and RAW flip mapping", () => {
  assert.equal(orientationTransform(6).rotateDeg, 90);
  assert.deepEqual(orientedDimensions(4000, 3000, 6), { width: 3000, height: 4000 });
  assert.deepEqual(orientedDimensions(4000, 3000, 1), { width: 4000, height: 3000 });
  assert.equal(rawFlipToExifOrientation(6), 6);
  assert.equal(rawFlipToExifOrientation(5), 8);
  assert.match(importColorNote({ orientation: 6, iccProfile: "Display P3" }), /Display P3/);
  assert.match(importColorNote({}), /sRGB/);
});

/* lens sign + bilinear transparency */
test("positive distortion corrects barrel (samples inward)", () => {
  const corner = lensSamplePoint(1000, 750, 1000, 750, 100, 0);
  assert.ok(corner.g[0] < 1000 && corner.g[1] < 750, "barrel correction samples toward centre");
  const pin = lensSamplePoint(1000, 750, 1000, 750, -100, 0);
  assert.ok(pin.g[0] > 1000, "pincushion correction samples outward");
  const centre = lensSamplePoint(500, 375, 1000, 750, 100, 50);
  near(centre.g[0], 500); near(centre.g[1], 375);
  const ca = lensSamplePoint(900, 375, 1000, 750, 0, 100);
  assert.ok(ca.r[0] > ca.g[0] && ca.b[0] < ca.g[0], "CA splits red outward, blue inward");
});
test("bilinear is smooth and transparent outside", () => {
  const data = new Float32Array([0, 1, 2, 3]); // 2x2, 1 channel
  near(bilinearChannel(data, 2, 2, 1, 0, 0.5, 0.5).value, 1.5);
  assert.equal(bilinearChannel(data, 2, 2, 1, 0, -2, 0).inside, false);
  assert.equal(bilinearChannel(data, 2, 2, 1, 0, -2, 0, true).inside, true);
});

/* mask shape alpha */
test("brush/radial/linear alpha, feather, radial angle", () => {
  assert.equal(featherAlpha(0.5, 0), 1);
  assert.equal(featherAlpha(1.5, 0), 0);
  assert.ok(featherAlpha(0.9, 50) > 0 && featherAlpha(0.9, 50) < 1);
  near(brushAlphaAt(10, 10, 10, 10, 20, 50), 1);
  // Rotated ellipse: long axis vertical after 90deg rotation.
  const alongLong = radialAlphaAt(50, 90, 50, 50, 60, 10, 90, 0);
  const alongShort = radialAlphaAt(90, 50, 50, 50, 60, 10, 90, 0);
  assert.equal(alongLong, 1);
  assert.equal(alongShort, 0);
  // Linear: alpha 1 opposite the angle direction, 0 along it.
  near(linearAlphaAt(0, 50, 50, 50, 0, 40, 50), 1, 0.01);
  near(linearAlphaAt(100, 50, 50, 50, 0, 40, 50), 0, 0.01);
  near(linearAlphaAt(50, 50, 50, 50, 0, 40, 50), 0.5, 1e-9);
});

/* geometry */
test("straighten cover scale and perspective inverse", () => {
  near(straightenCoverScale(100, 100, 0), 1);
  assert.ok(straightenCoverScale(1600, 900, 5) > 1);
  const identity = perspectiveInverse(0, 0, 100);
  const [u, v] = identity(0.25, 0.75);
  near(u, 0.25, 1e-9); near(v, 0.75, 1e-9);
  const keystone = perspectiveInverse(60, 0, 100);
  assert.ok(keystone(0.5, 0.5), "centre maps inside");
  assert.equal(keystone(0.01, 0.01), null, "outside warped quad is transparent");
});

/* caps + grain scale */
test("area caps and grain scaling", () => {
  const capped = capDimensions(8000, 6000, 4000, 14_000_000);
  assert.ok(capped.width * capped.height <= 14_000_000 + 8000);
  assert.ok(capped.capped);
  assert.equal(capDimensions(1000, 750, 4000, 14_000_000).capped, false);
  assert.ok(grainCellSize(25, 3200) > grainCellSize(25, 800));
  assert.equal(grainCellSize(25, 1600), 1);
  const g1 = grainValue(3, 4, 50);
  assert.equal(g1, grainValue(3, 4, 50), "grain is deterministic");
  assert.ok(Math.abs(g1) <= 0.5);
});

/* transfer + hash */
test("sRGB transfer round trip, FNV vectors", () => {
  for (const v of [0, 0.18, 0.5, 1]) near(linearToSrgb(srgbToLinear(v)), v, 1e-9);
  assert.equal(fnv1a64(""), "cbf29ce484222325");
  assert.equal(fnv1a64("a"), "af63dc4c8601ec8c");
  assert.equal(fnv1a64("foobar"), "85944171f73967e8");
});

/* ICC embedding */
test("sRGB ICC profile structure + JPEG/PNG embedding", () => {
  const icc = buildSrgbIccProfile();
  const size = (icc[0] << 24) | (icc[1] << 16) | (icc[2] << 8) | icc[3];
  assert.equal(size, icc.length);
  assert.equal(Buffer.from(icc.subarray(36, 40)).toString(), "acsp");
  assert.equal(Buffer.from(icc.subarray(12, 16)).toString(), "mntr");
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const tagged = insertJpegIcc(jpeg, icc);
  assert.equal(tagged[2], 0xff); assert.equal(tagged[3], 0xe2); // APP2
  assert.equal(Buffer.from(tagged.subarray(6, 17)).toString(), "ICC_PROFILE");
  assert.equal(tagged.at(-2), 0xff); assert.equal(tagged.at(-1), 0xd9);
  // Minimal PNG: signature + IHDR + IEND.
  const ihdr = new Uint8Array(25);
  ihdr.set([0, 0, 0, 13], 0); ihdr.set([73, 72, 68, 82], 4);
  const png = new Uint8Array([...[137, 80, 78, 71, 13, 10, 26, 10], ...ihdr,
    0, 0, 0, 0, 73, 69, 78, 68, 0xae, 0x42, 0x60, 0x82]);
  const taggedPng = insertPngIcc(png, zlib.deflateSync(icc));
  assert.equal(Buffer.from(taggedPng.subarray(37, 41)).toString(), "iCCP");
  assert.equal(Buffer.from(taggedPng.subarray(-8, -4)).toString(), "IEND");
});

/* auto-grade analysis: crop-aware, alpha-aware, WB confidence */
test("analyzePixelsCore crop + alpha + confidence", () => {
  const w = 100, h = 100, d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const dark = x < 50 && y < 50, v = dark ? 40 : 150;
    d[i] = v * 1.15; d[i + 1] = v; d[i + 2] = v * 0.85; d[i + 3] = 255;
  }
  const full = analyzePixelsCore(d, { width: w, height: h });
  const crop = analyzePixelsCore(d, { width: w, height: h, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } });
  assert.ok(crop.median < full.median, "cropped analysis sees the dark corner");
  assert.ok(full.temp < 0, "warm cast suggests cooling");
  assert.ok(full.wbConfidence > 0 && full.wbConfidence <= 1);
  const transparent = analyzePixelsCore(
    new Uint8ClampedArray([0, 0, 0, 0, 255, 255, 255, 255]), { width: 2, height: 1 });
  assert.equal(transparent.sampled, 1, "transparent pixel is not counted as black");
  assert.equal(transparent.shadowClip, 0);
});

/* normalize: no silent truncation, crop size preserved */
test("normalize reports truncations instead of hiding them", () => {
  const many = {
    ...defaultEdits(),
    masks: Array.from({ length: 30 }, (_, i) => ({
      id: `m${i}`, type: "brush", points: Array.from({ length: 700 }, () => ({ x: 1, y: 1, r: 1 })),
      seg: { label: "sky", model: "x", png: "data:image/png;base64," + "A".repeat(700_000) },
    })),
    cropRect: { x: 80, y: 90, w: 40, h: 30 },
    curves: { rgb: [{ x: 10, y: 20 }, { x: 200, y: 180 }], r: [], g: [], b: [] },
  };
  const { edits, warnings } = normalizeEditsWithReport(many);
  assert.equal(edits.masks.length, 24);
  assert.ok(warnings.some((s) => /Masks: kept 24 of 30/.test(s)));
  assert.ok(warnings.some((s) => /Brush points/.test(s)));
  assert.ok(warnings.some((s) => /segmentation mask payload was dropped/.test(s)));
  assert.ok(warnings.some((s) => /Crop rectangle/.test(s)));
  assert.equal(edits.cropRect.w, 40, "crop size preserved");
  assert.equal(edits.cropRect.x, 60, "crop origin shifted inside");
  assert.equal(edits.curves.rgb[0].x, 0);
  assert.equal(edits.curves.rgb.at(-1).x, 255);
  // Old silent signature still works.
  assert.equal(normalizeEdits(many).masks.length, 24);
  const lib = normalizeLibraryWithReport({
    collections: [], photos: Array.from({ length: 3 }, (_, i) => ({
      id: `p${i}`, name: "x".repeat(300), src: "", edits: defaultEdits(),
      raw: { format: "CR2", preview: false, placeholder: true, orientation: 6,
        bitDepth: 16, cacheKey: "sha256:abc", warnings: ["w"], note: "n" },
    })),
  });
  assert.ok(lib.warnings.some((s) => /name truncated/.test(s)));
  assert.equal(lib.library.photos[0].raw.placeholder, true);
  assert.equal(lib.library.photos[0].raw.orientation, 6);
  assert.equal(lib.library.photos[0].raw.cacheKey, "sha256:abc");
});

console.log(`\n${passed} tests passed`);
