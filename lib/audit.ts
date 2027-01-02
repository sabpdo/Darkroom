/* Metadata, catalog and export helpers.
 *
 * Honesty notes (the UI should repeat these where relevant):
 * - EXIF/GPS parsing reads the JPEG APP1/TIFF metadata that is actually in
 *   the file; it does not invent values.
 * - RAW files (CR2/CR3/DNG/NEF/ARW and friends) are decoded with LibRaw
 *   WASM at import (lib/rawdecode.ts). The helpers here are the fallback:
 *   scan for the largest embedded JPEG preview when decode fails, and
 *   label the result preview-based.
 * - Color-space conversion helpers below are matrix approximations;
 *   the render pipeline itself exports sRGB with an embedded ICC
 *   profile and warns instead of mislabelling P3/Adobe output.
 * - The PDF builder embeds JPEGs as-is (DCTDecode) in a minimal PDF 1.4
 *   file assembled client-side; no print color management is performed.
 */
import {
  EXIF_DENY_KEY, LIBRARY_VERSION, normalizeLibrary, normalizeLibraryWithReport,
  type BackupMeta, type ColorSpace, type Library, type Photo, type RawInfo,
} from "./types.ts";
import { RAW_EXTENSIONS, isRawFilename } from "./raw-formats.ts";
export { RAW_EXTENSIONS, isRawFilename };

export type { ColorSpace } from "./types.ts";

const toBytes = (input: ArrayBuffer | Uint8Array): Uint8Array =>
  input instanceof Uint8Array ? input : new Uint8Array(input);

/* ================= EXIF / GPS (JPEG APP1 + TIFF) ================= */

export type ExifData = {
  make?: string; model?: string; software?: string;
  dateTime?: string; dateTimeOriginal?: string; dateTimeDigitized?: string;
  exposureTime?: number; // seconds
  fNumber?: number; iso?: number;
  focalLength?: number; // mm
  focalLength35mm?: number;
  lensMake?: string; lensModel?: string;
  orientation?: number; width?: number; height?: number;
  flash?: number; whiteBalance?: number; meteringMode?: number; exposureProgram?: number;
  gps?: { lat: number; lng: number; altitude?: number } | null;
  /** Every tag we recognised, keyed by name, for display / Photo.exif. */
  raw: Record<string, string | number>;
};

const TYPE_SIZES: Record<number, number> = {
  1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4,
};
const IFD0_TAGS: Record<number, string> = {
  0x010f: "make", 0x0110: "model", 0x0112: "orientation", 0x011a: "xResolution",
  0x011b: "yResolution", 0x0128: "resolutionUnit", 0x0131: "software",
  0x0132: "dateTime", 0x013b: "artist", 0x0100: "width", 0x0101: "height",
  0x8298: "copyright", // 0x02bc xmlPacket deliberately not read
};
const EXIF_TAGS: Record<number, string> = {
  0x829a: "exposureTime", 0x829d: "fNumber", 0x8822: "exposureProgram",
  0x8827: "iso", 0x8833: "iso", 0x9003: "dateTimeOriginal", 0x9004: "dateTimeDigitized",
  0x9201: "shutterSpeedValue", 0x9202: "apertureValue", 0x9204: "exposureBias",
  0x9207: "meteringMode", 0x9209: "flash", 0x920a: "focalLength",
  0xa002: "width", 0xa003: "height", 0xa217: "sensingMethod",
  0xa405: "focalLength35mm", 0xa402: "exposureMode", 0xa403: "whiteBalance",
  0xa433: "lensMake", 0xa434: "lensModel", // 0xa431 body serial deliberately not read
};
const GPS_TAGS: Record<number, string> = {
  0x0001: "gpsLatRef", 0x0002: "gpsLat", 0x0003: "gpsLngRef", 0x0004: "gpsLng",
  0x0005: "gpsAltitudeRef", 0x0006: "gpsAltitude", 0x0007: "gpsTimeStamp",
  0x0010: "gpsImgDirectionRef", 0x0011: "gpsImgDirection",
};

type TiffReader = {
  u16: (off: number) => number; u32: (off: number) => number;
  i32: (off: number) => number; bytes: Uint8Array; base: number;
};

function readValue(r: TiffReader, type: number, count: number, valueOff: number): string | number | number[] | null {
  const size = (TYPE_SIZES[type] || 1) * count;
  const off = size <= 4 ? valueOff : r.base + r.u32(valueOff);
  if (off < 0 || off + Math.min(size, 1) > r.bytes.length) return null;
  const dv = new DataView(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength);
  const le = (r as any).littleEndian as boolean;
  switch (type) {
    case 2: { // ASCII
      let s = "";
      for (let i = 0; i < count && off + i < r.bytes.length; i++) {
        const c = r.bytes[off + i]; if (c === 0) break; s += String.fromCharCode(c);
      }
      return s.trim();
    }
    case 1: case 6: case 7: { // BYTE / SBYTE / UNDEFINED
      if (count === 1) return r.bytes[off];
      return Array.from(r.bytes.slice(off, Math.min(r.bytes.length, off + Math.min(count, 32))));
    }
    case 3: case 8: { // SHORT / SSHORT
      const vals = Array.from({ length: Math.min(count, 8) }, (_, i) =>
        type === 3 ? r.u16(off + i * 2) : dv.getInt16(off + i * 2, le));
      return count === 1 ? vals[0] : vals;
    }
    case 4: case 9: case 13: { // LONG / SLONG / IFD
      const vals = Array.from({ length: Math.min(count, 8) }, (_, i) =>
        type === 9 ? r.i32(off + i * 4) : r.u32(off + i * 4));
      return count === 1 ? vals[0] : vals;
    }
    case 5: case 10: { // RATIONAL / SRATIONAL
      const vals = Array.from({ length: Math.min(count, 8) }, (_, i) => {
        const n = type === 5 ? r.u32(off + i * 8) : r.i32(off + i * 8);
        const d = type === 5 ? r.u32(off + i * 8 + 4) : r.i32(off + i * 8 + 4);
        return d === 0 ? 0 : n / d;
      });
      return count === 1 ? vals[0] : vals;
    }
    case 11: return dv.getFloat32(off, le);
    case 12: return dv.getFloat64(off, le);
    default: return null;
  }
}

