// Pure security-helper tests: node --test tests/security.test.mjs
// Imports lib/server-store.ts directly (Node type-stripping); the helpers
// under test have no Next.js/database dependency at call time.
import assert from "node:assert/strict";
import test from "node:test";
import {
  canAccessPhotoPath, emailAllowed, ifNoneMatchMatches, imageWithinLimits,
  isSameOriginRequest, isSvgBytes, makeEtag, mapBounded, parseAllowlist,
  parseThumbnailWidth, sniffImage, stripImageMetadata,
} from "../lib/server-store.ts";

/* Minimal synthetic images (headers only, dimensions declared). */
function jpeg(width, height, extraSegments = []) {
  const sof = Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  ]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xfb, 0xff, 0xd9]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...extraSegments, sof, sos]);
}
function segment(marker, payload) {
  const length = payload.length + 2;
  return Buffer.concat([
    Buffer.from([0xff, marker, (length >> 8) & 0xff, length & 0xff]), payload,
  ]);
}
function png(width, height, extraChunks = []) {
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "ascii");
    data.copy(out, 8);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), ...extraChunks.map(([t, d]) => chunk(t, d)),
    chunk("IDAT", Buffer.from([0x78, 0x9c, 0x00])), chunk("IEND", Buffer.alloc(0)),
  ]);
}
function webp(width, height, extraChunks = []) {
  const chunk = (type, data) => {
    const pad = data.length % 2;
    const out = Buffer.alloc(8 + data.length + pad);
    out.write(type, 0, "ascii");
    out.writeUInt32LE(data.length, 4);
    data.copy(out, 8);
    return out;
  };
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x0c; // EXIF + XMP flags set
  vp8x.writeUIntLE(width - 1, 4, 3);
  vp8x.writeUIntLE(height - 1, 7, 3);
  const body = Buffer.concat([
    chunk("VP8X", vp8x), ...extraChunks.map(([t, d]) => chunk(t, d)),
  ]);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, "ascii");
  return Buffer.concat([header, body]);
}

test("sniffImage identifies formats by magic bytes, not declared type", () => {
  assert.equal(sniffImage(jpeg(800, 600)).contentType, "image/jpeg");
  assert.deepEqual(
    (({ width, height }) => [width, height])(sniffImage(png(1024, 768))), [1024, 768]);
  assert.equal(sniffImage(webp(640, 480)).contentType, "image/webp");
  assert.equal(sniffImage(Buffer.from("not an image at all")), null);
  assert.equal(sniffImage(Buffer.alloc(0)), null);
});

test("SVG is rejected even with an image-looking name", () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.equal(isSvgBytes(svg), true);
  assert.equal(sniffImage(svg), null);
  const xmlSvg = Buffer.from('<?xml version="1.0"?>\n<svg></svg>');
  assert.equal(sniffImage(xmlSvg), null);
});

test("pixel bombs are outside limits", () => {
  const bomb = sniffImage(png(20000, 20000));
  assert.equal(imageWithinLimits(bomb), false);
  assert.equal(imageWithinLimits(sniffImage(jpeg(6000, 4000))), true);
  assert.equal(imageWithinLimits(sniffImage(jpeg(3000, 2000)), 1_000_000), false);
});

