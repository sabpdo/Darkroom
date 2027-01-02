import crypto from "crypto";
import { neon } from "@neondatabase/serverless";

/* Darkroom server store + pure security helpers.
 *
 * The pure helpers in this file (image sniffing, metadata stripping,
 * origin checks, allowlists, bounded parallelism) have no Next.js or
 * database dependency at call time so tests/security.test.mjs can import
 * and exercise them directly under `node --test`.
 *
 * Databases:
 * - Darkroom's own Neon database (DATABASE_URL / POSTGRES_URL): accounts,
 *   sessions, auth tokens, rate limits, libraries, upload/orphan tracking.
 * - The photography portfolio lives in a DIFFERENT Neon database, reached
 *   only for publishing via PORTFOLIO_DATABASE_URL.
 */
export const dbUrl = () => (process.env.DATABASE_URL || process.env.POSTGRES_URL || "").trim();
export const portfolioDbUrl = () => (process.env.PORTFOLIO_DATABASE_URL || "").trim();
// Vercel Blob connections now default to OIDC: connecting a store sets
// BLOB_STORE_ID (plus a runtime VERCEL_OIDC_TOKEN) instead of a static
// BLOB_READ_WRITE_TOKEN. Either credential shape counts as connected.
export const blobConfigured = () =>
  Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
export const cloudConfigured = () => Boolean(dbUrl() && blobConfigured());
export const isProduction = () => process.env.NODE_ENV === "production";

/** Log a failure without leaking messages that might embed credentials,
 *  connection strings, tokens, or request bodies. Only a scope, an error
 *  name, and a database/vendor error code are ever printed. */
export function logServerError(scope: string, error: unknown): void {
  const e = error as { name?: unknown; code?: unknown } | null;
  const name = typeof e?.name === "string" ? e.name.slice(0, 60) : "Error";
  const code = typeof e?.code === "string" || typeof e?.code === "number"
    ? String(e.code).slice(0, 40) : "";
  console.error(`[darkroom] ${scope} failed (${name}${code ? ` ${code}` : ""})`);
}

export const sha256Hex = (value: string): string =>
  crypto.createHash("sha256").update(value).digest("hex");

/* ------------------------------------------------------------------ */
/* Request helpers (pure)                                              */
/* ------------------------------------------------------------------ */

type HeaderBag = { get(name: string): string | null };

/** Best-effort client IP. On Vercel the platform sets x-forwarded-for;
 *  only the first hop is used. The value is only ever hashed into a
 *  rate-limit key, never stored or logged in the clear. */
export function clientIp(req: { headers: HeaderBag }): string {
  const forwarded = req.headers.get("x-forwarded-for") || "";
  const first = forwarded.split(",")[0]?.trim();
  return (first || req.headers.get("x-real-ip") || "unknown").slice(0, 64);
}

/** CSRF defence for cookie-authenticated mutations, on top of the
 *  SameSite=Lax session cookie: a browser request must come from this
 *  origin. Requests with no Origin and no Sec-Fetch-Site (non-browser
 *  clients, which cannot be CSRF'd through a victim's browser) pass;
 *  a cross-site Sec-Fetch-Site or a mismatched Origin/Referer fails. */
export function isSameOriginRequest(req: { headers: HeaderBag; url?: string }): boolean {
  const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "")
    .split(",")[0].trim().toLowerCase();
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (host) return parsed.host.toLowerCase() === host;
      if (req.url) return parsed.host.toLowerCase() === new URL(req.url).host.toLowerCase();
      return false;
    } catch { return false; }
  }
  const fetchSite = (req.headers.get("sec-fetch-site") || "").toLowerCase();
  if (fetchSite) return fetchSite === "same-origin" || fetchSite === "same-site" || fetchSite === "none";
  const referer = req.headers.get("referer");
  if (referer && host) {
    try { return new URL(referer).host.toLowerCase() === host; } catch { return false; }
  }
  return true;
}

/** Read a JSON body with a hard byte cap. Returns null on malformed JSON
 *  and the sentinel "too-large" when the cap is exceeded, so routes can
 *  answer 413 instead of buffering an unbounded body. */
export async function readJsonBody(
  req: Request, maxBytes: number,
): Promise<{ value: any } | { error: "too-large" | "invalid" }> {
  const declared = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > maxBytes) return { error: "too-large" };
  let text: string;
  try { text = await req.text(); } catch { return { error: "invalid" }; }
  if (new TextEncoder().encode(text).length > maxBytes) return { error: "too-large" };
  if (!text.trim()) return { value: {} };
  try { return { value: JSON.parse(text) }; } catch { return { error: "invalid" }; }
}