function readIfd(
  r: TiffReader, ifdOff: number, tags: Record<number, string>,
  out: Record<string, string | number | number[]>, pointers: Record<string, number>,
) {
  const start = r.base + ifdOff;
  if (start < 0 || start + 2 > r.bytes.length) return;
  const count = Math.min(r.u16(start), 512);
  for (let i = 0; i < count; i++) {
    const entry = start + 2 + i * 12;
    if (entry + 12 > r.bytes.length) break;
    const tag = r.u16(entry), type = r.u16(entry + 2), n = r.u32(entry + 4);
    if (tag === 0x8769) { pointers.exif = r.u32(entry + 8); continue; }
    if (tag === 0x8825) { pointers.gps = r.u32(entry + 8); continue; }
    if (tag === 0xa005) { pointers.interop = r.u32(entry + 8); continue; }
    const name = tags[tag];
    if (!name || n > 100000) continue;
    const value = readValue(r, type, n, entry + 8);
    if (value !== null && value !== "") out[name] = value;
  }
}

function parseTiff(bytes: Uint8Array, base: number): ExifData | null {
  if (base + 8 > bytes.length) return null;
  const order = String.fromCharCode(bytes[base], bytes[base + 1]);
  const littleEndian = order === "II";
  if (!littleEndian && order !== "MM") return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const r: TiffReader = {
    bytes, base,
    u16: (off) => (off + 2 <= bytes.length ? dv.getUint16(off, littleEndian) : 0),
    u32: (off) => (off + 4 <= bytes.length ? dv.getUint32(off, littleEndian) : 0),
    i32: (off) => (off + 4 <= bytes.length ? dv.getInt32(off, littleEndian) : 0),
  };
  (r as any).littleEndian = littleEndian;
  if (r.u16(base + 2) !== 42) return null;
  const fields: Record<string, string | number | number[]> = {};
  const pointers: Record<string, number> = {};
  readIfd(r, r.u32(base + 4), IFD0_TAGS, fields, pointers);
  if (pointers.exif) readIfd(r, pointers.exif, EXIF_TAGS, fields, pointers);
  if (pointers.gps) readIfd(r, pointers.gps, GPS_TAGS, fields, pointers);
  if (!Object.keys(fields).length) return null;

  const str = (k: string) => (typeof fields[k] === "string" ? (fields[k] as string) : undefined);
  const num = (k: string) => (typeof fields[k] === "number" ? (fields[k] as number) : undefined);
  const dms = (v: unknown) => Array.isArray(v) && v.length >= 3
    ? v[0] + v[1] / 60 + v[2] / 3600 : null;
  let gps: ExifData["gps"] = null;
  const lat = dms(fields.gpsLat), lng = dms(fields.gpsLng);
  if (lat !== null && lng !== null) {
    gps = {
      lat: str("gpsLatRef") === "S" ? -lat : lat,
      lng: str("gpsLngRef") === "W" ? -lng : lng,
      ...(num("gpsAltitude") !== undefined
        ? { altitude: (fields.gpsAltitudeRef === 1 ? -1 : 1) * (num("gpsAltitude") as number) } : {}),
    };
  }
  const raw: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) raw[k] = v.map((n) => Math.round(n * 10000) / 10000).join(", ");
    else if (typeof v === "number") raw[k] = Math.round(v * 100000) / 100000;
    else raw[k] = String(v).slice(0, 300);
  }
  return {
    make: str("make"), model: str("model"), software: str("software"),
    dateTime: str("dateTime"), dateTimeOriginal: str("dateTimeOriginal"),
    dateTimeDigitized: str("dateTimeDigitized"),
    exposureTime: num("exposureTime"), fNumber: num("fNumber"), iso: num("iso"),
    focalLength: num("focalLength"), focalLength35mm: num("focalLength35mm"),
    lensMake: str("lensMake"), lensModel: str("lensModel"),
    orientation: num("orientation"), width: num("width"), height: num("height"),
    flash: num("flash"), whiteBalance: num("whiteBalance"),
    meteringMode: num("meteringMode"), exposureProgram: num("exposureProgram"),
    gps, raw,
  };
}

