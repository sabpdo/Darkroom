"use client";
/* Real RAW decode in the browser via LibRaw compiled to WebAssembly
 * (libraw-wasm 1.6.0, ISC wrapper around LibRaw; the .wasm is ~1.4 MB
 * and is lazy-loaded in a Web Worker only when a RAW file is imported).
 *
 * This demosaics the actual sensor data (camera white balance, sRGB
 * output) — it is not the embedded JPEG preview. What gets stored is a
 * working-copy JPEG capped at 3000px on the long edge, matching the
 * upload shrink for regular photos; the original RAW file itself is
 * not stored, which the UI states plainly. If decode fails (unsupported
 * compression, out of memory), callers fall back to the embedded
 * preview and label it as preview-based.
 */

export type RawDecodeResult = {
  dataUrl: string; // working-copy JPEG, long edge <= 3000px
  width: number; height: number; // working-copy size
  fullWidth: number; fullHeight: number; // sensor output size
  halfSize: boolean; // decoded at half size (large sensors)
  camera: string; // "Canon EOS ..." when LibRaw reports it
  iso?: number;
};

const WORKING_LONG_EDGE = 3000;

async function decodeOnce(
  LibRaw: any, buffer: ArrayBuffer, halfSize: boolean,
): Promise<{ meta: any; img: any }> {
  const raw = new LibRaw();
  try {
    // Copy: open() transfers (detaches) the buffer it is given.
    await raw.open(new Uint8Array(buffer.slice(0)), {
      useCameraWb: true, outputColor: 1 /* sRGB */, outputBps: 8,
      userQual: 3, halfSize,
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

/**
 * Decode a RAW file (CR2/CR3/NEF/ARW/DNG/...) to a working-copy JPEG.
 * Large sensors decode at half size (still >= the 3000px working cap
 * for anything over ~24MP, and far lighter on phone memory); smaller
 * files decode full size. Throws on failure so the caller can fall
 * back to the embedded preview.
 */
export async function decodeRawToJpeg(buffer: ArrayBuffer): Promise<RawDecodeResult> {
  if (buffer.byteLength > 120_000_000)
    throw new Error("RAW file is too large to decode in the browser.");
  const mod: any = await import("libraw-wasm");
  const LibRaw = mod.default || mod;
  // Probe at half size first to learn the sensor size cheaply, then
  // decode full size only when half size would undershoot the cap.
  const probe = await decodeOnce(LibRaw, buffer, true);
  const fullWidth = probe.meta?.width || probe.img.width * 2;
  const fullHeight = probe.meta?.height || probe.img.height * 2;
  const halfSize = Math.max(fullWidth, fullHeight) > WORKING_LONG_EDGE * 2 + 200;
  const { meta, img } = halfSize ? probe : await decodeOnce(LibRaw, buffer, false);

  const { width: w, height: h, data } = img as { width: number; height: number; data: Uint8Array };
  const channels = Math.round(data.length / (w * h));
  if (channels !== 3 && channels !== 4)
    throw new Error(`Unexpected LibRaw output (${channels} channels).`);
  const full = document.createElement("canvas"); full.width = w; full.height = h;
  const fx = full.getContext("2d")!;
  const imgData = fx.createImageData(w, h);
  const od = imgData.data;
  if (channels === 4) od.set(data.subarray(0, w * h * 4));
  else for (let i = 0, o = 0; i < data.length; i += 3, o += 4) {
    od[o] = data[i]; od[o + 1] = data[i + 1]; od[o + 2] = data[i + 2]; od[o + 3] = 255;
  }
  fx.putImageData(imgData, 0, 0);
  let canvas = full;
  const longEdge = Math.max(w, h);
  if (longEdge > WORKING_LONG_EDGE) {
    const k = WORKING_LONG_EDGE / longEdge;
    canvas = document.createElement("canvas");
    canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
    const cx = canvas.getContext("2d")!;
    cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = "high";
    cx.drawImage(full, 0, 0, canvas.width, canvas.height);
  }
  const camera = [meta?.camera_make, meta?.camera_model]
    .filter(Boolean).join(" ").replace(/^(\S+) \1\b/, "$1").trim();
  return {
    dataUrl: canvas.toDataURL("image/jpeg", 0.92),
    width: canvas.width, height: canvas.height,
    fullWidth, fullHeight, halfSize, camera,
    ...(meta?.iso_speed ? { iso: Math.round(meta.iso_speed) } : {}),
  };
}
