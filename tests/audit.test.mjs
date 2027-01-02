// Audit-fix regression tests (latest audit 1-54).
import assert from "node:assert/strict";
import test from "node:test";
import {
  clientIp, isSameOriginRequest, readJsonBody, sniffImage,
  stripImageMetadata,
} from "../lib/server-store.ts";
import { EXIF_DENY_KEY, pruneHistory, pruneSnapshots } from "../lib/types.ts";
import { validateDelta } from "../lib/library-delta.ts";
import { buildZip, uniqueZipNames, ZIP_LIMITS } from "../lib/zip.ts";
import { insertJpegIcc, insertPngIcc } from "../lib/image-core.ts";
import { isRawFilename, RAW_ACCEPT, RAW_EXTENSIONS } from "../lib/raw-formats.ts";

const headers = (map) => ({ get: (n) => map[n.toLowerCase()] ?? null });

test("clientIp uses last forwarded hop, platform header first", () => {
  assert.equal(clientIp({ headers: headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" }) }), "2.2.2.2");
  assert.equal(clientIp({ headers: headers({
    "x-vercel-forwarded-for": "3.3.3.3", "x-forwarded-for": "1.1.1.1" }) }), "3.3.3.3");
});

test("CSRF: same-site rejected, spoofed forwarded-host ignored", () => {
  assert.equal(isSameOriginRequest({
    url: "https://photo-darkroom.vercel.app/api/library",
    headers: headers({ "sec-fetch-site": "same-site" }) }), false);
  assert.equal(isSameOriginRequest({
    url: "https://photo-darkroom.vercel.app/api/library",
    headers: headers({ origin: "https://evil.example",
      "x-forwarded-host": "evil.example" }) }), false);
  assert.equal(isSameOriginRequest({
    url: "https://photo-darkroom.vercel.app/api/library",
    headers: headers({ origin: "https://photo-darkroom.vercel.app" }) }), true);
});

test("readJsonBody caps chunked undeclared bodies", async () => {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('{"a":"'));
      c.enqueue(new TextEncoder().encode("x".repeat(5000)));
      c.enqueue(new TextEncoder().encode('"}'));
      c.close();
    },
  });
  const req = new Request("https://x.example/api", {
    method: "POST", body: stream, duplex: "half" });
  assert.deepEqual(await readJsonBody(req, 1024), { error: "too-large" });
});

function jpeg(extra = []) {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0, 16, 0, 16, 0x03,
    0x01, 0x22, 0, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0, 0, 0x3f, 0,
    0xfb, 0xff, 0x00, 0x11, 0xff, 0xd9]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...extra, sof, sos]);
}
const seg = (marker, payload) => Buffer.concat([
  Buffer.from([0xff, marker, 0, payload.length + 2]), payload]);

test("sniffing rejects trailing polyglot data", () => {
  assert.ok(sniffImage(jpeg()));
  assert.equal(sniffImage(Buffer.concat([jpeg(), Buffer.from("<script>")])), null);
});

test("JPEG strip drops APPn metadata, keeps ICC", () => {
  const out = stripImageMetadata(jpeg([
    seg(0xe1, Buffer.from("Exif\0\0secret")),
    seg(0xe2, Buffer.from("ICC_PROFILE\0\x01\x01profile")),
    seg(0xfe, Buffer.from("comment")),
  ]), "image/jpeg");
  assert.ok(!out.includes("secret"));
  assert.ok(!out.includes("comment"));
  assert.ok(out.includes("ICC_PROFILE"));
});

test("history/snapshot byte pruning keeps floor and current", () => {
  const big = "x".repeat(600_000);
  const history = Array.from({ length: 6 }, (_, i) => ({ label: `${i}${big}` }));
  const pruned = pruneHistory(history, 2, true);
  assert.ok(pruned.dropped > 0);
  assert.ok(pruned.history[0].label.startsWith("0"));
  assert.ok(pruned.history.some((h) => h.label.startsWith("2")));
  const snaps = pruneSnapshots(Array.from({ length: 5 },
    (_, i) => ({ id: `${i}`, name: big })));
  assert.ok(snaps.length < 5);
  assert.equal(snaps[snaps.length - 1].id, "4");
});

test("EXIF deny-list covers serials and GPS duplicates", () => {
  for (const k of ["bodySerialNumber", "gpsLat", "XMLPacket", "makerNote",
    "imageUniqueID", "latitude"]) assert.ok(EXIF_DENY_KEY.test(k), k);
  assert.ok(!EXIF_DENY_KEY.test("iso"));
});

test("delta validation rejects malformed sections and dup keys", () => {
  assert.equal(validateDelta({ baseVersion: 1, sections: {} }), "");
  assert.ok(validateDelta({ baseVersion: 1, sections: { evil: {} } }));
  assert.ok(validateDelta({ baseVersion: 1, sections: {
    photos: { upsert: [{ id: "a" }, { id: "a" }] } } }));
  assert.ok(validateDelta({ baseVersion: 1, catalogName: "x".repeat(121),
    sections: {} }));
});

test("ZIP limits, empty archive, name truncation", () => {
  assert.throws(() => buildZip([]));
  const [name] = uniqueZipNames([`${"a".repeat(600)}.jpg`]);
  assert.ok(new TextEncoder().encode(name).length <= ZIP_LIMITS.maxNameBytes);
  assert.ok(name.endsWith(".jpg"));
});

test("ICC insertion dedupes existing profiles", () => {
  const profile = new Uint8Array([1, 2, 3, 4]);
  const once = insertJpegIcc(new Uint8Array(jpeg()), profile);
  const twice = insertJpegIcc(once, profile);
  const count = Buffer.from(twice).toString("latin1").split("ICC_PROFILE").length - 1;
  assert.equal(count, 1);
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); out.write(type, 4, "ascii");
    data.copy(out, 8); return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", Buffer.from([1])), chunk("IEND", Buffer.alloc(0))]);
  const p1 = insertPngIcc(new Uint8Array(png), profile);
  const p2 = insertPngIcc(p1, profile);
  assert.equal(Buffer.from(p2).toString("latin1").split("iCCP").length - 1, 1);
});

test("central RAW list covers all supported formats", () => {
  for (const ext of ["cr2", "cr3", "nef", "arw", "dng", "pef", "srw", "x3f",
    "iiq", "3fr"]) {
    assert.ok(RAW_EXTENSIONS.includes(ext), ext);
    assert.ok(isRawFilename(`IMG.${ext.toUpperCase()}`), ext);
    assert.ok(RAW_ACCEPT.includes(`.${ext}`), ext);
  }
  assert.ok(!isRawFilename("photo.jpg"));
});