/* ------------------------------------------------------------------ */
/* Signup allowlist (pure)                                             */
/* ------------------------------------------------------------------ */

/** Parse DARKROOM_SIGNUP_ALLOWLIST: comma/space separated entries, each
 *  either a full email ("sabrina@example.com") or a domain ("@example.com"
 *  or "*@example.com"). Empty list = no allowlist restriction. */
export function parseAllowlist(raw: string | undefined | null): string[] {
  return String(raw || "")
    .split(/[,\s]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 500);
}
export function emailAllowed(email: string, allowlist: string[]): boolean {
  if (!allowlist.length) return true;
  const clean = email.trim().toLowerCase();
  const domain = clean.includes("@") ? clean.slice(clean.indexOf("@")) : "";
  return allowlist.some((entry) =>
    entry === clean || entry === domain || entry === `*${domain}`);
}

/* ------------------------------------------------------------------ */
/* Photo paths (pure)                                                  */
/* ------------------------------------------------------------------ */

/** Private originals live under lightroom/users/<userId>/ for accounts
 *  and lightroom/<file> for the pre-accounts (owner) uploads. Anything
 *  else — traversal, absolute paths, other prefixes — is not a photo. */
export function isPhotoPath(path: string): boolean {
  if (!path || path.length > 600) return false;
  if (!path.startsWith("lightroom/")) return false;
  if (path.includes("..") || path.includes("\\") || path.includes("\0")) return false;
  if (path.startsWith("/") || path.includes("//")) return false;
  return /^[A-Za-z0-9._\-/]+$/.test(path);
}
export function canAccessPhotoPath(
  user: { id: string; isOwner: boolean }, path: string,
): boolean {
  if (!isPhotoPath(path)) return false;
  if (path.startsWith(`lightroom/users/${user.id}/`)) return true;
  if (path.startsWith("lightroom/users/")) return false;
  return user.isOwner;
}

/** Thumbnail widths the photo proxy will serve as stored derivatives. */
export const THUMBNAIL_WIDTHS = [320, 640, 1024] as const;
export function parseThumbnailWidth(raw: string | null): number | null {
  if (!raw) return null;
  if (raw === "1" || raw === "true") return 640;
  const width = Number(raw);
  return (THUMBNAIL_WIDTHS as readonly number[]).includes(width) ? width : null;
}
export const thumbnailPath = (path: string, width: number): string =>
  `${path}.thumb-${width}.webp`;

/* ------------------------------------------------------------------ */
/* ETag helpers (pure)                                                 */
/* ------------------------------------------------------------------ */

export function makeEtag(seed: string): string {
  return `"${sha256Hex(seed).slice(0, 32)}"`;
}
export function ifNoneMatchMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").map((part) => part.trim().replace(/^W\//, ""))
    .some((part) => part === "*" || part === etag);
}

/* ------------------------------------------------------------------ */
/* Bounded parallelism (pure)                                          */
/* ------------------------------------------------------------------ */

/** Map with a concurrency ceiling, preserving input order. Every item is
 *  attempted; the first failure is thrown after in-flight work settles,
 *  with `results`/`errors` attached so callers can clean up partial work
 *  (e.g. delete blobs that uploaded before a sibling failed). */
export async function mapBounded<T, R>(
  items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: (R | undefined)[] = new Array(items.length);
  const errors: unknown[] = [];
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length || 1)) },
    async () => {
      while (next < items.length) {
        const index = next++;
        try { results[index] = await fn(items[index], index); }
        catch (error) { errors.push(error); }
      }
    });
  await Promise.all(workers);
  if (errors.length) {
    const failure = errors[0] as Error & { results?: (R | undefined)[]; errors?: unknown[] };
    failure.results = results;
    failure.errors = errors;
    throw failure;
  }
  return results as R[];
}

/* ------------------------------------------------------------------ */
/* Image sniffing (pure): magic bytes + dimensions, never the         */
/* client-declared MIME type. SVG is rejected outright — it is script. */
/* ------------------------------------------------------------------ */

export type SniffedImage = {
  contentType: string;
  extension: string;
  width: number;
  height: number;
  pixels: number;
  frames: number;
};