test("stripImageMetadata removes EXIF/GPS/XMP from JPEG", () => {
  const exif = segment(0xe1, Buffer.from("Exif\0\0GPSDATA-here"));
  const xmp = segment(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x/>"));
  const comment = segment(0xfe, Buffer.from("secret comment"));
  const icc = segment(0xe2, Buffer.from("ICC_PROFILE\0keep-me"));
  const stripped = stripImageMetadata(jpeg(100, 100, [exif, xmp, comment, icc]), "image/jpeg");
  assert.equal(stripped.includes("GPSDATA"), false);
  assert.equal(stripped.includes("adobe.com"), false);
  assert.equal(stripped.includes("secret comment"), false);
  assert.equal(stripped.includes("keep-me"), true);
  assert.equal(sniffImage(stripped).width, 100);
});

test("stripImageMetadata removes eXIf/text chunks from PNG", () => {
  const source = png(50, 50, [
    ["eXIf", Buffer.from("GPSDATA")],
    ["tEXt", Buffer.from("Comment\0secret")],
  ]);
  const stripped = stripImageMetadata(source, "image/png");
  assert.equal(stripped.includes("GPSDATA"), false);
  assert.equal(stripped.includes("secret"), false);
  assert.equal(sniffImage(stripped).height, 50);
});

test("stripImageMetadata removes EXIF/XMP chunks and flags from WebP", () => {
  const source = webp(50, 50, [
    ["EXIF", Buffer.from("GPSDATA")],
    ["XMP ", Buffer.from("<x:xmpmeta/>")],
  ]);
  const stripped = stripImageMetadata(source, "image/webp");
  assert.equal(stripped.includes("GPSDATA"), false);
  assert.equal(stripped.includes("xmpmeta"), false);
  assert.equal(stripped[20] & 0x0c, 0); // VP8X feature flags cleared
  assert.equal(sniffImage(stripped).width, 50);
});

test("allowlist matches emails and domains only", () => {
  const list = parseAllowlist("Sabrina@Example.com, @team.example *@other.example");
  assert.equal(emailAllowed("sabrina@example.com", list), true);
  assert.equal(emailAllowed("anyone@team.example", list), true);
  assert.equal(emailAllowed("anyone@other.example", list), true);
  assert.equal(emailAllowed("anyone@evil.example", list), false);
  assert.equal(emailAllowed("anyone@example.com", []), true);
});

test("photo paths are owner-scoped and traversal-proof", () => {
  const owner = { id: "u1", isOwner: true };
  const guest = { id: "u2", isOwner: false };
  assert.equal(canAccessPhotoPath(guest, "lightroom/users/u2/a.jpg"), true);
  assert.equal(canAccessPhotoPath(guest, "lightroom/users/u1/a.jpg"), false);
  assert.equal(canAccessPhotoPath(guest, "lightroom/legacy.jpg"), false);
  assert.equal(canAccessPhotoPath(owner, "lightroom/legacy.jpg"), true);
  assert.equal(canAccessPhotoPath(owner, "lightroom/../secret"), false);
  assert.equal(canAccessPhotoPath(owner, "other/a.jpg"), false);
});

test("same-origin check rejects cross-site mutations", () => {
  const req = (headers) => ({
    url: "https://photo-darkroom.vercel.app/api/library",
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  });
  assert.equal(isSameOriginRequest(req({
    host: "photo-darkroom.vercel.app", origin: "https://photo-darkroom.vercel.app",
  })), true);
  assert.equal(isSameOriginRequest(req({
    host: "photo-darkroom.vercel.app", origin: "https://evil.example",
  })), false);
  assert.equal(isSameOriginRequest(req({
    host: "photo-darkroom.vercel.app", "sec-fetch-site": "cross-site",
  })), false);
  assert.equal(isSameOriginRequest(req({ host: "photo-darkroom.vercel.app" })), true);
});

test("etag and thumbnail helpers", () => {
  const etag = makeEtag("lightroom/users/u1/a.jpg");
  assert.equal(ifNoneMatchMatches(etag, etag), true);
  assert.equal(ifNoneMatchMatches(`W/${etag}`, etag), true);
  assert.equal(ifNoneMatchMatches('"other"', etag), false);
  assert.equal(parseThumbnailWidth("640"), 640);
  assert.equal(parseThumbnailWidth("1"), 640);
  assert.equal(parseThumbnailWidth("9999"), null);
  assert.equal(parseThumbnailWidth(null), null);
});

test("mapBounded caps concurrency and reports partial results", async () => {
  let active = 0, peak = 0;
  const results = await mapBounded([1, 2, 3, 4, 5, 6], 2, async (n) => {
    active += 1; peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return n * 2;
  });
  assert.deepEqual(results, [2, 4, 6, 8, 10, 12]);
  assert.equal(peak, 2);

  await assert.rejects(
    mapBounded([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error("boom");
      return n;
    }),
    (error) => {
      assert.deepEqual(error.results.filter(Boolean), [1, 3]);
      return true;
    });
});