/**
 * Parse EXIF/GPS from a JPEG (APP1 "Exif\0\0") or a bare TIFF/DNG header.
 * Returns null when the file carries no readable EXIF — never guesses.
 */
export function parseExif(input: ArrayBuffer | Uint8Array): ExifData | null {
  const bytes = toBytes(input);
  try {
    // CR3 / HEIC (ISO-BMFF): EXIF lives in uuid boxes as a TIFF
    // payload. Walk top-level boxes (and moov children), then scan
    // each uuid payload for a TIFF header and validate by parsing.
    if (bytes.length > 12
        && String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]) === "ftyp") {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const scanUuid = (start: number, end: number): ExifData | null => {
        for (let i = start; i + 8 < Math.min(end, start + 4_000_000); i++) {
          const le = bytes[i] === 0x49 && bytes[i + 1] === 0x49
            && bytes[i + 2] === 42 && bytes[i + 3] === 0;
          const be = bytes[i] === 0x4d && bytes[i + 1] === 0x4d
            && bytes[i + 2] === 0 && bytes[i + 3] === 42;
          if (!le && !be) continue;
          const parsed = parseTiff(bytes, i);
          if (parsed && (parsed.make || parsed.model || parsed.dateTimeOriginal
              || parsed.iso || parsed.fNumber)) return parsed;
        }
        return null;
      };
      const walk = (start: number, end: number, depth: number): ExifData | null => {
        let off = start;
        while (off + 8 <= end && off + 8 <= bytes.length) {
          let size = dv.getUint32(off);
          const type = String.fromCharCode(bytes[off + 4], bytes[off + 5],
            bytes[off + 6], bytes[off + 7]);
          if (size === 1) size = Number(dv.getBigUint64(off + 8));
          if (size < 8) break;
          const boxEnd = Math.min(end, off + size);
          if (type === "uuid") {
            const hit = scanUuid(off + 8, boxEnd);
            if (hit) return hit;
          } else if ((type === "moov" || type === "meta") && depth < 3) {
            const hit = walk(off + (type === "meta" ? 12 : 8), boxEnd, depth + 1);
            if (hit) return hit;
          }
          off += size;
        }
        return null;
      };
      const hit = walk(0, bytes.length, 0);
      if (hit) return hit;
    }
    // Bare TIFF (DNG, many NEF/ARW headers).
    if ((bytes[0] === 0x49 && bytes[1] === 0x49) || (bytes[0] === 0x4d && bytes[1] === 0x4d)) {
      const tiff = parseTiff(bytes, 0);
      if (tiff) return tiff;
    }
    // JPEG segment walk looking for APP1 Exif.
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let off = 2;
    while (off + 4 <= bytes.length) {
      if (bytes[off] !== 0xff) break;
      const marker = bytes[off + 1];
      if (marker === 0xda || marker === 0xd9) break; // SOS / EOI: metadata is over
      const len = (bytes[off + 2] << 8) | bytes[off + 3];
      if (len < 2 || off + 2 + len > bytes.length + 2) break;
      if (marker === 0xe1 && bytes[off + 4] === 0x45 && bytes[off + 5] === 0x78 &&
          bytes[off + 6] === 0x69 && bytes[off + 7] === 0x66) {
        return parseTiff(bytes, off + 10); // skip "Exif\0\0"
      }
      off += 2 + len;
    }
    return null;
  } catch {
    return null;
  }
}

/** Flatten ExifData into the Photo.exif record shape. Serial numbers,
 *  XML packets and GPS duplicates are stripped: location lives only in
 *  the dedicated Photo.gps field. */
export function exifToRecord(exif: ExifData): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(exif.raw))
    if (!EXIF_DENY_KEY.test(k)) out[k] = v;
  return out;
}

/* ================= RAW embedded-preview extraction ================= */


/** Pixel size from a JPEG's SOF0/SOF2 segment, or null. */
export function parseJpegSize(input: ArrayBuffer | Uint8Array): { width: number; height: number } | null {
  const b = toBytes(input);
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let off = 2;
  while (off + 4 <= b.length) {
    if (b[off] !== 0xff) return null;
    const marker = b[off + 1];
    if (marker === 0xda) return null;
    const len = (b[off + 2] << 8) | b[off + 3];
    if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && off + 9 <= b.length) {
      return { height: (b[off + 5] << 8) | b[off + 6], width: (b[off + 7] << 8) | b[off + 8] };
    }
    if (len < 2) return null;
    off += 2 + len;
  }
  return null;
}

/** Walk JPEG segments from SOI to the true EOI; returns end offset or -1. */
function jpegEnd(b: Uint8Array, start: number): number {
  let off = start + 2;
  while (off + 4 <= b.length) {
    if (b[off] !== 0xff) return -1;
    let marker = b[off + 1];
    while (marker === 0xff && off + 2 < b.length) { off++; marker = b[off + 1]; } // padding
    if (marker === 0xd9) return off + 2;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { off += 2; continue; }
    const len = (b[off + 2] << 8) | b[off + 3];
    if (len < 2) return -1;
    if (marker === 0xda) {
      // Start of scan: entropy data honouring FF00 stuffing and RSTn.
      // Progressive JPEGs have several scans with table segments between
      // them, so a non-RST marker resumes the segment walk there instead
      // of failing; only EOI ends the file.
      let i = off + 2 + len;
      let resumed = false;
      while (i + 1 < b.length) {
        if (b[i] === 0xff) {
          const m = b[i + 1];
          if (m === 0xd9) return i + 2;
          if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
          if (m === 0xff) { i += 1; continue; }
          off = i; resumed = true; break;
        }
        i++;
      }
      if (resumed) continue;
      return -1;
    }
    off += 2 + len;
  }
  return -1;
}