export const MAX_IMAGE_PIXELS = 80_000_000;
export const MAX_IMAGE_DIMENSION = 20_000;
export const MAX_IMAGE_FRAMES = 200;

export function isSvgBytes(bytes: Uint8Array): boolean {
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.slice(0, 2048)).replace(/^\uFEFF/, "").trimStart().toLowerCase();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg")) ||
    head.startsWith("<!doctype svg");
}

const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32le = (b: Uint8Array, o: number) =>
  (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const ascii = (b: Uint8Array, o: number, n: number) =>
  String.fromCharCode(...b.slice(o, o + n));

function sniffJpeg(b: Uint8Array): SniffedImage | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) return null;
    let marker = b[offset + 1];
    while (marker === 0xff && offset + 2 < b.length) { offset += 1; marker = b[offset + 1]; }
    if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS before SOF: no frame header
    if (marker >= 0xd0 && marker <= 0xd7) { offset += 2; continue; }
    const length = u16be(b, offset + 2);
    if (length < 2 || offset + 2 + length > b.length) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf &&
      marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      const height = u16be(b, offset + 5);
      const width = u16be(b, offset + 7);
      if (!width || !height) return null;
      return { contentType: "image/jpeg", extension: "jpg", width, height,
        pixels: width * height, frames: 1 };
    }
    offset += 2 + length;
  }
  return null;
}

function sniffPng(b: Uint8Array): SniffedImage | null {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (b.length < 33 || signature.some((v, i) => b[i] !== v)) return null;
  if (ascii(b, 12, 4) !== "IHDR") return null;
  const width = u32be(b, 16);
  const height = u32be(b, 20);
  if (!width || !height) return null;
  let frames = 1;
  let offset = 8;
  let sawIend = false;
  while (offset + 12 <= b.length) {
    const length = u32be(b, offset);
    const type = ascii(b, offset + 4, 4);
    if (offset + 12 + length > b.length) return null;
    if (type === "acTL" && length >= 4) frames = Math.max(1, u32be(b, offset + 8));
    if (type === "IEND") { sawIend = true; break; }
    offset += 12 + length;
  }
  if (!sawIend) return null;
  return { contentType: "image/png", extension: "png", width, height,
    pixels: width * height, frames };
}

function sniffGif(b: Uint8Array): SniffedImage | null {
  if (b.length < 13 || !["GIF87a", "GIF89a"].includes(ascii(b, 0, 6))) return null;
  const width = u16le(b, 6);
  const height = u16le(b, 8);
  if (!width || !height) return null;
  let frames = 0;
  for (let i = 13; i < b.length; i += 1) if (b[i] === 0x2c) frames += 1;
  return { contentType: "image/gif", extension: "gif", width, height,
    pixels: width * height, frames: Math.max(1, frames) };
}

