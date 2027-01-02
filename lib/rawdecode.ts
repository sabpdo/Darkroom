"use client";
/* Real RAW decode in the browser via LibRaw compiled to WebAssembly
 * (libraw-wasm 1.6.0, ISC wrapper around LibRaw; the .wasm is ~1.4 MB
 * and is lazy-loaded in a Web Worker only when a RAW file is imported).
 *
 * This demosaics the actual sensor data — it is not the embedded JPEG
 * preview. Decode is 16-bit with highlight blending and no auto
 * brightening, so highlights are not hard-clipped at decode time; the
 * 16-bit result is kept in a one-entry session cache (see
 * getCachedRaw16) and the stored working copy is a JPEG capped at
 * 3000px on the long edge, tone-mapped from the 16-bit data with a
 * soft highlight shoulder.
 *
 * Honest limits: the Photo data model (lib/types.ts) has no field for
 * original file bytes, so the original RAW file itself is NOT stored
 * (originalRetained is false and the result says so). Editing and
 * export therefore work on the 3000px working copy; exporting larger
 * than that cannot recover native resolution, which renderEdited
 * warns about. The 16-bit cache is session-only and keyed by content
 * hash; it is not persisted and renderEdited does not consume it yet
 * (that needs the UI to store raw.cacheKey on the photo).
 * If decode fails (unsupported compression, out of memory), callers
 * fall back to the embedded preview and label it as preview-based.
 */
import {
  clamp, fnv1a64, importColorNote, linearToSrgb, orientedDimensions,
  rawFlipToExifOrientation, srgbToLinear,
} from "./image-core";

export type RawDecodeResult = {
  dataUrl: string; // working-copy JPEG, long edge <= 3000px
  width: number; height: number; // working-copy size
  fullWidth: number; fullHeight: number; // sensor output size (oriented)
  halfSize: boolean; // decoded at half size (large sensors)
  camera: string; // "Canon EOS ..." when LibRaw reports it
  iso?: number;
  /** Decode bit depth the working copy was made from. */
  bitDepth: 16;
  /** EXIF orientation 1..8 (from LibRaw flip), best effort. */
  orientation: number;
  /** Embedded preview size reported by LibRaw, when present. */
  previewWidth?: number; previewHeight?: number;
  /** False: src is a real decode, not a placeholder/preview. */
  placeholder: false;
  /** False: the Photo model cannot retain the original RAW bytes. */
  originalRetained: false;
  /** Session 16-bit cache key, when the decode was cached. */
  cacheKey?: string;
  /** Native-resolution / retention warnings for the UI to surface. */
  warnings: string[];
  /** Orientation + ICC honesty note for import UI. */
  importNote: string;
};

export const RAW_WORKING_LONG_EDGE = 3000;
const WORKING_LONG_EDGE = RAW_WORKING_LONG_EDGE;
const MAX_RAW_BYTES = 120_000_000;
/** 16-bit cache budget: one decode, at most ~96 MB of RGB samples. */
const RAW_CACHE_MAX_BYTES = 96 * 1024 * 1024;

/**
 * Explicit LibRaw settings. Every value that affects the pixels is
 * pinned here instead of relying on wrapper defaults:
 * - camera WB, no auto WB, no auto brightening (exposure is the
 *   photographer's, auto-grade can suggest changes later);
 * - highlight mode 2 (blend) so clipped channels roll off instead of
 *   hard-clipping to white/magenta;
 * - 16 bits/sample, sRGB output colour, AHD interpolation (userQual 3);
 * - no denoise / median / FBDD at decode (detail sliders own that);
 * - userFlip -1: apply the RAW file's own orientation;
 * - gamma 2.222 / toe 4.5: the standard sRGB-like output curve.
 */
export const LIBRAW_SETTINGS = {
  useCameraWb: true, useAutoWb: false, useCameraMatrix: 1,
  outputColor: 1 /* sRGB */, outputBps: 16,
  userQual: 3 /* AHD */, highlight: 2 /* blend */,
  noAutoBright: true, bright: 1.0, autoBrightThr: 0.01,
  threshold: 0, fbddNoiserd: 0, medPasses: 0, fourColorRgb: false,
  userFlip: -1, gamm: [2.222, 4.5] as [number, number],
  expCorrec: false, noAutoScale: false,
} as const;

/* ---------- 16-bit session cache (one entry, byte-capped) ---------- */
export type CachedRaw16 = {
  key: string; width: number; height: number; channels: 3;
  /** Interleaved RGB, 16-bit sRGB-encoded samples, unclipped decode. */
  data: Uint16Array;
  fullWidth: number; fullHeight: number; halfSize: boolean;
};
let rawCache: CachedRaw16 | null = null;
export const getCachedRaw16 = (key?: string): CachedRaw16 | null =>
  rawCache && (!key || rawCache.key === key) ? rawCache : null;
export const clearRawCache = () => { rawCache = null; };
export const rawCacheStats = () => rawCache
  ? { key: rawCache.key, width: rawCache.width, height: rawCache.height,
      bytes: rawCache.data.byteLength }
  : null;