export type EmbeddedJpeg = {
  bytes: Uint8Array; offset: number; length: number;
  width?: number; height?: number;
};
/**
 * Find the largest valid embedded JPEG in a RAW file (DNG/CR3/NEF/ARW/…)
 * by scanning for JPEG SOI markers and walking each candidate to its EOI.
 * This is the camera's preview, not a developed RAW. Returns null if none.
 */
export function extractEmbeddedJpeg(input: ArrayBuffer | Uint8Array): EmbeddedJpeg | null {
  const b = toBytes(input);
  let best: EmbeddedJpeg | null = null;
  for (let i = 0; i + 3 < b.length; i++) {
    if (b[i] !== 0xff || b[i + 1] !== 0xd8 || b[i + 2] !== 0xff) continue;
    const end = jpegEnd(b, i);
    if (end <= i) continue;
    const length = end - i;
    if (length < 2048) continue; // thumbnails/icons, not a usable preview
    if (!best || length > best.length) {
      const bytes = b.slice(i, end);
      const size = parseJpegSize(bytes);
      best = { bytes, offset: i, length, width: size?.width, height: size?.height };
    }
    i = end - 1; // skip past this JPEG; nested SOIs inside it are not previews
  }
  return best;
}

const bytesToBase64 = (bytes: Uint8Array): string => {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return typeof btoa === "function" ? btoa(bin)
    : Buffer.from(bytes).toString("base64");
};
/** Largest embedded JPEG preview as a data URL, or null. */
export function extractEmbeddedJpegDataUrl(input: ArrayBuffer | Uint8Array): string | null {
  const found = extractEmbeddedJpeg(input);
  return found ? `data:image/jpeg;base64,${bytesToBase64(found.bytes)}` : null;
}

/**
 * Classify a file as RAW and report whether a usable embedded preview
 * exists. Pass the filename and, when available, the file bytes.
 */
export function detectRaw(filename: string, input?: ArrayBuffer | Uint8Array): RawInfo | null {
  const ext = (filename.split(".").pop() || "").toLowerCase();
  if (!RAW_EXTENSIONS.includes(ext as any)) return null;
  const format = ext.toUpperCase();
  const preview = input ? extractEmbeddedJpeg(input) !== null : false;
  return {
    format, preview,
    note: preview
      ? `${format} RAW: editing its embedded JPEG preview (preview-based, not a RAW decode).`
      : `${format} RAW: no embedded JPEG preview found, so there is nothing to edit here yet.`,
  };
}

/**
 * Scan a file for printable metadata strings (ASCII and UTF-16LE runs).
 * With interestingOnly (default) only strings that look like camera /
 * software / copyright metadata are returned. Capped and deduped.
 */
export function scanMetadataStrings(
  input: ArrayBuffer | Uint8Array,
  options: { minLength?: number; max?: number; interestingOnly?: boolean } = {},
): string[] {
  const b = toBytes(input);
  const min = options.minLength ?? 6, max = options.max ?? 60;
  const interesting = /canon|nikon|sony|fujifilm|fuji|leica|olympus|panasonic|apple|samsung|adobe|lightroom|photoshop|copyright|\(c\)|dng|cr3|nef|arw|iso|f\/\d|mm\b|lens|camera|make|model|software|artist|gps/i;
  const seen = new Set<string>(), out: string[] = [];
  const push = (s: string) => {
    const t = s.replace(/\s+/g, " ").trim();
    if (t.length < min || t.length > 200 || seen.has(t.toLowerCase())) return;
    if ((options.interestingOnly ?? true) && !interesting.test(t)) return;
    seen.add(t.toLowerCase()); out.push(t);
  };
  let run = "";
  for (let i = 0; i < b.length && out.length < max; i++) {
    const c = b[i];
    if (c >= 0x20 && c < 0x7f) run += String.fromCharCode(c);
    else { if (run.length >= min) push(run); run = ""; }
  }
  if (run.length >= min) push(run);
  // UTF-16LE runs (common in XMP / maker notes).
  run = "";
  for (let i = 0; i + 1 < b.length && out.length < max; i += 2) {
    const c = b[i];
    if (b[i + 1] === 0 && c >= 0x20 && c < 0x7f) run += String.fromCharCode(c);
    else { if (run.length >= min) push(run); run = ""; }
  }
  if (run.length >= min) push(run);
  return out.slice(0, max);
}

/* ================= keywords ================= */

/** Split a comma/semicolon/newline list (or pass an array) into clean, deduped keywords. */
export function normalizeKeywords(input: string | string[]): string[] {
  const parts = Array.isArray(input) ? input : input.split(/[,;\n]/);
  const seen = new Set<string>(), out: string[] = [];
  for (const part of parts) {
    const kw = String(part).trim().replace(/\s+/g, " ").slice(0, 60);
    if (kw && !seen.has(kw.toLowerCase())) { seen.add(kw.toLowerCase()); out.push(kw); }
  }
  return out.slice(0, 100);
}
export const mergeKeywords = (...lists: (string | string[])[]): string[] =>
  normalizeKeywords(lists.flatMap((l) => normalizeKeywords(l)));