function sniffWebp(b: Uint8Array): SniffedImage | null {
  if (b.length < 21 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  let width = 0, height = 0, frames = 1;
  let offset = 12;
  while (offset + 8 <= b.length) {
    const type = ascii(b, offset, 4);
    const length = u32le(b, offset + 4);
    const data = offset + 8;
    if (data + length > b.length) return null;
    if (type === "VP8X" && length >= 10) {
      width = (b[data + 4] | (b[data + 5] << 8) | (b[data + 6] << 16)) + 1;
      height = (b[data + 7] | (b[data + 8] << 8) | (b[data + 9] << 16)) + 1;
    } else if (type === "VP8L" && length >= 5 && b[data] === 0x2f) {
      const bits = u32le(b, data + 1);
      width = (bits & 0x3fff) + 1;
      height = ((bits >> 14) & 0x3fff) + 1;
    } else if (type === "VP8 " && length >= 10 &&
        b[data + 3] === 0x9d && b[data + 4] === 0x01 && b[data + 5] === 0x2a) {
      width = u16le(b, data + 6) & 0x3fff;
      height = u16le(b, data + 8) & 0x3fff;
    } else if (type === "ANIM") {
      frames = 2; // exact count needs ANMF walk; >1 is enough to bound below
      let inner = data;
      let count = 0;
      while (inner + 8 <= data + length) {
        if (ascii(b, inner, 4) === "ANMF") count += 1;
        inner += 8 + u32le(b, inner + 4) + (u32le(b, inner + 4) % 2);
      }
      if (count) frames = count;
    }
    offset = data + length + (length % 2);
  }
  if (!width || !height) return null;
  return { contentType: "image/webp", extension: "webp", width, height,
    pixels: width * height, frames };
}

function sniffIsoBmff(b: Uint8Array): SniffedImage | null {
  if (b.length < 16 || ascii(b, 4, 4) !== "ftyp") return null;
  const brands = ascii(b, 8, Math.min(64, b.length - 8));
  const isAvif = /avif|avis/.test(brands);
  const isHeic = /heic|heix|hevc|hevx|mif1|mif2|msf1/.test(brands);
  if (!isAvif && !isHeic) return null;
  // Dimensions live in an `ispe` box (version/flags, then width, height).
  let width = 0, height = 0;
  for (let i = 0; i + 12 <= b.length; i += 1) {
    if (ascii(b, i, 4) === "ispe") {
      width = u32be(b, i + 8);
      height = u32be(b, i + 12);
      if (width && height) break;
    }
  }
  if (!width || !height) return null;
  return isAvif
    ? { contentType: "image/avif", extension: "avif", width, height, pixels: width * height, frames: 1 }
    : { contentType: "image/heic", extension: "heic", width, height, pixels: width * height, frames: 1 };
}

function sniffTiff(b: Uint8Array): SniffedImage | null {
  if (b.length < 8) return null;
  const little = b[0] === 0x49 && b[1] === 0x49 && b[2] === 42 && b[3] === 0;
  const big = b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 42;
  if (!little && !big) return null;
  const u16 = little ? u16le : u16be;
  const u32 = little ? u32le : u32be;
  const ifd = u32(b, 4);
  if (ifd + 2 > b.length) return null;
  const entries = u16(b, ifd);
  let width = 0, height = 0;
  for (let i = 0; i < entries; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > b.length) break;
    const tag = u16(b, entry);
    const type = u16(b, entry + 2);
    const value = type === 3 ? u16(b, entry + 8) : u32(b, entry + 8);
    if (tag === 256) width = value;
    if (tag === 257) height = value;
  }
  if (!width || !height) return null;
  return { contentType: "image/tiff", extension: "tiff", width, height,
    pixels: width * height, frames: 1 };
}

function sniffBmp(b: Uint8Array): SniffedImage | null {
  if (b.length < 26 || ascii(b, 0, 2) !== "BM") return null;
  const width = Math.abs(u32le(b, 18) | 0);
  const height = Math.abs(u32le(b, 22) | 0);
  if (!width || !height) return null;
  return { contentType: "image/bmp", extension: "bmp", width, height,
    pixels: width * height, frames: 1 };
}

/** Identify an image by magic bytes and read its dimensions. Returns
 *  null for anything unrecognised, truncated, or script-bearing (SVG).
 *  Callers must still enforce byte/pixel/frame caps — see
 *  imageWithinLimits — so a tiny file cannot declare a gigapixel canvas
 *  (decompression / pixel bomb). */
export function sniffImage(bytes: Uint8Array): SniffedImage | null {
  if (!bytes || bytes.length < 12) return null;
  if (isSvgBytes(bytes)) return null;
  return sniffJpeg(bytes) || sniffPng(bytes) || sniffWebp(bytes) ||
    sniffGif(bytes) || sniffIsoBmff(bytes) || sniffTiff(bytes) || sniffBmp(bytes);
}

export function imageWithinLimits(
  image: SniffedImage,
  maxPixels: number = MAX_IMAGE_PIXELS,
): boolean {
  return image.width <= MAX_IMAGE_DIMENSION && image.height <= MAX_IMAGE_DIMENSION &&
    image.pixels <= maxPixels && image.frames <= MAX_IMAGE_FRAMES &&
    image.pixels * Math.min(image.frames, MAX_IMAGE_FRAMES) <= maxPixels * 4;
}

/* ------------------------------------------------------------------ */
/* Metadata stripping (pure): published copies carry no EXIF/GPS/XMP.  */
/* ------------------------------------------------------------------ */

function stripJpegMetadata(b: Uint8Array): Buffer {
  const out: number[] = [0xff, 0xd8];
  let offset = 2;
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) break;
    const marker = b[offset + 1];
    if (marker === 0xda) { // SOS: scan data follows verbatim to EOF
      return Buffer.concat([Buffer.from(out), Buffer.from(b.slice(offset))]);
    }
    if (marker >= 0xd0 && marker <= 0xd9) { offset += 2; continue; }
    const length = u16be(b, offset + 2);
    if (length < 2 || offset + 2 + length > b.length) break;
    // Drop APP1 (EXIF/XMP), APP12, APP13 (Photoshop IRB), APP15 and COM.
    // Keep APP0 (JFIF), APP2 (ICC profile) and APP14 (Adobe) so colour
    // rendering is unchanged.
    const drop = marker === 0xe1 || marker === 0xec || marker === 0xed ||
      marker === 0xef || marker === 0xfe;
    if (!drop) out.push(...b.slice(offset, offset + 2 + length));
    offset += 2 + length;
  }
  return Buffer.from(out);
}

