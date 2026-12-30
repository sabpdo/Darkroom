import { Edits, normalizeEdits } from "./types";

/* Auto grade: analyse the as-shot pixels (never the current edits, so
   pressing it twice gives the same answer) and set ordinary sliders.
   Everything stays non-destructive and fine-tunable afterwards. */

export type AutoGradeStats = {
  median: number; mean: number; p2: number; p10: number; p90: number; p98: number;
  shadowClip: number; highlightClip: number; saturation: number;
  temp: number; tint: number;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v);

export function analyzePixels(data: Uint8ClampedArray | number[]): AutoGradeStats {
  const lum: number[] = [];
  let sum = 0, satSum = 0, shadowClip = 0, highlightClip = 0, n = 0;
  // White balance from near-neutral pixels only, so a green forest or a
  // blue sea does not get "corrected" into grey.
  let nr = 0, ng = 0, nb = 0, nn = 0;
  for (let i = 0; i + 2 < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    lum.push(l); sum += l; n++;
    if (l <= 0.01) shadowClip++;
    if (l >= 0.99) highlightClip++;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    satSum += mx ? (mx - mn) / mx : 0;
    if (mx - mn < 42 && l > 0.12 && l < 0.92) { nr += r; ng += g; nb += b; nn++; }
  }
  if (!n) return { median: 0.45, mean: 0.45, p2: 0.05, p10: 0.15, p90: 0.8, p98: 0.95,
    shadowClip: 0, highlightClip: 0, saturation: 0.3, temp: 0, tint: 0 };
  lum.sort((a, b) => a - b);
  const pct = (p: number) => lum[Math.min(n - 1, Math.max(0, Math.floor(p * n)))];
  let temp = 0, tint = 0;
  if (nn > n * 0.02) {
    const mr = nr / nn, mg = ng / nn, mb = nb / nn, mean = (mr + mg + mb) / 3 || 1;
    // Render: temp raises red / lowers blue; tint raises green.
    temp = clamp(((mb - mr) / mean) * 150, -45, 45);
    tint = clamp((((mr + mb) / 2 - mg) / mean) * 180, -40, 40);
    if (Math.abs(temp) < 3) temp = 0;
    if (Math.abs(tint) < 3) tint = 0;
  }
  return {
    median: pct(0.5), mean: sum / n, p2: pct(0.02), p10: pct(0.1),
    p90: pct(0.9), p98: pct(0.98),
    shadowClip: shadowClip / n, highlightClip: highlightClip / n,
    saturation: satSum / n, temp, tint,
  };
}

export function autoGradeEdits(current: Edits, s: AutoGradeStats): Edits {
  const e = normalizeEdits(JSON.parse(JSON.stringify(current)));
  // Exposure: move the median toward a middle tone, but back off when
  // highlights are already clipping. Slider +100 doubles brightness.
  const ev = clamp(Math.log2(0.45 / Math.max(0.03, s.median)), -1.1, 1.1);
  let exposure = ev * 72 - s.highlightClip * 160 + s.shadowClip * 40;
  exposure = clamp(exposure, -65, 70);
  const spread = s.p90 - s.p10;
  const contrast = clamp((0.62 - spread) * 55, -18, 30);
  const highlights = clamp(-(s.highlightClip * 420) - Math.max(0, s.p98 - 0.96) * 500, -70, 0);
  const shadows = clamp(Math.max(0, 0.16 - s.p10) * 260 + s.shadowClip * 180, 0, 55);
  const whites = clamp((0.94 - s.p98) * 90, -25, 30);
  const blacks = clamp((0.045 - s.p2) * 260, -35, 18);
  const hazy = s.p2 > 0.09 && spread < 0.55;
  const vibrance = clamp((0.34 - s.saturation) * 85, -12, 34);
  const saturation = e.saturation <= -100 ? -100
    : clamp((0.3 - s.saturation) * 45, -8, 16);
  return normalizeEdits({
    ...e,
    exposure: round(exposure),
    contrast: round(contrast),
    saturation: round(saturation),
    basic: {
      ...e.basic,
      temp: round(s.temp), tint: round(s.tint),
      highlights: round(highlights), shadows: round(shadows),
      whites: round(whites), blacks: round(blacks),
      vibrance: round(vibrance),
      clarity: round(clamp((0.6 - spread) * 28, 0, 18)),
      dehaze: hazy ? round(clamp((s.p2 - 0.07) * 180, 4, 28)) : 0,
    },
    // Gentle split-tone so it reads as a grade, not just a correction:
    // cool shadows, warm highlights, kept subtle.
    grading: {
      ...e.grading,
      shadows: { hue: 215, saturation: 8 },
      midtones: { hue: 40, saturation: 3 },
      highlights: { hue: 42, saturation: 7 },
    },
  });
}
