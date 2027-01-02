// Retained-original magic-byte sniffing tests.
// Run: node --test tests/original.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import {
  originalBytesMatchExtension, originalExtension,
} from "../lib/original-format.ts";

const bytes = (...parts) => {
  const out = [];
  for (const part of parts) {
    if (typeof part === "string") out.push(...new TextEncoder().encode(part));
    else out.push(...part);
  }
  while (out.length < 64) out.push(0);
  return new Uint8Array(out.slice(0, 64));
};
const ftyp = (brand) => bytes([0, 0, 0, 24], "ftyp", brand, [0, 0, 0, 0], brand);

test("original sniff: TIFF-container RAW formats", () => {
  const tiffLE = bytes([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]);
  const tiffBE = bytes([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]);
  for (const ext of ["cr2", "dng", "nef", "arw", "pef", "srw", "iiq", "3fr", "tif", "tiff"]) {
    assert.equal(originalBytesMatchExtension(tiffLE, ext), true, ext);
    assert.equal(originalBytesMatchExtension(tiffBE, ext), true, ext);
  }
  assert.equal(originalBytesMatchExtension(bytes([0x49, 0x49, 0x52, 0x4f]), "orf"), true);
  assert.equal(originalBytesMatchExtension(bytes([0x49, 0x49, 0x55, 0x00]), "rw2"), true);
});

test("original sniff: CR3, RAF, X3F, HEIC, AVIF containers", () => {
  assert.equal(originalBytesMatchExtension(ftyp("crx "), "cr3"), true);
  assert.equal(originalBytesMatchExtension(bytes("FUJIFILMCCD-RAW "), "raf"), true);
  assert.equal(originalBytesMatchExtension(bytes("FOVb"), "x3f"), true);
  assert.equal(originalBytesMatchExtension(ftyp("heic"), "heic"), true);
  assert.equal(originalBytesMatchExtension(ftyp("mif1"), "heif"), true);
  assert.equal(originalBytesMatchExtension(ftyp("avif"), "avif"), true);
});

test("original sniff: raster formats", () => {
  assert.equal(originalBytesMatchExtension(bytes([0xff, 0xd8, 0xff, 0xe0]), "jpg"), true);
  assert.equal(originalBytesMatchExtension(bytes([137, 80, 78, 71, 13, 10, 26, 10]), "png"), true);
  assert.equal(originalBytesMatchExtension(bytes("RIFF", [0, 0, 0, 0], "WEBP"), "webp"), true);
  assert.equal(originalBytesMatchExtension(bytes("BM"), "bmp"), true);
});

test("original sniff: mismatches and junk are rejected", () => {
  const jpeg = bytes([0xff, 0xd8, 0xff, 0xe0]);
  assert.equal(originalBytesMatchExtension(jpeg, "cr2"), false);
  assert.equal(originalBytesMatchExtension(bytes("MZ"), "jpg"), false);
  assert.equal(originalBytesMatchExtension(bytes("<svg xmlns="), "png"), false);
  assert.equal(originalBytesMatchExtension(ftyp("heic"), "cr3"), false);
  assert.equal(originalBytesMatchExtension(ftyp("crx "), "heic"), false);
  assert.equal(originalBytesMatchExtension(new Uint8Array(4), "cr2"), false);
  assert.equal(originalBytesMatchExtension(jpeg, "exe"), false);
  assert.equal(originalExtension("lightroom/originals/x-IMG_1.CR2"), "cr2");
});