function stripPngMetadata(b: Uint8Array): Buffer {
  const drop = new Set(["eXIf", "tEXt", "iTXt", "zTXt", "tIME"]);
  const parts: Buffer[] = [Buffer.from(b.slice(0, 8))];
  let offset = 8;
  while (offset + 12 <= b.length) {
    const length = u32be(b, offset);
    const type = ascii(b, offset + 4, 4);
    if (offset + 12 + length > b.length) break;
    if (!drop.has(type)) parts.push(Buffer.from(b.slice(offset, offset + 12 + length)));
    offset += 12 + length;
    if (type === "IEND") break;
  }
  return Buffer.concat(parts);
}

function stripWebpMetadata(b: Uint8Array): Buffer {
  const parts: Buffer[] = [];
  let offset = 12;
  while (offset + 8 <= b.length) {
    const type = ascii(b, offset, 4);
    const length = u32le(b, offset + 4);
    const end = offset + 8 + length + (length % 2);
    if (end > b.length) break;
    if (type !== "EXIF" && type !== "XMP ") {
      const chunk = Buffer.from(b.slice(offset, end));
      if (type === "VP8X" && chunk.length > 8) chunk[8] &= ~0x0c; // clear EXIF/XMP flags
      parts.push(chunk);
    }
    offset = end;
  }
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, "ascii");
  return Buffer.concat([header, body]);
}

/** Remove EXIF (including GPS), XMP, and comment/text metadata from an
 *  image about to be published. Unknown formats pass through unchanged —
 *  callers only publish formats sniffImage recognises. */
export function stripImageMetadata(bytes: Uint8Array, contentType: string): Buffer {
  if (contentType === "image/jpeg") return stripJpegMetadata(bytes);
  if (contentType === "image/png") return stripPngMetadata(bytes);
  if (contentType === "image/webp") return stripWebpMetadata(bytes);
  return Buffer.from(bytes);
}

/* ------------------------------------------------------------------ */
/* Database bootstrap + runtime migrations                             */
/* ------------------------------------------------------------------ */

