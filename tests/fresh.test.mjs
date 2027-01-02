// Fresh-audit helper tests: ZIP writer, library delta saves, thumbnail
// URLs, preview cache keys, trash/original normalization.
// Run: node --test tests/fresh.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { buildZip, crc32, uniqueZipNames } from "../lib/zip.ts";
import {
  applyDelta, computeDelta, deltaIsEmpty, stripForWire,
} from "../lib/library-delta.ts";
import { emptyLibrary, normalizeLibrary } from "../lib/types.ts";

test("zip: store entries, central directory, crc", async () => {
  const enc = new TextEncoder();
  assert.equal(crc32(enc.encode("123456789")), 0xcbf43926);
  const blob = buildZip([
    { name: "a.jpg", data: enc.encode("hello") },
    { name: "a.jpg", data: enc.encode("world!") },
    { name: "../evil/b.jpg", data: enc.encode("x") },
  ], new Date(2027, 0, 1));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50); // local header
  // End of central directory is the last 22 bytes, 3 entries.
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  assert.equal(view.getUint16(end + 10, true), 3);
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes("a.jpg") && text.includes("a (2).jpg"));
  assert.ok(!text.includes("../evil"));
  assert.deepEqual(uniqueZipNames(["x.jpg", "X.jpg"]), ["x.jpg", "X (2).jpg"]);
});

const photo = (id, extra = {}) => ({
  id, name: id, caption: "", src: `/api/photo?path=lightroom%2F${id}.jpg`,
  pathname: `lightroom/${id}.jpg`, rating: 0, flag: "none",
  edits: {}, memberships: [], sort: 0, createdAt: 0, ...extra,
});

test("delta: only changed items travel; apply reproduces next", () => {
  const base = normalizeLibrary({ ...emptyLibrary(),
    photos: [photo("a"), photo("b"), photo("c")] });
  const next = normalizeLibrary({ ...base,
    photos: [photo("a"), photo("b", { rating: 5 }), photo("d")],
    trash: [photo("c", { deletedAt: 123 })] });
  const delta = computeDelta(base, next, 7);
  assert.equal(delta.baseVersion, 7);
  assert.deepEqual(delta.sections.photos.upsert.map((p) => p.id).sort(), ["b", "d"]);
  assert.deepEqual(delta.sections.photos.remove, ["c"]);
  assert.deepEqual(delta.sections.trash.upsert.map((p) => p.id), ["c"]);
  const applied = applyDelta(base, delta);
  assert.deepEqual(applied.photos.map((p) => p.id), next.photos.map((p) => p.id));
  assert.equal(applied.photos[1].rating, 5);
  assert.equal(applied.trash[0].deletedAt, 123);
  assert.ok(deltaIsEmpty(computeDelta(base, base, 7)));
});

test("delta: wire strip drops smart previews and data-url srcs with pathname", () => {
  const lib = normalizeLibrary({ ...emptyLibrary(), photos: [
    photo("a", { src: "data:image/jpeg;base64,AAAA", smartPreview: "data:image/jpeg;base64,BBBB" }),
  ] });
  const wire = stripForWire(lib);
  assert.equal(wire.photos[0].smartPreview, undefined);
  assert.ok(wire.photos[0].src.startsWith("/api/photo?path="));
});

test("normalize: trash, original, content hash survive; junk dropped", () => {
  const lib = normalizeLibrary({ ...emptyLibrary(),
    photos: [photo("a", { contentHash: "A".repeat(64),
      originalPathname: "lightroom/originals/x.cr2",
      originalName: "x.cr2", originalBytes: 12345 })],
    trash: [photo("t", { deletedAt: 999 })] });
  assert.equal(lib.photos[0].contentHash, "a".repeat(64));
  assert.equal(lib.photos[0].originalPathname, "lightroom/originals/x.cr2");
  assert.equal(lib.trash[0].id, "t");
  const junk = normalizeLibrary({ ...emptyLibrary(),
    photos: [photo("a", { contentHash: "not-a-hash" })] });
  assert.equal(junk.photos[0].contentHash, undefined);
});

test("comments default author is not a hardcoded person", () => {
  const lib = normalizeLibrary({ ...emptyLibrary(),
    photos: [photo("a", { comments: [{ id: "c1", text: "hi", at: 1 }] })] });
  assert.equal(lib.photos[0].comments[0].author, "You");
});

import { previewCacheKey, thumbSrc } from "../lib/preview.ts";
test("thumbSrc: grid/filmstrip use derivatives, large/data keep original", () => {
  const src = "/api/photo?path=lightroom%2Fa.jpg";
  assert.equal(thumbSrc(src, 360), `${src}&w=320`);
  assert.equal(thumbSrc(src, 720), `${src}&w=640`);
  assert.equal(thumbSrc(src, 1024), `${src}&w=1024`);
  assert.equal(thumbSrc(src, 1600), src);
  assert.equal(thumbSrc("data:image/jpeg;base64,AAAA", 360),
    "data:image/jpeg;base64,AAAA");
});
test("previewCacheKey: content hash/pathname identity, no sample collision", () => {
  const a = { id: "p1", contentHash: "a".repeat(64) };
  const b = { id: "p1", contentHash: "b".repeat(64) };
  assert.notEqual(previewCacheKey(a, "x", 720, "{}"),
    previewCacheKey(b, "x", 720, "{}"));
  const c = { id: "p1", pathname: "lightroom/uuid-a.jpg" };
  const d = { id: "p1", pathname: "lightroom/uuid-b.jpg" };
  assert.notEqual(previewCacheKey(c, "x", 720, "{}"),
    previewCacheKey(d, "x", 720, "{}"));
});
