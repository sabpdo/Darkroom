/* Magic-byte identification for retained originals.
 *
 * Client-direct Blob uploads never pass their bytes through this
 * server, so the extension and declared content type are untrusted.
 * After an upload lands, the server range-reads the first bytes from
 * the private store and checks them against the claimed extension
 * with this table before the original is recorded as retained.
 * Anything that does not match is deleted, never served.
 *
 * Most RAW formats are TIFF containers (CR2, DNG, NEF, ARW, PEF,
 * SRW, IIQ, 3FR, ORF, RW2 variants); CR3 is ISO-BMFF, RAF has its
 * own header, X3F starts with FOVb. This is a container check, not
 * a full decode: it stops arbitrary-file storage under a photo
 * extension, which is the abuse that matters for a private store
 * whose contents are only ever served back to their owner as an
 * attachment / re-decoded in their own browser. */

const ascii = (b: Uint8Array, offset: number, length: number) =>
  String.fromCharCode(...b.subarray(offset, offset + length));

const startsWith = (b: Uint8Array, bytes: number[]) =>
  bytes.every((v, i) => b[i] === v);

const isTiff = (b: Uint8Array) =>
  (startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || // II*\0 little-endian
    startsWith(b, [0x4d, 0x4d, 0x00, 0x2a]) || // MM\0* big-endian
    startsWith(b, [0x49, 0x49, 0x52, 0x4f]) || // IIRO Olympus ORF
    startsWith(b, [0x49, 0x49, 0x55, 0x00])); // IIU\0 Panasonic RW2

const ftypBrands = (b: Uint8Array): string[] => {
  if (b.length < 16 || ascii(b, 4, 4) !== "ftyp") return [];
  const size = (b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3];
  const end = Math.min(b.length, size > 8 ? size : 32);
  const brands: string[] = [];
  for (let i = 8; i + 4 <= end; i += 4) brands.push(ascii(b, i, 4));
  return brands;
};

const TIFF_RAW = new Set([
  "dng", "cr2", "nef", "arw", "orf", "rw2", "pef", "srw", "iiq", "3fr",
]);

/** Extensions a retained original may carry. */
export const ORIGINAL_EXTENSIONS = new Set([
  ...TIFF_RAW, "cr3", "raf", "x3f",
  "heic", "heif", "tif", "tiff", "bmp", "jpg", "jpeg", "png", "webp", "avif",
]);

export const originalExtension = (pathname: string): string =>
  (pathname.split(".").pop() || "").toLowerCase();

/** Safe retained-original filename: camera names like "IMG..CR2" or
 *  "..photo.cr2" must not produce a ".." pathname the server rejects
 *  (or anything path-like). Collapses dot runs, strips leading
 *  dots/dashes, keeps the final extension, caps length. */
export function safeOriginalFilename(name: string): string {
  const cleaned = String(name || "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.-]+/, "")
    .replace(/-+$/, "");
  const ext = originalExtension(cleaned);
  const stem = (ext && cleaned.length > ext.length + 1
    ? cleaned.slice(0, -(ext.length + 1)) : cleaned)
    .replace(/^[.-]+|[.-]+$/g, "").slice(-72) || "original";
  return ext && ORIGINAL_EXTENSIONS.has(ext) ? `${stem}.${ext}` : stem;
}

/**
 * True when the head bytes match the container the extension claims.
 * `head` should be at least the first 64 bytes (more is fine).
 */
export function originalBytesMatchExtension(
  head: Uint8Array, extension: string,
): boolean {
  const ext = extension.toLowerCase();
  if (!ORIGINAL_EXTENSIONS.has(ext) || head.length < 12) return false;
  if (TIFF_RAW.has(ext) || ext === "tif" || ext === "tiff") return isTiff(head);
  switch (ext) {
    case "cr3":
      return ftypBrands(head).some((brand) => brand.startsWith("crx"));
    case "raf":
      return ascii(head, 0, 15) === "FUJIFILMCCD-RAW";
    case "x3f":
      return ascii(head, 0, 4) === "FOVb";
    case "heic":
    case "heif":
      return ftypBrands(head).some((brand) =>
        ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "mif2", "msf1"]
          .includes(brand));
    case "avif":
      return ftypBrands(head).some((brand) => brand === "avif" || brand === "avis");
    case "bmp":
      return ascii(head, 0, 2) === "BM";
    case "jpg":
    case "jpeg":
      return startsWith(head, [0xff, 0xd8, 0xff]);
    case "png":
      return startsWith(head, [137, 80, 78, 71, 13, 10, 26, 10]);
    case "webp":
      return ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 4) === "WEBP";
    default:
      return false;
  }
}

/** Retained-original size cap; decode cap matches (lib/rawdecode.ts). */
export const MAX_ORIGINAL_BYTES = 150_000_000;
