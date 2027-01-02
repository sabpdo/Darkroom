/* Preview URL + cache identity helpers (pure, unit-tested). */
import type { Photo } from "./types";

/* Grid/filmstrip previews must not download full originals: cloud
 * photos go through the photo proxy's stored WebP derivatives
 * (?w=320|640|1024). Data-URL (device) photos and large previews
 * (maxDim > 1024, e.g. slideshow) keep the original src. */
export function thumbSrc(src: string, maxDim: number): string {
  if (!src.startsWith("/api/photo?") || maxDim > 1024) return src;
  const width = maxDim <= 360 ? 320 : maxDim <= 720 ? 640 : 1024;
  return `${src}${src.includes("&w=") ? "" : `&w=${width}`}`;
}
/* Preview cache identity: photo id + content hash (import-time SHA-256)
 * or private pathname (UUID-unique) + a multi-slice fingerprint of the
 * src as a last resort. The old length+head/tail sample could collide
 * for same-length replacements. */
export function previewCacheKey(photo: Photo, src: string, maxDim: number,
    editsKey: string): string {
  const identity = (photo as any).contentHash
    || (photo as any).pathname
    || (photo as any).originalPathname
    || (() => {
      let h = 0x811c9dc5;
      const step = Math.max(1, Math.floor(src.length / 4096));
      for (let i = 0; i < src.length; i += step) {
        h ^= src.charCodeAt(i); h = Math.imul(h, 0x01000193);
      }
      return `fp:${src.length}:${(h >>> 0).toString(16)}`;
    })();
  return `${photo.id}|${identity}|${maxDim}|${editsKey}`;
}
