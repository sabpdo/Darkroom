/* Minimal store-only ZIP writer for batch export: one download instead
 * of N browser downloads. Photos are already compressed (JPEG/PNG/WebP),
 * so entries are stored uncompressed — no deflate dependency, no quality
 * change. Pure and unit-tested (tests/fresh.test.mjs). */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++)
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export type ZipEntry = { name: string; data: Uint8Array };
/** ZIP32 limits enforced explicitly: no ZIP64, so oversized batches
 *  fail with a clear message instead of producing a corrupt archive.
 *  Callers chunk large exports into multiple ZIPs below these caps. */
export const ZIP_LIMITS = {
  maxEntries: 10_000,
  maxEntryBytes: 0x7fffffff,
  maxTotalBytes: 500_000_000,
  maxNameBytes: 512,
} as const;

/** Make entry names unique and path-safe (no directories, no traversal). */
export function uniqueZipNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((raw) => {
    let clean = raw.replace(/[\\/]+/g, "-").replace(/^\.+/, "").trim() || "photo";
    // Cap name length in bytes, preserving the extension.
    const enc = new TextEncoder();
    if (enc.encode(clean).length > ZIP_LIMITS.maxNameBytes) {
      const dot = clean.lastIndexOf(".");
      const ext = dot > 0 ? clean.slice(dot) : "";
      let base = dot > 0 ? clean.slice(0, dot) : clean;
      while (base && enc.encode(base + ext).length > ZIP_LIMITS.maxNameBytes)
        base = base.slice(0, -1);
      clean = (base || "photo") + ext;
    }
    const count = (seen.get(clean.toLowerCase()) || 0) + 1;
    seen.set(clean.toLowerCase(), count);
    if (count === 1) return clean;
    const dot = clean.lastIndexOf(".");
    return dot > 0 ? `${clean.slice(0, dot)} (${count})${clean.slice(dot)}`
      : `${clean} (${count})`;
  });
}

export function buildZip(entries: ZipEntry[], now = new Date()): Blob {
  if (!entries.length) throw new Error("Nothing to put in the ZIP.");
  if (entries.length > ZIP_LIMITS.maxEntries)
    throw new Error(`Too many files for one ZIP (max ${ZIP_LIMITS.maxEntries}). Export in smaller batches.`);
  const totalBytes = entries.reduce((n, e) => n + e.data.length, 0);
  if (totalBytes > ZIP_LIMITS.maxTotalBytes)
    throw new Error("That export is too large for one ZIP. Export in smaller batches.");
  for (const entry of entries)
    if (entry.data.length > ZIP_LIMITS.maxEntryBytes)
      throw new Error("One exported file is too large for a ZIP archive.");
  const encoder = new TextEncoder();
  const names = uniqueZipNames(entries.map((e) => e.name));
  // DOS date/time (2-second resolution, clamped to the ZIP epoch).
  const year = Math.min(2107, Math.max(1980, now.getFullYear()));
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5)
    | Math.floor(now.getSeconds() / 2);
  const dosDate = ((year - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts: BlobPart[] = [];
  const central: BlobPart[] = [];
  let offset = 0;
  entries.forEach((entry, i) => {
    const nameBytes = encoder.encode(names[i]);
    const crc = crc32(entry.data);
    const size = entry.data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // store
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, nameBytes as BlobPart, entry.data as BlobPart);

    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, 0, true);
    dir.setUint16(12, dosTime, true);
    dir.setUint16(14, dosDate, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, size, true);
    dir.setUint32(24, size, true);
    dir.setUint16(28, nameBytes.length, true);
    dir.setUint32(42, offset, true);
    central.push(dir.buffer, nameBytes as BlobPart);
    offset += 30 + nameBytes.length + size;
  });
  const centralSize = central.reduce(
    (n, part) => n + (part instanceof ArrayBuffer ? part.byteLength
      : (part as Uint8Array).length), 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
}
