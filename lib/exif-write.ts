/* Minimal EXIF writer for exported JPEGs.
 *
 * Canvas re-encode drops every metadata segment, so exports used to
 * lose camera/exposure/date even though the catalog holds them.
 * This builds one APP1 "Exif\0\0" segment from the photo's stored
 * EXIF record (never serials — those are stripped at import) and
 * inserts it after the JPEG SOI, replacing any existing EXIF APP1.
 * Pure bytes in/out, unit-tested by round-tripping through
 * parseExif in lib/audit.ts. GPS is included only when the caller
 * passes it explicitly (the user's own export; publish strips it).
 */

export type ExportExif = {
  make?: string; model?: string; lensMake?: string; lensModel?: string;
  dateTimeOriginal?: string; exposureTime?: number; fNumber?: number;
  iso?: number; focalLength?: number; focalLength35mm?: number;
  artist?: string; copyright?: string;
  gps?: { lat: number; lng: number } | null;
};

type Entry = { tag: number; type: number; count: number; data: Uint8Array };

const ascii = (s: string): Uint8Array =>
  new Uint8Array([...s.slice(0, 200)].map((c) => c.charCodeAt(0) & 0x7f).concat(0));
const short = (v: number): Uint8Array => {
  const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b;
};
const long = (v: number): Uint8Array => {
  const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b;
};
const rational = (v: number): Uint8Array => {
  // Continued-fraction approximation with bounded denominator.
  let num = Math.round(v * 10000), den = 10000;
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const g = gcd(Math.abs(num), den) || 1; num /= g; den /= g;
  const b = new Uint8Array(8); const dv = new DataView(b.buffer);
  dv.setUint32(0, Math.max(0, num) >>> 0, true);
  dv.setUint32(4, den >>> 0, true);
  return b;
};
const rationals = (vals: number[]): Uint8Array => {
  const parts = vals.map(rational);
  const out = new Uint8Array(parts.length * 8);
  parts.forEach((p, i) => out.set(p, i * 8));
  return out;
};
const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8 };
const entry = (tag: number, type: number, data: Uint8Array): Entry =>
  ({ tag, type, count: data.length / TYPE_SIZE[type], data });

function buildIfd(entries: Entry[], ifdOffset: number): Uint8Array {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  const headerLen = 2 + sorted.length * 12 + 4;
  let extraLen = 0;
  for (const e of sorted) if (e.data.length > 4) extraLen += e.data.length + (e.data.length % 2);
  const out = new Uint8Array(headerLen + extraLen);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, sorted.length, true);
  let extraOff = headerLen;
  sorted.forEach((e, i) => {
    const at = 2 + i * 12;
    dv.setUint16(at, e.tag, true);
    dv.setUint16(at + 2, e.type, true);
    dv.setUint32(at + 4, e.count, true);
    if (e.data.length <= 4) out.set(e.data, at + 8);
    else {
      dv.setUint32(at + 8, ifdOffset + extraOff, true);
      out.set(e.data, extraOff);
      extraOff += e.data.length + (e.data.length % 2);
    }
  });
  dv.setUint32(2 + sorted.length * 12, 0, true); // no next IFD
  return out;
}

/** TIFF payload (after "Exif\0\0") for the given fields, or null
 *  when there is nothing worth writing. */