async function contentKey(buffer: ArrayBuffer): Promise<string> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", buffer.slice(0));
    return "sha256:" + [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    // No SubtleCrypto (non-secure context): FNV over sampled chunks.
    const bytes = new Uint8Array(buffer);
    let s = `${bytes.length}:`;
    const step = Math.max(1, Math.floor(bytes.length / 65536));
    for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode(bytes[i]);
    return "fnv:" + fnv1a64(s);
  }
}

/* ---------- sequential decode queue + cancellation ---------- */
let decodeChain: Promise<unknown> = Promise.resolve();
/** Run RAW decodes one at a time: each LibRaw worker holds a full
 *  sensor buffer, so parallel imports can OOM a phone. */
export function decodeRawSequential<T>(
  task: () => Promise<T>, signal?: AbortSignal,
): Promise<T> {
  const run = decodeChain.then(() => {
    if (signal?.aborted) throw abortError();
    return task();
  });
  decodeChain = run.catch(() => undefined);
  return run;
}
const abortError = () => {
  const e = new Error("RAW decode cancelled.");
  e.name = "AbortError";
  return e;
};

async function decodeOnce(
  LibRaw: any, buffer: ArrayBuffer, halfSize: boolean,
): Promise<{ meta: any; img: any }> {
  const raw = new LibRaw();
  try {
    // Copy: open() transfers (detaches) the buffer it is given.
    await raw.open(new Uint8Array(buffer.slice(0)), {
      ...LIBRAW_SETTINGS, halfSize,
    });
    const meta = await raw.metadata();
    const img = await raw.imageData();
    if (!img?.data?.length || !img.width || !img.height)
      throw new Error("LibRaw returned no image data.");
    return { meta, img };
  } finally {
    try { raw.dispose(); } catch { /* already gone */ }
  }
}

/** Soft highlight shoulder for 16-bit -> 8-bit: values near white roll
 *  off instead of clipping flat, preserving highlight gradation that
 *  highlight-blend decode recovered. Input/output are encoded 0..1. */
export function softShoulder(v: number): number {
  const x = clamp(v, 0, 1.2);
  if (x <= 0.82) return x;
  // Smooth knee from (0.82, 0.82) asymptoting to 1.
  return 1 - 0.18 * Math.exp(-(x - 0.82) / 0.18);
}

/**
 * Downscale interleaved 16-bit RGB to at most `longEdge`, averaging in
 * linear light (box filter over the source footprint), then encode to
 * an 8-bit canvas with the soft shoulder. Pure typed-array math apart
 * from the final canvas.
 */