export const removeKeywords = (list: string[], remove: string | string[]): string[] => {
  const drop = new Set(normalizeKeywords(remove).map((k) => k.toLowerCase()));
  return normalizeKeywords(list).filter((k) => !drop.has(k.toLowerCase()));
};
/** Keyword usage across photos, most-used first — for suggestion chips. */
export function keywordSuggestions(photos: Photo[], limit = 30): { keyword: string; count: number }[] {
  const counts = new Map<string, { keyword: string; count: number }>();
  for (const photo of photos) for (const kw of photo.keywords || []) {
    const key = kw.toLowerCase();
    const entry = counts.get(key) || { keyword: kw, count: 0 };
    entry.count++; counts.set(key, entry);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.keyword.localeCompare(b.keyword)).slice(0, limit);
}
export const photosWithKeyword = (photos: Photo[], keyword: string): Photo[] =>
  photos.filter((p) => (p.keywords || []).some((k) => k.toLowerCase() === keyword.trim().toLowerCase()));

/* ================= catalog export / import ================= */

export const CATALOG_FORMAT = "sabrina-lightroom-catalog";
export type CatalogExport = {
  format: typeof CATALOG_FORMAT;
  version: number;
  exportedAt: number;
  catalogName: string;
  library: Library;
};
export type CatalogImport = {
  library: Library;
  version: number; // version found in the file (1 = legacy bare library)
  exportedAt?: number;
  warnings: string[];
};

/**
 * Build a versioned catalog export. By default photo data URLs are kept
 * (so the file can restore this device) but smart previews are stripped;
 * pass stripPhotoData for a small metadata-only catalog.
 */
export function exportCatalog(
  library: Library,
  options: { includeSmartPreviews?: boolean; stripPhotoData?: boolean; exportedAt?: number } = {},
): CatalogExport {
  const lib = normalizeLibrary(library);
  const photos = lib.photos.map((p) => ({
    ...p,
    ...(options.includeSmartPreviews ? {} : { smartPreview: undefined }),
    ...(options.stripPhotoData && p.src.startsWith("data:") ? { src: "" } : {}),
  }));
  return {
    format: CATALOG_FORMAT, version: LIBRARY_VERSION,
    exportedAt: options.exportedAt ?? Date.now(),
    catalogName: lib.catalogName || "My Catalog",
    library: { ...lib, photos },
  };
}
export const serializeCatalog = (
  library: Library, options?: Parameters<typeof exportCatalog>[1],
): string => JSON.stringify(exportCatalog(library, options), null, 2);

