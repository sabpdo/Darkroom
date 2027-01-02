import test from "node:test";
import assert from "node:assert/strict";
import { embedJpegExif, exportExifFromPhoto } from "../lib/exif-write.ts";
import { parseExif } from "../lib/audit.ts";
import { mergeLibraries, computeDelta, applyDelta } from "../lib/library-delta.ts";
import { MAX_RAW_BYTES } from "../lib/rawdecode.ts";
import { MAX_ORIGINAL_BYTES } from "../lib/original-format.ts";

// Minimal JPEG: SOI + APP0 + SOS-ish tail (parser stops at SOS).
const jpeg = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00,
  0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xfb,
  0xff, 0xd9,
]);

test("export EXIF round-trips through parseExif", () => {
  const out = embedJpegExif(jpeg, {
    make: "Canon", model: "Canon EOS R5", lensModel: "RF24-70mm F2.8",
    dateTimeOriginal: "2026:12:24 10:30:00", exposureTime: 1 / 250,
    fNumber: 2.8, iso: 400, focalLength: 35, focalLength35mm: 35,
    gps: { lat: 40.7128, lng: -74.006 },
  });
  const parsed = parseExif(out);
  assert.equal(parsed.make, "Canon");
  assert.equal(parsed.model, "Canon EOS R5");
  assert.equal(parsed.lensModel, "RF24-70mm F2.8");
  assert.equal(parsed.dateTimeOriginal, "2026:12:24 10:30:00");
  assert.ok(Math.abs(parsed.exposureTime - 1 / 250) < 0.0001);
  assert.ok(Math.abs(parsed.fNumber - 2.8) < 0.01);
  assert.equal(parsed.iso, 400);
  assert.ok(Math.abs(parsed.focalLength - 35) < 0.01);
  assert.ok(Math.abs(parsed.gps.lat - 40.7128) < 0.001);
  assert.ok(Math.abs(parsed.gps.lng + 74.006) < 0.001);
  // Exactly one EXIF APP1 even when re-embedding.
  const again = embedJpegExif(out, { make: "Nikon" });
  const text = Buffer.from(again).toString("latin1");
  assert.equal(text.split("Exif\0\0").length - 1, 1);
  assert.equal(parseExif(again).make, "Nikon");
});

test("exportExifFromPhoto maps stored record and gps", () => {
  const exif = exportExifFromPhoto({
    exif: { make: "SONY", model: "ILCE-7M4", iso: 800, fNumber: 4 },
    gps: { lat: 1, lng: 2 }, creator: "Sabrina Do",
  });
  assert.equal(exif.make, "SONY");
  assert.equal(exif.iso, 800);
  assert.deepEqual(exif.gps, { lat: 1, lng: 2 });
  assert.equal(exif.artist, "Sabrina Do");
});

test("CR3 uuid TIFF payload EXIF is parsed", () => {
  const withExif = embedJpegExif(jpeg, { make: "Canon", model: "EOS R6", iso: 200 });
  // Extract the TIFF payload from the APP1 we just built.
  const tiffStart = 2 + 4 + 6;
  const segLen = (withExif[4] << 8) | withExif[5];
  const tiff = withExif.subarray(tiffStart, 2 + 2 + segLen);
  // Wrap: ftyp box + uuid box containing the TIFF payload.
  const box = (type, payload) => {
    const b = new Uint8Array(8 + payload.length);
    new DataView(b.buffer).setUint32(0, b.length);
    b.set([...type].map((c) => c.charCodeAt(0)), 4);
    b.set(payload, 8);
    return b;
  };
  const ftyp = box("ftyp", new Uint8Array([... "crx "].map((c) => c.charCodeAt(0))));
  const uuid = box("uuid", new Uint8Array([...new Uint8Array(16), ...tiff]));
  const cr3 = new Uint8Array(ftyp.length + uuid.length);
  cr3.set(ftyp); cr3.set(uuid, ftyp.length);
  const parsed = parseExif(cr3);
  assert.equal(parsed.make, "Canon");
  assert.equal(parsed.model, "EOS R6");
  assert.equal(parsed.iso, 200);
});

test("retention cap and decode cap agree", () => {
  assert.equal(MAX_RAW_BYTES, MAX_ORIGINAL_BYTES);
});

test("mergeLibraries is pure/client-usable and delta round-trips", () => {
  const base = { catalogName: "A", photos: [{ id: "1", name: "one" }, { id: "2", name: "two" }],
    collections: [], presets: [], publishQueue: [], coverCrops: [],
    sharedAlbums: [], backups: [], trash: [] };
  const current = { ...base, photos: [{ id: "1", name: "one" }, { id: "2", name: "two" }, { id: "3", name: "three" }] };
  const incoming = { ...base, photos: [{ id: "1", name: "ONE" }, { id: "2", name: "two" }] };
  const { library, conflicts } = mergeLibraries(base, current, incoming);
  assert.deepEqual(library.photos.map((p) => p.id).sort(), ["1", "2", "3"]);
  assert.equal(library.photos.find((p) => p.id === "1").name, "ONE");
  assert.deepEqual(conflicts, []);
  const delta = computeDelta(current, library, 7);
  const applied = applyDelta(current, delta);
  assert.deepEqual(applied.photos.map((p) => p.name).sort(), ["ONE", "three", "two"]);
});
