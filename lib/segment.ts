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
 * The result is stored on the mask as a small alpha PNG (see Mask.seg in
 * lib/types.ts), so preview and export share the same mask math in
 * lib/render.ts and the original photo is never modified. If the model
 * cannot load (offline, blocked CDN, no WASM), callers get a thrown
 * error and must say so — there is no silent fallback to a fake mask.
 */
import { loadImage } from "./render";

export const SEG_MODEL_ID = "Xenova/segformer-b0-finetuned-ade-512-512";
export const SEG_MODEL_LABEL = "SegFormer ADE20K (in-browser)";
/** Rough first-use download, shown in the UI before anything is fetched. */
export const SEG_DOWNLOAD_MB = 27;

export type SegLabelMask = {
  label: string; // ADE20K class, e.g. "sky", "person"
  coverage: number; // 0..1 of the frame
  /** Alpha PNG data URL (white = inside), max 384px wide, full-frame. */
  png: string;
};
export type SegResult = { labels: SegLabelMask[]; model: string };

const CDN = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.2/dist/";

let segmenterPromise: Promise<any> | null = null;

async function loadSegmenter(onStatus?: (s: string) => void): Promise<any> {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      onStatus?.("Loading segmentation model…");
      const url: string = CDN + "transformers.min.js";
      const mod: any = await import(/* webpackIgnore: true */ url);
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
        pipeline("image-segmentation", SEG_MODEL_ID, { dtype: "q8", device, progress_callback: progress });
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

const resultCache = new Map<string, SegResult>();
const cacheKey = (src: string) =>
  `${src.length}:${src.slice(0, 64)}:${src.slice(-64)}`;

/**
 * Segment a photo (any src loadImage accepts: data URL or same-origin
 * URL). Returns one alpha PNG per detected ADE20K label covering at
 * least 0.2% of the frame, largest first. Cached per photo src for the
 * session. Throws if the model cannot load or inference fails.
 */
export async function segmentPhoto(
  src: string, onStatus?: (s: string) => void,
): Promise<SegResult> {
  const key = cacheKey(src);
  const cached = resultCache.get(key);
  if (cached) return cached;
  const seg = await loadSegmenter(onStatus);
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
  const labels: SegLabelMask[] = [];
  for (const r of out || []) {
    const mask = r?.mask;
    if (!mask?.data || !mask.width || !mask.height) continue;
    const { width: w, height: h, data } = mask as { width: number; height: number; data: Uint8Array };
    let inside = 0;
    for (let i = 0; i < data.length; i++) if (data[i]) inside++;
    const coverage = inside / Math.max(1, data.length);
    if (coverage < 0.002) continue;
    // Alpha PNG at most 384px wide: flat regions compress to a few KB,
    // small enough to store in the edit stack, and smoothing on the way
    // down softens the model's hard argmax edge.
    const full = document.createElement("canvas"); full.width = w; full.height = h;
    const fx = full.getContext("2d")!;
    const imgData = fx.createImageData(w, h);
    for (let i = 0; i < data.length; i++) {
      const o = i * 4;
      imgData.data[o] = imgData.data[o + 1] = imgData.data[o + 2] = 255;
      imgData.data[o + 3] = data[i] ? 255 : 0;
    }
    fx.putImageData(imgData, 0, 0);
    const tw = Math.min(384, w), th = Math.max(8, Math.round((h / w) * tw));
    const small = document.createElement("canvas"); small.width = tw; small.height = th;
    const sx = small.getContext("2d")!;
    sx.imageSmoothingEnabled = true; sx.imageSmoothingQuality = "high";
    sx.drawImage(full, 0, 0, tw, th);
    labels.push({ label: String(r.label || "region"), coverage, png: small.toDataURL("image/png") });
  }
  labels.sort((a, b) => b.coverage - a.coverage);
  const result: SegResult = { labels, model: SEG_MODEL_LABEL };
  if (resultCache.size > 24) resultCache.clear();
  resultCache.set(key, result);
  return result;
}