function workingCopyCanvas(
  data: Uint16Array, w: number, h: number, channels: number,
): HTMLCanvasElement {
  const scale = Math.min(1, WORKING_LONG_EDGE / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * scale)), th = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = tw; canvas.height = th;
  const ctx = canvas.getContext("2d")!;
  const imgData = ctx.createImageData(tw, th);
  const od = imgData.data;
  const boxW = w / tw, boxH = h / th;
  for (let ty = 0; ty < th; ty++) {
    const y0 = Math.floor(ty * boxH), y1 = Math.min(h, Math.max(y0 + 1, Math.ceil((ty + 1) * boxH)));
    for (let tx = 0; tx < tw; tx++) {
      const x0 = Math.floor(tx * boxW), x1 = Math.min(w, Math.max(x0 + 1, Math.ceil((tx + 1) * boxW)));
      let r = 0, g = 0, b = 0, n = 0;
      // Stride large boxes so a 60MP decode stays responsive.
      const stepY = Math.max(1, Math.floor((y1 - y0) / 4));
      const stepX = Math.max(1, Math.floor((x1 - x0) / 4));
      for (let y = y0; y < y1; y += stepY) {
        let i = (y * w + x0) * channels;
        for (let x = x0; x < x1; x += stepX, i += channels * stepX) {
          r += srgbToLinear(data[i] / 65535);
          g += srgbToLinear(data[i + 1] / 65535);
          b += srgbToLinear(data[i + 2] / 65535);
          n++;
        }
      }
      const o = (ty * tw + tx) * 4;
      od[o] = Math.round(softShoulder(linearToSrgb(r / n)) * 255);
      od[o + 1] = Math.round(softShoulder(linearToSrgb(g / n)) * 255);
      od[o + 2] = Math.round(softShoulder(linearToSrgb(b / n)) * 255);
      od[o + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/** Placeholder RawInfo for a RAW file that could neither decode nor
 *  preview, so the UI can flag it instead of treating the generated
 *  frame as a photo. */
export function placeholderRawInfo(format: string) {
  return {
    format: format.toUpperCase(), preview: false, placeholder: true,
    originalRetained: false,
    note: `No embedded JPEG preview found and LibRaw could not decode this ${format.toUpperCase()}, so this is a placeholder frame, not image data.`,
    warnings: ["Placeholder frame: no image data was decoded from this RAW file."],
  };
}
/** Preview-path RawInfo with dimensions/orientation, for callers that
 *  extracted an embedded JPEG (lib/audit.ts) after decode failed. */
export function previewRawInfo(
  format: string, previewWidth: number, previewHeight: number,
  orientation?: number,
) {
  const dims = orientedDimensions(previewWidth, previewHeight, orientation);
  return {
    format: format.toUpperCase(), preview: true, placeholder: false,
    previewWidth, previewHeight, orientation,
    originalRetained: false,
    note: `Preview-based: LibRaw could not decode this ${format.toUpperCase()} here, so you are editing its embedded JPEG preview (${dims.width} × ${dims.height}), not the RAW data.`,
    warnings: [
      "Editing the embedded JPEG preview, not RAW data: highlight recovery and white balance are limited to what the camera baked in.",
    ],
  };
}

/**
 * Decode a RAW file (CR2/CR3/NEF/ARW/DNG/...) to a working-copy JPEG.
 * Large sensors decode at half size (still >= the 3000px working cap
 * for anything over ~24MP, and far lighter on phone memory); smaller
 * files decode full size. Decodes are serialised (see
 * decodeRawSequential) and can be cancelled before they start via
 * options.signal. Throws on failure so the caller can fall back to
 * the embedded preview.
 */
export async function decodeRawToJpeg(
  buffer: ArrayBuffer, options: { signal?: AbortSignal } = {},
): Promise<RawDecodeResult> {
  if (buffer.byteLength > MAX_RAW_BYTES)
    throw new Error("RAW file is too large to decode in the browser.");
  return decodeRawSequential(async () => {
    if (options.signal?.aborted) throw abortError();
    const mod: any = await import("libraw-wasm");
    const LibRaw = mod.default || mod;
    // Probe at half size first to learn the sensor size cheaply, then
    // decode full size only when half size would undershoot the cap.
    const probe = await decodeOnce(LibRaw, buffer, true);
    if (options.signal?.aborted) throw abortError();
    const orientation = rawFlipToExifOrientation(probe.meta?.flip);
    // meta.width/height are pre-flip sensor dims; img dims are already
    // oriented output, so only orient the metadata pair.
    const sensor = probe.meta?.width
      ? orientedDimensions(probe.meta.width, probe.meta.height, orientation)
      : { width: probe.img.width * 2, height: probe.img.height * 2 };
    const fullWidth = sensor.width, fullHeight = sensor.height;
    const halfSize = Math.max(fullWidth, fullHeight) > WORKING_LONG_EDGE * 2 + 200;
    const { meta, img } = halfSize ? probe : await decodeOnce(LibRaw, buffer, false);

    const { width: w, height: h } = img as { width: number; height: number };
    const rawData = img.data as Uint8Array | Uint16Array;
    const channels = Math.round(rawData.length / (w * h));
    if (channels !== 3 && channels !== 4)
      throw new Error(`Unexpected LibRaw output (${channels} channels).`);
    // Normalise to 16-bit samples whatever the wrapper returned.
    const data16 = rawData instanceof Uint16Array ? rawData
      : Uint16Array.from(rawData, (v) => v * 257);
    const canvas = workingCopyCanvas(data16, w, h, channels);

    const warnings: string[] = [];
    let cacheKey: string | undefined;
    const rgbBytes = w * h * 3 * 2;
    if (rgbBytes <= RAW_CACHE_MAX_BYTES) {
      cacheKey = await contentKey(buffer);
      const rgb = channels === 3 ? data16 : (() => {
        const out = new Uint16Array(w * h * 3);
        for (let i = 0, o = 0; i < data16.length; i += 4, o += 3) {
          out[o] = data16[i]; out[o + 1] = data16[i + 1]; out[o + 2] = data16[i + 2];
        }
        return out;
      })();
      rawCache = { key: cacheKey, width: w, height: h, channels: 3,
        data: rgb, fullWidth, fullHeight, halfSize };
    } else {
      warnings.push("16-bit decode was too large for the session cache and was not retained.");
    }
    if (Math.max(fullWidth, fullHeight) > WORKING_LONG_EDGE)
      warnings.push(
        `Native RAW is ${fullWidth} × ${fullHeight}; the stored working copy is ` +
        `${canvas.width} × ${canvas.height}. Export cannot exceed the working copy ` +
        `because the original RAW file is not stored.`);
    if (halfSize)
      warnings.push("Decoded at half size for memory; fine detail beyond the working copy is not retained.");
    warnings.push("Original RAW file is not stored (the catalog has no original-file field); keep your own backup.");

    const camera = [meta?.camera_make, meta?.camera_model]
      .filter(Boolean).join(" ").replace(/^(\S+) \1\b/, "$1").trim();
    return {
      dataUrl: canvas.toDataURL("image/jpeg", 0.95),
      width: canvas.width, height: canvas.height,
      fullWidth, fullHeight, halfSize, camera,
      ...(meta?.iso_speed ? { iso: Math.round(meta.iso_speed) } : {}),
      bitDepth: 16 as const,
      orientation,
      ...(meta?.thumb_width ? { previewWidth: meta.thumb_width, previewHeight: meta.thumb_height } : {}),
      placeholder: false as const,
      originalRetained: false as const,
      ...(cacheKey ? { cacheKey } : {}),
      warnings,
      importNote: importColorNote({ orientation }),
    };
  }, options.signal);
}