let ready: Promise<any> | null = null;
export function sql() {
  if (!dbUrl()) return Promise.resolve(null);
  if (!ready) {
    const s = neon(dbUrl());
    ready = (async () => {
      /* Additive runtime migrations in ONE transaction under an advisory
         lock, so concurrent cold instances serialise instead of racing
         DDL. Every statement is IF NOT EXISTS / additive; nothing here
         drops or rewrites existing account/library data. */
      await s.transaction([
        s`SELECT pg_advisory_xact_lock(hashtext('darkroom-migrations'))`,
        s`CREATE TABLE IF NOT EXISTS sabrina_lightroom_state(id text primary key, data jsonb, updated_at timestamptz DEFAULT now())`,
        s`CREATE TABLE IF NOT EXISTS darkroom_users(id text primary key, email text unique not null, password_hash text not null, is_owner boolean not null default false, created_at bigint not null default 0)`,
        s`CREATE TABLE IF NOT EXISTS darkroom_sessions(token_hash text primary key, user_id text not null, expires_at bigint not null)`,
        s`ALTER TABLE sabrina_lightroom_state ADD COLUMN IF NOT EXISTS version bigint not null default 1`,
        s`ALTER TABLE darkroom_users ADD COLUMN IF NOT EXISTS email_verified boolean`,
        s`ALTER TABLE darkroom_users ADD COLUMN IF NOT EXISTS verified_at bigint`,
        s`ALTER TABLE darkroom_users ADD COLUMN IF NOT EXISTS password_changed_at bigint`,
        s`ALTER TABLE darkroom_users ADD COLUMN IF NOT EXISTS last_login_at bigint`,
        s`ALTER TABLE darkroom_sessions ADD COLUMN IF NOT EXISTS id text`,
        s`ALTER TABLE darkroom_sessions ADD COLUMN IF NOT EXISTS created_at bigint`,
        s`ALTER TABLE darkroom_sessions ADD COLUMN IF NOT EXISTS last_seen_at bigint`,
        s`ALTER TABLE darkroom_sessions ADD COLUMN IF NOT EXISTS user_agent text`,
        s`CREATE TABLE IF NOT EXISTS darkroom_auth_tokens(
            token_hash text primary key,
            user_id text not null references darkroom_users(id) on delete cascade,
            purpose text not null, expires_at bigint not null,
            used_at bigint, created_at bigint not null default 0)`,
        s`CREATE TABLE IF NOT EXISTS darkroom_owner_claim(
            id int primary key, claimed_by text, claimed_at bigint not null default 0)`,
        s`CREATE TABLE IF NOT EXISTS darkroom_rate_limits(
            key_hash text primary key, count int not null default 0,
            window_start bigint not null, expires_at bigint not null)`,
        s`CREATE TABLE IF NOT EXISTS darkroom_uploads(
            pathname text primary key, user_id text not null,
            size_bytes bigint not null default 0,
            created_at bigint not null, claimed_at bigint)`,
        s`CREATE TABLE IF NOT EXISTS darkroom_blob_orphans(
            store text not null, target text not null,
            created_at bigint not null, attempts int not null default 0,
            primary key(store, target))`,
        s`CREATE TABLE IF NOT EXISTS darkroom_publish_log(
            idempotency_key text primary key, portfolio_ids jsonb not null,
            created_at bigint not null)`,
        /* Existing accounts predate email verification: grandfather them
           as verified (only rows where the new column is still NULL),
           then default new rows to unverified. New signups set the flag
           explicitly either way. */
        s`UPDATE darkroom_users SET email_verified=true WHERE email_verified IS NULL`,
        s`ALTER TABLE darkroom_users ALTER COLUMN email_verified SET DEFAULT false`,
        s`ALTER TABLE darkroom_users ALTER COLUMN email_verified SET NOT NULL`,
        s`UPDATE darkroom_sessions SET id=md5(token_hash) WHERE id IS NULL`,
        s`UPDATE darkroom_sessions SET created_at=expires_at-2592000000 WHERE created_at IS NULL`,
        s`CREATE INDEX IF NOT EXISTS darkroom_sessions_user_idx ON darkroom_sessions(user_id)`,
        s`CREATE INDEX IF NOT EXISTS darkroom_sessions_expires_idx ON darkroom_sessions(expires_at)`,
        s`CREATE INDEX IF NOT EXISTS darkroom_auth_tokens_user_idx ON darkroom_auth_tokens(user_id, purpose)`,
        s`CREATE INDEX IF NOT EXISTS darkroom_auth_tokens_expires_idx ON darkroom_auth_tokens(expires_at)`,
        s`CREATE INDEX IF NOT EXISTS darkroom_rate_limits_expires_idx ON darkroom_rate_limits(expires_at)`,
        s`CREATE INDEX IF NOT EXISTS darkroom_uploads_user_idx ON darkroom_uploads(user_id, created_at)`,
        s`CREATE INDEX IF NOT EXISTS darkroom_uploads_unclaimed_idx ON darkroom_uploads(claimed_at, created_at)`,
      ]);
      /* Unique indexes are best-effort: if historical data somehow
         already violates one (two owners, duplicate session ids), that
         must not take the whole app down — the claim transaction still
         serialises on its advisory lock.
         Note: darkroom_sessions.user_id intentionally has no FK — the
         pre-claim legacy session uses the sentinel id "legacy-owner",
         which is not a row in darkroom_users. Auth tokens do have an FK. */
      try {
        await s`CREATE UNIQUE INDEX IF NOT EXISTS darkroom_sessions_id_idx ON darkroom_sessions(id)`;
      } catch (error) { logServerError("session-id-index", error); }
      try {
        await s`CREATE UNIQUE INDEX IF NOT EXISTS darkroom_users_one_owner_idx
                ON darkroom_users(is_owner) WHERE is_owner`;
      } catch (error) { logServerError("owner-unique-index", error); }
      return s;
    })().catch((error) => { ready = null; throw error; });
  }
  return ready;
}

let portfolioReady: Promise<any> | null = null;
export function portfolioSql() {
  if (!portfolioDbUrl()) return Promise.resolve(null);
  if (!portfolioReady) {
    portfolioReady = Promise.resolve(neon(portfolioDbUrl()))
      .catch((error) => { portfolioReady = null; throw error; });
  }
  return portfolioReady;
}