export function validateCatalog(raw: unknown): { ok: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  if (!raw || typeof raw !== "object") return { ok: false, errors: ["Not a JSON object."], warnings };
  const obj = raw as Record<string, any>;
  const lib = obj.format === CATALOG_FORMAT ? obj.library : obj;
  if (obj.format !== undefined && obj.format !== CATALOG_FORMAT) {
    errors.push(`Unknown catalog format "${String(obj.format)}".`);
  }
  if (typeof obj.version === "number" && obj.version > LIBRARY_VERSION) {
    warnings.push(`Catalog version ${obj.version} is newer than this app (${LIBRARY_VERSION}); unknown fields may be dropped.`);
  }
  if (!lib || typeof lib !== "object") errors.push("Catalog has no library object.");
  else {
    if (!Array.isArray(lib.photos)) errors.push("library.photos is not an array.");
    if (!Array.isArray(lib.collections)) errors.push("library.collections is not an array.");
    if (Array.isArray(lib.photos)) {
      const bad = lib.photos.filter((p: any) => !p || typeof p !== "object" || typeof p.id !== "string").length;
      if (bad) warnings.push(`${bad} photo(s) missing an id will be given one on import.`);
      const noSrc = lib.photos.filter((p: any) => p && !p.src && !p.pathname).length;
      if (noSrc) warnings.push(`${noSrc} photo(s) have no image data (metadata-only catalog?).`);
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Parse a catalog export (or a legacy bare-library JSON) into a normalized
 * Library. Throws an Error with a plain-English message when invalid.
 */
export function parseCatalog(input: string | unknown): CatalogImport {
  let raw: unknown = input;
  if (typeof input === "string") {
    try { raw = JSON.parse(input); }
    catch { throw new Error("That file is not valid JSON, so it cannot be a catalog export."); }
  }
  const { ok, errors, warnings } = validateCatalog(raw);
  if (!ok) throw new Error(`Invalid catalog: ${errors.join(" ")}`);
  const obj = raw as Record<string, any>;
  const isWrapped = obj.format === CATALOG_FORMAT;
  const { library, warnings: normalizeWarnings } =
    normalizeLibraryWithReport(isWrapped ? obj.library : obj);
  warnings.push(...normalizeWarnings);
  if (isWrapped && typeof obj.catalogName === "string" && obj.catalogName) {
    library.catalogName = obj.catalogName.slice(0, 120);
  }
  return {
    library,
    version: typeof obj.version === "number" ? obj.version : 1,
    exportedAt: typeof obj.exportedAt === "number" ? obj.exportedAt : undefined,
    warnings,
  };
}

/** Backup metadata entry for Library.backups (the backup file itself is the catalog export). */
export function makeBackupMeta(library: Library, label = "Catalog backup", sizeBytes?: number): BackupMeta {
  const lib = normalizeLibrary(library);
  const at = Date.now();
  return {
    id: `backup-${at}`, createdAt: at, label: label.slice(0, 120),
    photoCount: lib.photos.length, collectionCount: lib.collections.length,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  };
}

/* ================= export naming templates ================= */

export type NamingTokens = {
  name: string; date?: Date | number; seq?: number; rating?: number;
  collection?: string; ext?: string;
};
/**
 * Format an export filename from a template. Tokens: {name} {date}
 * (YYYY-MM-DD) {time} (HHmm) {seq} {seq:3} (zero-padded) {rating}
 * {collection} {ext}. Unknown tokens are left as-is; the result is made
 * filename-safe. Example: formatExportName("{date}-{name}-{seq:3}", …)
 */
export function formatExportName(template: string, tokens: NamingTokens): string {
  const date = tokens.date !== undefined ? new Date(tokens.date) : new Date();
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const base = (tokens.name || "photo").replace(/\.[a-z0-9]+$/i, "");
  const out = template.replace(/\{(\w+)(?::(\d+))?\}/g, (whole, key: string, width?: string) => {
    switch (key) {
      case "name": return base;
      case "date": return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      case "time": return `${pad(date.getHours())}${pad(date.getMinutes())}`;
      case "seq": return pad(tokens.seq ?? 1, width ? Number(width) : 1);
      case "rating": return String(tokens.rating ?? 0);
      case "collection": return tokens.collection || "";
      case "ext": return (tokens.ext || "jpg").replace(/^\./, "");
      default: return whole;
    }
  });
  return out.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim() || "photo";
}
export const exportNameForPhoto = (
  photo: Photo, seq: number, template = "{name}-{seq:3}", collection?: string,
): string => formatExportName(template, {
  name: photo.name, date: photo.createdAt || Date.now(), seq,
  rating: photo.rating, collection, ext: "jpg",
});

/* ================= watermark ================= */

export type WatermarkOptions = {
  opacity?: number; // 0..1 (values > 1 are read as 0..100), default 0.55
  position?: "bottom-right" | "bottom-left" | "top-right" | "top-left" | "center";
  sizePct?: number; // font size as % of canvas width, default 2.6
  color?: string; // default white with a soft shadow
  marginPct?: number; // default 2.5
  font?: string; // font family stack
};
/** Draw a text watermark onto a canvas (or a 2d context). No-op for empty text. */
export function drawWatermark(
  target: HTMLCanvasElement | CanvasRenderingContext2D,
  text: string, options: WatermarkOptions = {},
): void {
  const label = text.trim();
  if (!label) return;
  const ctx = "getContext" in target ? target.getContext("2d") : target;
  if (!ctx) return;
  const { width: w, height: h } = ctx.canvas;
  const rawOpacity = options.opacity ?? 0.55;
  const opacity = Math.min(1, Math.max(0, rawOpacity > 1 ? rawOpacity / 100 : rawOpacity));
  const size = Math.max(10, (w * (options.sizePct ?? 2.6)) / 100);
  const margin = (w * (options.marginPct ?? 2.5)) / 100;
  const position = options.position ?? "bottom-right";
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.font = `600 ${size}px ${options.font || "system-ui, -apple-system, sans-serif"}`;
  ctx.fillStyle = options.color || "#ffffff";
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = size * 0.18;
  ctx.shadowOffsetY = size * 0.04;
  ctx.textBaseline = position.startsWith("top") ? "top" : position === "center" ? "middle" : "bottom";
  ctx.textAlign = position.endsWith("left") ? "left" : position === "center" ? "center" : "right";
  const x = position.endsWith("left") ? margin : position === "center" ? w / 2 : w - margin;
  const y = position.startsWith("top") ? margin : position === "center" ? h / 2 : h - margin;
  ctx.fillText(label, x, y, w - margin * 2);
  ctx.restore();
}

/* ================= color space (approximation) ================= */

export const COLOR_SPACE_NOTE =
  "Color-space export is a matrix approximation on sRGB values. sRGB is " +
  "identity; Display P3 / Adobe RGB values are converted with an approximate " +
  "matrix but the JPEG is not tagged with a real ICC profile, so other apps " +
  "may still display it as sRGB.";

const srgbToLinear = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const linearToSrgb = (v: number) => {
  const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055;
  return Math.min(255, Math.max(0, Math.round(s * 255)));
};
// Linear sRGB -> linear Display P3 (D65), widely published matrix.
const SRGB_TO_P3 = [0.8224621, 0.1775380, 0, 0.0331941, 0.9668058, 0, 0.0170827, 0.0723974, 0.9105199];
// sRGB -> Adobe RGB (1998) approximation (same D65 white, wider primaries).
const SRGB_TO_ADOBE = [1.08, -0.04, -0.04, -0.02, 1.04, -0.02, -0.02, -0.06, 1.08];
const applyMatrix = (m: number[], r: number, g: number, b: number): [number, number, number] => [
  m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b,
];
/** Convert one sRGB pixel (0..255) to Display P3-encoded values (approximation). */
export function srgbToDisplayP3(r: number, g: number, b: number): [number, number, number] {
  const [lr, lg, lb] = applyMatrix(SRGB_TO_P3, srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
  return [linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb)];
}
/** Convert one sRGB pixel (0..255) to Adobe RGB-encoded values (approximation). */
export function srgbToAdobeRgb(r: number, g: number, b: number): [number, number, number] {
  const [lr, lg, lb] = applyMatrix(SRGB_TO_ADOBE, srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
  return [linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb)];
}
/** In-place approximate color-space conversion of a canvas. "srgb" is identity. */
export function applyColorSpaceApprox(canvas: HTMLCanvasElement, space: ColorSpace): void {
  if (space === "srgb") return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const convert = space === "display-p3" ? srgbToDisplayP3 : srgbToAdobeRgb;
  for (let i = 0; i < d.length; i += 4) {
    const [r, g, b] = convert(d[i], d[i + 1], d[i + 2]);
    d[i] = r; d[i + 1] = g; d[i + 2] = b;
  }
  ctx.putImageData(img, 0, 0);
}

/* ================= PDF print / book builder ================= */

export type PdfPhotoInput = {
  jpegDataUrl: string; // data:image/jpeg;base64,… (e.g. from renderEdited)
  width?: number; height?: number; // px; parsed from the JPEG when omitted
  caption?: string;
};
export type PdfLayout = "single" | "book" | "grid-2" | "grid-4";
export type PdfOptions = {
  layout?: PdfLayout; // default "single"; "book" = one photo + caption per page
  pageSize?: "letter" | "a4" | { widthPt: number; heightPt: number };
  marginPt?: number; // default 36 (0.5 inch)
  title?: string; // drawn at the top of the first page
  showCaptions?: boolean; // default true when captions exist
};

/** Escape a PDF literal string: backslash/parens escaped, Latin-1
 *  characters as octal escapes (WinAnsi), anything else as "?". */
export const pdfEscape = (s: string) => [...s].map((ch) => {
  const code = ch.codePointAt(0) || 63;
  if (ch === "\\") return "\\\\";
  if (ch === "(" || ch === ")") return `\\${ch}`;
  if (code >= 0x20 && code <= 0x7e) return ch;
  if (code >= 0xa0 && code <= 0xff) return `\\${code.toString(8).padStart(3, "0")}`;
  return "?";
}).join("");
const dataUrlToBytes = (dataUrl: string): Uint8Array => {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("Expected a JPEG data URL for PDF export.");
  const b64 = dataUrl.slice(comma + 1);
  if (typeof atob === "function") {
    const bin = atob(b64);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }
  return new Uint8Array(Buffer.from(b64, "base64"));
};

/**
 * Assemble a minimal PDF 1.4 with the JPEGs embedded as-is (DCTDecode).
 * Client-side, no dependencies. Throws if an input is not a JPEG data URL.
 */
export const PDF_LIMITS = { maxPhotos: 500, maxTotalBytes: 200_000_000 } as const;
export function buildPdf(photos: PdfPhotoInput[], options: PdfOptions = {}): Uint8Array {
  if (!photos.length) throw new Error("Add at least one photo to build a PDF.");
  if (photos.length > PDF_LIMITS.maxPhotos)
    throw new Error(`Too many photos for one PDF (max ${PDF_LIMITS.maxPhotos}). Split the book.`);
  const layout = options.layout ?? "single";
  const perPage = layout === "grid-4" ? 4 : layout === "grid-2" ? 2 : 1;
  const page = options.pageSize === "a4" ? { widthPt: 595, heightPt: 842 }
    : typeof options.pageSize === "object" ? options.pageSize
    : { widthPt: 612, heightPt: 792 }; // US Letter
  const margin = options.marginPt ?? 36;
  const showCaptions = options.showCaptions ?? true;
  const enc = new TextEncoder();
  const objects: Uint8Array[] = []; // index 0 = object 1
  const addObject = (body: Uint8Array | string): number => {
    objects.push(typeof body === "string" ? enc.encode(body) : body);
    return objects.length;
  };
  const concat = (parts: (Uint8Array | string)[]): Uint8Array => {
    const chunks = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p));
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  };

  // Reserve 1 = catalog, 2 = pages, 3 = font; page objects follow.
  addObject(""); addObject(""); addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds: number[] = [];
  const groups: PdfPhotoInput[][] = [];
  for (let i = 0; i < photos.length; i += perPage) groups.push(photos.slice(i, i + perPage));

  const imageObjectByDataUrl = new Map<string, number>();
  let pdfTotalBytes = 0;
  groups.forEach((group, pageIndex) => {
    const cols = perPage === 4 ? 2 : 1;
    const rows = perPage === 1 ? 1 : 2;
    const titleH = pageIndex === 0 && options.title ? 30 : 0;
    const cellW = (page.widthPt - margin * 2 - (cols - 1) * 12) / cols;
    const cellH = (page.heightPt - margin * 2 - titleH - (rows - 1) * 12) / rows;
    const imageRefs: { name: string; id: number }[] = [];
    let content = "";
    if (titleH && options.title) {
      content += `BT /F1 18 Tf ${margin} ${page.heightPt - margin - 18} Td (${pdfEscape(options.title)}) Tj ET\n`;
    }
    group.forEach((photo, cellIndex) => {
      const jpeg = dataUrlToBytes(photo.jpegDataUrl);
      if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
        throw new Error("PDF export needs JPEG data URLs (renderEdited returns JPEG).");
      }
      const size = parseJpegSize(jpeg);
      if (!size) throw new Error("One PDF photo has no readable JPEG dimensions.");
      const iw = size.width, ih = size.height;
      const name = `Im${cellIndex}`;
      let id = imageObjectByDataUrl.get(photo.jpegDataUrl);
      if (id === undefined) {
        pdfTotalBytes += jpeg.length;
        if (pdfTotalBytes > PDF_LIMITS.maxTotalBytes)
          throw new Error("That PDF would be too large. Use fewer or smaller photos.");
        id = addObject(concat([
          `<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
          jpeg, "\nendstream",
        ]));
        imageObjectByDataUrl.set(photo.jpegDataUrl, id);
      }
      imageRefs.push({ name, id });
      const col = cellIndex % cols, row = Math.floor(cellIndex / cols);
      const captionH = showCaptions && photo.caption ? 20 : 0;
      const scale = Math.min(cellW / iw, (cellH - captionH) / ih);
      const drawW = iw * scale, drawH = ih * scale;
      const cellX = margin + col * (cellW + 12);
      const cellTop = page.heightPt - margin - titleH - row * (cellH + 12);
      const x = cellX + (cellW - drawW) / 2;
      const y = cellTop - drawH;
      content += `q ${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /${name} Do Q\n`;
      if (captionH && photo.caption) {
        const caption = photo.caption.length > 90 ? `${photo.caption.slice(0, 87)}...` : photo.caption;
        content += `BT /F1 10 Tf ${(cellX + 2).toFixed(2)} ${(y - 14).toFixed(2)} Td (${pdfEscape(caption)}) Tj ET\n`;
      }
    });
    const contentId = addObject(`<< /Length ${enc.encode(content).length} >>\nstream\n${content}endstream`);
    const xobjects = imageRefs.map((r) => `/${r.name} ${r.id} 0 R`).join(" ");
    const pageId = addObject(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.widthPt} ${page.heightPt}] ` +
      `/Resources << /XObject << ${xobjects} >> /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  });

  objects[0] = enc.encode("<< /Type /Catalog /Pages 2 0 R >>");
  objects[1] = enc.encode(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);

  const parts: Uint8Array[] = [enc.encode("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")];
  const offsets: number[] = [];
  let length = parts[0].length;
  objects.forEach((body, i) => {
    offsets.push(length);
    const chunk = concat([`${i + 1} 0 obj\n`, body, "\nendobj\n"]);
    parts.push(chunk); length += chunk.length;
  });
  const xrefAt = length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  parts.push(enc.encode(xref));
  return concat(parts);
}
/** Photo-book convenience wrapper: one captioned photo per page. */
export const buildPhotoBookPdf = (
  photos: PdfPhotoInput[], options: Omit<PdfOptions, "layout"> = {},
): Uint8Array => buildPdf(photos, { ...options, layout: "book" });
export const pdfBlob = (bytes: Uint8Array): Blob =>
  new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
    { type: "application/pdf" });

/* ================= slideshow ================= */

export type SlideshowTransition = "fade" | "slide" | "none";
export type SlideshowSettings = {
  intervalSec: number; // seconds per photo, 1..60
  transition: SlideshowTransition;
  shuffle: boolean;
  loop: boolean;
  showCaptions: boolean;
  kenBurns: boolean; // slow zoom while shown
};
export const defaultSlideshowSettings = (): SlideshowSettings => ({
  intervalSec: 4, transition: "fade", shuffle: false, loop: true,
  showCaptions: true, kenBurns: false,
});
export const normalizeSlideshowSettings = (raw: any): SlideshowSettings => {
  const d = defaultSlideshowSettings();
  if (!raw || typeof raw !== "object") return d;
  return {
    intervalSec: Math.min(60, Math.max(1, Number(raw.intervalSec) || d.intervalSec)),
    transition: ["fade", "slide", "none"].includes(raw.transition) ? raw.transition : d.transition,
    shuffle: Boolean(raw.shuffle), loop: raw.loop !== false,
    showCaptions: raw.showCaptions !== false, kenBurns: Boolean(raw.kenBurns),
  };
};
/** Playback order; shuffle is deterministic for a given seed so re-renders agree. */
export function slideshowOrder<T>(items: T[], settings: SlideshowSettings, seed = 1): T[] {
  const out = [...items];
  if (!settings.shuffle) return out;
  let s = seed >>> 0 || 1;
  const rand = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/* ================= smart previews (browser only) ================= */

/**
 * Downscale an image source to a small JPEG data URL for Photo.smartPreview.
 * Browser-only; resolves null outside the browser or on load failure.
 */
export function createSmartPreview(src: string, maxDim = 1024, quality = 0.72): Promise<string | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight, 1));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
