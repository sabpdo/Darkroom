// Audit 1-8 regression tests: blob auth ambiguity, filename "..",
// ETag binding, and import completeness (a missing lib/raw-formats.ts
// once broke every deploy while CI was absent from the repo).
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  blobAuthState, clientOriginalUploadState, blobThumbnailsAvailable,
  makeBlobEtag, ifNoneMatchMatches,
} from "../lib/server-store.ts";
import { safeOriginalFilename } from "../lib/original-format.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const withEnv = (env, fn) => {
  const saved = { ...process.env };
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_STORE_ID;
  Object.assign(process.env, env);
  try { return fn(); } finally {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.BLOB_STORE_ID;
    Object.assign(process.env, saved);
  }
};

test("blob auth: OIDC-only cannot mint client original tokens", () => {
  withEnv({ BLOB_STORE_ID: "store_abc123" }, () => {
    assert.equal(blobAuthState(), "oidc-only");
    assert.equal(clientOriginalUploadState(), "no-token");
    assert.equal(blobThumbnailsAvailable(), true);
  });
  withEnv({}, () => {
    assert.equal(blobAuthState(), "none");
    assert.equal(clientOriginalUploadState(), "no-token");
  });
});

test("blob auth: token-only and same-store token+OIDC are ok", () => {
  const token = "vercel_blob_rw_abc123_secretsecret";
  withEnv({ BLOB_READ_WRITE_TOKEN: token }, () => {
    assert.equal(blobAuthState(), "token-only");
    assert.equal(clientOriginalUploadState(), "ok");
    assert.equal(blobThumbnailsAvailable(), false);
  });
  withEnv({ BLOB_READ_WRITE_TOKEN: token, BLOB_STORE_ID: "store_abc123" }, () => {
    assert.equal(blobAuthState(), "token+oidc-same-store");
    assert.equal(clientOriginalUploadState(), "ok");
    assert.equal(blobThumbnailsAvailable(), true);
  });
});

test("blob auth: token for a different store than OIDC fails closed", () => {
  withEnv({
    BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_other999_secretsecret",
    BLOB_STORE_ID: "store_abc123",
  }, () => {
    assert.equal(blobAuthState(), "token+oidc-mismatch");
    assert.equal(clientOriginalUploadState(), "mismatch");
    assert.equal(blobThumbnailsAvailable(), false);
  });
});

test("safeOriginalFilename collapses dot runs, keeps extension", () => {
  assert.equal(safeOriginalFilename("IMG..CR2"), "IMG.cr2");
  assert.equal(safeOriginalFilename("..photo.cr2"), "photo.cr2");
  assert.equal(safeOriginalFilename("my...file..nef"), "my.file.nef");
  assert.equal(safeOriginalFilename("DSC_0001.ARW"), "DSC_0001.arw");
  assert.ok(!safeOriginalFilename("....dng").includes(".."));
  assert.ok(!safeOriginalFilename("../../etc/passwd.cr2").includes("/"));
  assert.ok(!safeOriginalFilename("a".repeat(200) + ".cr2").includes(".."));
  assert.ok(safeOriginalFilename("a".repeat(200) + ".cr2").length <= 80);
});

test("blob ETag changes when the blob at a path is replaced", () => {
  const p = "lightroom/users/u1/originals/x-IMG.cr2";
  const a = makeBlobEtag(p, { etag: "aaa", size: 100, uploadedAt: new Date(1000) });
  const b = makeBlobEtag(p, { etag: "bbb", size: 100, uploadedAt: new Date(1000) });
  const c = makeBlobEtag(p, { etag: "aaa", size: 101, uploadedAt: new Date(1000) });
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.equal(ifNoneMatchMatches(a, a), true);
  assert.equal(ifNoneMatchMatches(a, b), false);
});

test("every @/lib and relative import resolves to a file in the repo", () => {
  const missing = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => e.isDirectory() && e.name !== "node_modules"
      ? walk(path.join(dir, e.name))
      : /\.(ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : []);
  for (const file of [...walk(path.join(root, "app")), ...walk(path.join(root, "lib"))]) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*)["'](@\/[^"']+|\.[^"']+)["']/g)) {
      const spec = m[1];
      const base = spec.startsWith("@/")
        ? path.join(root, spec.slice(2))
        : path.join(path.dirname(file), spec);
      const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`,
        path.join(base, "index.ts"), path.join(base, "index.tsx")];
      if (!candidates.some((c) => fs.existsSync(c) && fs.statSync(c).isFile()))
        missing.push(`${path.relative(root, file)} -> ${spec}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("CI workflow exists and runs typecheck, tests and build", () => {
  const ci = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /npm run typecheck/);
  assert.match(ci, /npm test/);
  assert.match(ci, /npm run build/);
});

test("CSP allows client-direct Blob upload hosts in connect-src", () => {
  const cfg = fs.readFileSync(path.join(root, "next.config.ts"), "utf8");
  const connect = cfg.match(/connect-src[^"]*/)?.[0] || "";
  assert.match(connect, /blob\.vercel-storage\.com/);
});
