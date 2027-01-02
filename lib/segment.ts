"use client";
/* Real in-browser segmentation masks.
 *
 * Model: SegFormer-B0 fine-tuned on ADE20K (150 scene classes incl. sky,
 * person, mountain, water, tree...), ONNX quantized build from
 * Xenova/segformer-b0-finetuned-ade-512-512 (4.4 MB), run with
 * transformers.js 3.5.2 (Apache-2.0) loaded lazily from the jsDelivr CDN.
 * The ONNX Runtime WASM binary it pulls is ~21.6 MB, so the first use
 * downloads roughly 27 MB total; the browser cache (transformers.js
 * useBrowserCache) keeps it for later visits. Nothing is uploaded: the
 * photo never leaves the device, and no server key is involved.
 *
 * Supply chain: the transformers.js version is pinned exactly
 * (3.5.2, immutable jsDelivr URL) AND verified before execution
 * against the SHA-384 below (computed from the pinned jsDelivr file;
 * re-compute and update it whenever the version changes, or loading
 * fails closed). The model revision is pinned to an exact Hugging
 * Face commit. Residual: the ONNX Runtime WASM/worker files the
 * library then fetches from the same pinned jsDelivr directory are
 * version-pinned but not hash-verified — bundling the dependency
 * would be the remaining fix.
 *
 * The result is stored on the mask as a small alpha PNG (see Mask.seg in
 * lib/types.ts), so preview and export share the same mask math in
 * lib/render.ts and the original photo is never modified. If the model
 * cannot load (offline, blocked CDN, no WASM), callers get a thrown
 * error and must say so — there is no silent fallback to a fake mask.
 */
import { loadImage } from "./render";
import { fnv1a64 } from "./image-core";

export const SEG_MODEL_ID = "Xenova/segformer-b0-finetuned-ade-512-512";
export const SEG_MODEL_LABEL = "SegFormer ADE20K (in-browser)";
export const SEG_TRANSFORMERS_VERSION = "3.5.2";
/** Base64 SHA-384 of transformers@3.5.2/dist/transformers.min.js.
 *  The loader refuses to execute bytes that do not match. */
export const SEG_SRI_SHA384: string | null =
  "G1EJHfr5gbjkceaa8ZspGjLIAgIIb0/8KUzIEo6hAgAtJ4R2EKhcfp35K2Yziqq/";
/** Exact Hugging Face commit for the model files (no floating main). */
export const SEG_MODEL_REVISION = "d3e5499fa8701ff0453ca940a8dfeae39b2f1504";
/** Rough first-use download, shown in the UI before anything is fetched. */
export const SEG_DOWNLOAD_MB = 27;

export type SegLabelMask = {
  label: string; // ADE20K class, e.g. "sky", "person"
  coverage: number; // 0..1 of the frame
  /** Alpha PNG data URL (white = inside), max 384px wide, full-frame. */
  png: string;
};
export type SegResult = { labels: SegLabelMask[]; model: string };

const CDN = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${SEG_TRANSFORMERS_VERSION}/dist/`;
/** Stored seg PNGs are dropped by normalizeEdits over 600k chars, so
 *  keep every label comfortably under that or the mask silently
 *  degrades to the heuristic approximation on save/load. */
const SEG_PNG_MAX_CHARS = 500_000;
const SEG_CACHE_MAX_ENTRIES = 8;
const SEG_CACHE_MAX_CHARS = 4_000_000;

let segmenterPromise: Promise<any> | null = null;

async function importTransformers(): Promise<any> {
  const url = CDN + "transformers.min.js";
  if (!SEG_SRI_SHA384) return import(/* webpackIgnore: true */ url);
  // Verify-before-execute: fetch, hash, compare, then import the exact
  // verified bytes via a blob URL. The bundle is a single file; its
  // WASM binary comes from the pinned CDN directory via wasmPaths.
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Segmentation library download failed (${res.status}).`);
  const bytes = await res.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-384", bytes);
  const b64 = btoa(String.fromCharCode(...new Uint8Array(digest)));
  if (b64 !== SEG_SRI_SHA384)
    throw new Error("Segmentation library failed its integrity check; refusing to run it.");
  const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }));
  try { return await import(/* webpackIgnore: true */ blobUrl); }
  finally { URL.revokeObjectURL(blobUrl); }
}