export function buildExifTiff(exif: ExportExif): Uint8Array | null {
  const ifd0: Entry[] = [];
  const exifIfd: Entry[] = [];
  const gpsIfd: Entry[] = [];
  if (exif.make) ifd0.push(entry(0x010f, 2, ascii(exif.make)));
  if (exif.model) ifd0.push(entry(0x0110, 2, ascii(exif.model)));
  ifd0.push(entry(0x0112, 3, short(1))); // orientation: pixels are upright
  ifd0.push(entry(0x0131, 2, ascii("Darkroom")));
  const dt = exif.dateTimeOriginal?.replace(/^(\d{4})-(\d{2})-(\d{2})/, "$1:$2:$3");
  if (dt) {
    ifd0.push(entry(0x0132, 2, ascii(dt)));
    exifIfd.push(entry(0x9003, 2, ascii(dt)));
  }
  if (exif.artist) ifd0.push(entry(0x013b, 2, ascii(exif.artist)));
  if (exif.copyright) ifd0.push(entry(0x8298, 2, ascii(exif.copyright)));
  if (exif.exposureTime) exifIfd.push(entry(0x829a, 5, rational(exif.exposureTime)));
  if (exif.fNumber) exifIfd.push(entry(0x829d, 5, rational(exif.fNumber)));
  if (exif.iso) exifIfd.push(entry(0x8827, 3, short(Math.round(exif.iso))));
  if (exif.focalLength) exifIfd.push(entry(0x920a, 5, rational(exif.focalLength)));
  if (exif.focalLength35mm)
    exifIfd.push(entry(0xa405, 3, short(Math.round(exif.focalLength35mm))));
  if (exif.lensMake) exifIfd.push(entry(0xa433, 2, ascii(exif.lensMake)));
  if (exif.lensModel) exifIfd.push(entry(0xa434, 2, ascii(exif.lensModel)));
  if (exif.gps && Number.isFinite(exif.gps.lat) && Number.isFinite(exif.gps.lng)) {
    const dms = (v: number) => {
      const a = Math.abs(v);
      const d = Math.floor(a), m = Math.floor((a - d) * 60);
      return [d, m, (a - d - m / 60) * 3600];
    };
    gpsIfd.push(entry(0x0001, 2, ascii(exif.gps.lat >= 0 ? "N" : "S")));
    gpsIfd.push(entry(0x0002, 5, rationals(dms(exif.gps.lat))));
    gpsIfd.push(entry(0x0003, 2, ascii(exif.gps.lng >= 0 ? "E" : "W")));
    gpsIfd.push(entry(0x0004, 5, rationals(dms(exif.gps.lng))));
  }
  if (!ifd0.length && !exifIfd.length) return null;

  // Layout: header(8) | IFD0 | ExifIFD | GpsIFD. Pointer entries in
  // IFD0 need the sub-IFD offsets, which depend on IFD0's size —
  // compute sizes first with placeholder pointers (same size).
  const ifd0Count = ifd0.length + (exifIfd.length ? 1 : 0) + (gpsIfd.length ? 1 : 0);
  const sizeOf = (entries: Entry[], count: number) => {
    let n = 2 + count * 12 + 4;
    for (const e of entries) if (e.data.length > 4) n += e.data.length + (e.data.length % 2);
    return n;
  };
  const ifd0Off = 8;
  const exifOff = ifd0Off + sizeOf(ifd0, ifd0Count);
  const gpsOff = exifOff + (exifIfd.length ? sizeOf(exifIfd, exifIfd.length) : 0);
  if (exifIfd.length) ifd0.push(entry(0x8769, 4, long(exifOff)));
  if (gpsIfd.length) ifd0.push(entry(0x8825, 4, long(gpsOff)));

  const parts = [
    new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0]), // II*\0, IFD0 at 8
    buildIfd(ifd0, ifd0Off),
    ...(exifIfd.length ? [buildIfd(exifIfd, exifOff)] : []),
    ...(gpsIfd.length ? [buildIfd(gpsIfd, gpsOff)] : []),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** Insert/replace the EXIF APP1 segment in JPEG bytes. Returns the
 *  input unchanged when it is not a JPEG or there is nothing to add. */
export function embedJpegExif(jpeg: Uint8Array, exif: ExportExif): Uint8Array {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  const tiff = buildExifTiff(exif);
  if (!tiff) return jpeg;
  const segLen = 2 + 6 + tiff.length;
  if (segLen > 0xffff) return jpeg;
  const seg = new Uint8Array(2 + segLen);
  seg[0] = 0xff; seg[1] = 0xe1;
  seg[2] = segLen >> 8; seg[3] = segLen & 0xff;
  seg.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4); // Exif\0\0
  seg.set(tiff, 10);
  // Drop any existing EXIF APP1 so there is exactly one.
  const chunks: Uint8Array[] = [jpeg.subarray(0, 2), seg];
  let off = 2;
  while (off + 4 <= jpeg.length && jpeg[off] === 0xff) {
    const marker = jpeg[off + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const len = (jpeg[off + 2] << 8) | jpeg[off + 3];
    if (len < 2 || off + 2 + len > jpeg.length) break;
    const isExif = marker === 0xe1
      && jpeg[off + 4] === 0x45 && jpeg[off + 5] === 0x78
      && jpeg[off + 6] === 0x69 && jpeg[off + 7] === 0x66;
    if (!isExif) chunks.push(jpeg.subarray(off, off + 2 + len));
    off += 2 + len;
  }
  chunks.push(jpeg.subarray(off));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** Map a stored Photo.exif record (+ gps) to ExportExif fields. */
export function exportExifFromPhoto(photo: any): ExportExif {
  const e = photo?.exif || {};
  const num = (v: any) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const str = (v: any) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const gps = photo?.gps && Number.isFinite(Number(photo.gps.lat))
    && Number.isFinite(Number(photo.gps.lng ?? photo.gps.lon))
    ? { lat: Number(photo.gps.lat), lng: Number(photo.gps.lng ?? photo.gps.lon) }
    : null;
  return {
    make: str(e.make), model: str(e.model),
    lensMake: str(e.lensMake), lensModel: str(e.lensModel || e.lens),
    dateTimeOriginal: str(e.dateTimeOriginal || e.dateTime),
    exposureTime: num(e.exposureTime), fNumber: num(e.fNumber),
    iso: num(e.iso), focalLength: num(e.focalLength),
    focalLength35mm: num(e.focalLength35mm),
    artist: str(photo?.creator), copyright: str(photo?.copyright),
    gps,
  };
}
