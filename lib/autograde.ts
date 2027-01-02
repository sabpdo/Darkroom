import { Edits, normalizeEdits } from "./types";
import { AnalyzeOptions, PixelStats, analyzePixelsCore, clamp } from "./image-core";

/* Auto grade: analyse the as-shot pixels (never the current edits, so
   pressing it twice gives the same answer) and set ordinary sliders.
   Everything stays non-destructive and fine-tunable afterwards.
 *
 * Crop-aware: pass { width, height, crop } (crop = cropFractionsFor
 * from lib/render.ts) so the analysis matches the cropped photo the
 * user is looking at, not the full frame. The current UI call passes
 * no crop yet; analyzePixels(data) without options analyses the whole
 * buffer exactly as before.
 *
 * Less biased than the first version:
 * - white balance is confidence-shrunk (thin neutral evidence moves
 *   temp/tint less) and a temp/tint the user already set is kept;
 * - exposure targets a scene-key-aware median, so low-key and
 *   high-key photos are not dragged to the same middle grey;
 * - highlight clipping is corrected once (Highlights slider), not
 *   double-counted into exposure as well;
 * - an existing colour grade / monochrome is preserved, and the
 *   split-tone it adds when none exists is gentler. */

export type AutoGradeStats = PixelStats;
export type { AnalyzeOptions };

export function analyzePixels(
  data: Uint8ClampedArray | number[], opts: AnalyzeOptions = {},
): AutoGradeStats {
  return analyzePixelsCore(data, opts);
}

const round = (v: number) => Math.round(v);

export function autoGradeEdits(current: Edits, s: AutoGradeStats): Edits {
  const e = normalizeEdits(JSON.parse(JSON.stringify(current)));
  const spread = s.p90 - s.p10;
  /* Scene key: a photo whose p90 is already dark is probably low-key
     on purpose; one whose p10 is bright is high-key. Aim the median
     part-way toward middle grey instead of all the way. */
  const keyTarget = clamp(0.45 + (s.p90 - 0.78) * 0.22 + (s.p10 - 0.14) * 0.18, 0.3, 0.58);
  const ev = clamp(Math.log2(keyTarget / Math.max(0.03, s.median)), -1.0, 1.0);
  // Exposure slider +100 doubles encoded brightness in the renderer.
  let exposure = ev * 66 + s.shadowClip * 26;
  // Only pull exposure for clipping when Highlights alone cannot
  // recover it (very heavy clipping), to avoid double correction.
  if (s.highlightClip > 0.06) exposure -= (s.highlightClip - 0.06) * 120;
  exposure = clamp(exposure, -60, 66);
  const contrast = clamp((0.6 - spread) * 48, -16, 26);
  const highlights = clamp(-(s.highlightClip * 380) - Math.max(0, s.p98 - 0.96) * 420, -64, 0);
  const shadows = clamp(Math.max(0, 0.15 - s.p10) * 230 + s.shadowClip * 150, 0, 48);
  const whites = clamp((0.94 - s.p98) * 80, -22, 26);
  const blacks = clamp((0.045 - s.p2) * 230, -30, 16);
  const hazy = s.p2 > 0.09 && spread < 0.55;
  const vibrance = clamp((0.32 - s.saturation) * 72, -10, 28);
  const saturation = e.saturation <= -100 ? -100
    : clamp((0.29 - s.saturation) * 38, -7, 13);
  // Keep a white balance / grade the user already chose.
  const keepWb = e.basic.temp !== 0 || e.basic.tint !== 0;
  const keepGrade = e.grading.shadows.saturation > 0
    || e.grading.midtones.saturation > 0 || e.grading.highlights.saturation > 0;
  return normalizeEdits({
    ...e,
    exposure: round(exposure),
    contrast: round(contrast),
    saturation: round(saturation),
    basic: {
      ...e.basic,
      temp: keepWb ? e.basic.temp : round(s.temp),
      tint: keepWb ? e.basic.tint : round(s.tint),
      highlights: round(highlights), shadows: round(shadows),
      whites: round(whites), blacks: round(blacks),
      vibrance: round(vibrance),
      clarity: round(clamp((0.58 - spread) * 24, 0, 15)),
      dehaze: hazy ? round(clamp((s.p2 - 0.07) * 150, 4, 24)) : 0,
    },
    // Gentle split-tone so it reads as a grade, not just a correction:
    // cool shadows, warm highlights, kept subtle — and only when the
    // user has not already graded the photo.
    grading: keepGrade ? e.grading : {
      ...e.grading,
      shadows: { hue: 215, saturation: 5 },
      midtones: { hue: 40, saturation: 2 },
      highlights: { hue: 42, saturation: 4 },
    },
  });
}