async function loadSegmenter(onStatus?: (s: string) => void): Promise<any> {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      onStatus?.("Loading segmentation model…");
      const mod: any = await importTransformers();
      const { pipeline, env } = mod;
      env.allowLocalModels = false;
      env.useBrowserCache = true;
      if (env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.wasmPaths = CDN;
        // Threaded WASM needs cross-origin isolation this app does not
        // set (it would break cross-origin images), so stay single
        // thread on the WASM path; WebGPU is tried first when present.
        env.backends.onnx.wasm.numThreads = 1;
      }
      const progress = (p: any) => {
        if (p?.status === "progress" && p?.file && typeof p.progress === "number")
          onStatus?.(`Downloading segmentation model… ${Math.round(p.progress)}%`);
        else if (p?.status === "ready") onStatus?.("Segmentation model ready.");
      };
      const make = (device: string) =>
        pipeline("image-segmentation", SEG_MODEL_ID, {
          dtype: "q8", device, progress_callback: progress,
          revision: SEG_MODEL_REVISION,
        });
      // Only try WebGPU when an adapter really exists: a failed WebGPU
      // pipeline creation can poison the WASM fallback in the same
      // session ("no available backend found").
      let gpuAdapter = null;
      try { gpuAdapter = await (navigator as any).gpu?.requestAdapter(); } catch { gpuAdapter = null; }
      if (gpuAdapter) {
        try { return await make("webgpu"); }
        catch { onStatus?.("WebGPU unavailable here; using the CPU model…"); }
      }
      return make("wasm");
    })().catch((err) => { segmenterPromise = null; throw err; });
  }
  return segmenterPromise;
}

/** True once the model has been loaded in this session (no download). */
export const segmenterLoaded = () => segmenterPromise !== null;

/* ---------- result cache: strong content hash, LRU, byte-capped ----------
 * The previous key (length + first/last 64 chars) could collide for
 * different photos with the same header/footer, returning another
 * photo's mask. SHA-256 over the full src cannot. */
const resultCache = new Map<string, { result: SegResult; chars: number }>();
let resultCacheChars = 0;
export async function segCacheKey(src: string): Promise<string> {
  const prefix = `${SEG_MODEL_ID}@${SEG_MODEL_REVISION}:q8:${SEG_TRANSFORMERS_VERSION}:`;
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(src));
    return prefix + [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return prefix + "fnv:" + fnv1a64(src) + ":" + src.length;
  }
}
function cacheGet(key: string): SegResult | undefined {
  const hit = resultCache.get(key);
  if (!hit) return undefined;
  resultCache.delete(key); resultCache.set(key, hit); // LRU touch
  return hit.result;
}
function cacheSet(key: string, result: SegResult) {
  const chars = result.labels.reduce((n, l) => n + l.png.length, 0);
  if (chars > SEG_CACHE_MAX_CHARS) return;
  const old = resultCache.get(key);
  if (old) resultCacheChars -= old.chars;
  resultCache.set(key, { result, chars });
  resultCacheChars += chars;
  while (resultCache.size > SEG_CACHE_MAX_ENTRIES || resultCacheChars > SEG_CACHE_MAX_CHARS) {
    const first = resultCache.keys().next().value as string;
    resultCacheChars -= resultCache.get(first)!.chars;
    resultCache.delete(first);
  }
}
export const segCacheStats = () => ({ entries: resultCache.size, chars: resultCacheChars });

/* ---------- sequential inference + cancellation ---------- */
let segChain: Promise<unknown> = Promise.resolve();
const abortError = () => {
  const e = new Error("Segmentation cancelled.");
  e.name = "AbortError";
  return e;
};
/** Serialise segmentation runs: one model, one inference at a time,
 *  so concurrent mask requests cannot multiply WASM memory. */
export function segmentSequential<T>(
  task: () => Promise<T>, signal?: AbortSignal,
): Promise<T> {
  const run = segChain.then(() => {
    if (signal?.aborted) throw abortError();
    return task();
  });
  segChain = run.catch(() => undefined);
  return run;
}

function alphaPng(data: Uint8Array, w: number, h: number): string {
  const full = document.createElement("canvas"); full.width = w; full.height = h;
  const fx = full.getContext("2d")!;
  const imgData = fx.createImageData(w, h);
  for (let i = 0; i < data.length; i++) {
    const o = i * 4;
    imgData.data[o] = imgData.data[o + 1] = imgData.data[o + 2] = 255;
    imgData.data[o + 3] = data[i] ? 255 : 0;
  }
  fx.putImageData(imgData, 0, 0);
  // Alpha PNG at most 384px wide: flat regions compress to a few KB,
  // small enough to store in the edit stack, and smoothing on the way
  // down softens the model's hard argmax edge. Shrink further if a
  // noisy mask would exceed the stored-payload cap.
  let tw = Math.min(384, w);
  for (;;) {
    const th = Math.max(8, Math.round((h / w) * tw));
    const small = document.createElement("canvas"); small.width = tw; small.height = th;
    const sx = small.getContext("2d")!;
    sx.imageSmoothingEnabled = true; sx.imageSmoothingQuality = "high";
    sx.drawImage(full, 0, 0, tw, th);
    const png = small.toDataURL("image/png");
    if (png.length <= SEG_PNG_MAX_CHARS || tw <= 64) return png;
    tw = Math.floor(tw * 0.7);
  }
}

/**
 * Segment a photo (any src loadImage accepts: data URL or same-origin
 * URL). Returns one alpha PNG per detected ADE20K label covering at
 * least 0.2% of the frame, largest first. Cached per photo content
 * hash for the session; runs are serialised and cancellable before
 * inference starts (a running inference cannot be interrupted).
 * Throws if the model cannot load or inference fails.
 */
export async function segmentPhoto(
  src: string, onStatus?: (s: string) => void,
  options: { signal?: AbortSignal } = {},
): Promise<SegResult> {
  const key = await segCacheKey(src);
  const cached = cacheGet(key);
  if (cached) return cached;
  return segmentSequential(async () => {
    const again = cacheGet(key); // a queued twin may have filled it
    if (again) return again;
    const seg = await loadSegmenter(onStatus);
    if (options.signal?.aborted) throw abortError();
    onStatus?.("Finding regions in this photo…");
    // Feed the model at most 1024px; its preprocessor resizes to 512.
    const img = await loadImage(src);
    const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(8, Math.round(img.naturalWidth * scale));
    c.height = Math.max(8, Math.round(img.naturalHeight * scale));
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const input = c.toDataURL("image/jpeg", 0.92);
    const out: any[] = await seg(input);
    if (options.signal?.aborted) throw abortError();
    const labels: SegLabelMask[] = [];
    for (const r of out || []) {
      const mask = r?.mask;
      if (!mask?.data || !mask.width || !mask.height) continue;
      const { width: w, height: h, data } = mask as { width: number; height: number; data: Uint8Array };
      let inside = 0;
      for (let i = 0; i < data.length; i++) if (data[i]) inside++;
      const coverage = inside / Math.max(1, data.length);
      if (coverage < 0.002) continue;
      labels.push({ label: String(r.label || "region"), coverage, png: alphaPng(data, w, h) });
    }
    labels.sort((a, b) => b.coverage - a.coverage);
    const result: SegResult = { labels, model: SEG_MODEL_LABEL };
    cacheSet(key, result);
    return result;
  }, options.signal);
}
