import { neon } from "@neondatabase/serverless";
import { normalizeLibrary, type Library } from "./types";

// Lightroom's own Neon database (DATABASE_URL / POSTGRES_URL). Lightroom
// state lives in its own table there.
// The photography portfolio lives in a DIFFERENT Neon database, reached only
// for publishing via PORTFOLIO_DATABASE_URL. (Pointing publish at
// DATABASE_URL fails: the portfolio tables do not exist in this database.)
export const dbUrl = () => process.env.DATABASE_URL || process.env.POSTGRES_URL || "";
export const portfolioDbUrl = () => (process.env.PORTFOLIO_DATABASE_URL || "").trim();
// Vercel Blob connections now default to OIDC: connecting a store sets
// BLOB_STORE_ID (plus a runtime VERCEL_OIDC_TOKEN) instead of a static
// BLOB_READ_WRITE_TOKEN. Either credential shape counts as connected.
export const blobConfigured = () =>
  Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
export const cloudConfigured = () => Boolean(dbUrl() && blobConfigured());

let ready: Promise<any> | null = null;
export function sql() {
  if (!dbUrl()) return Promise.resolve(null);
  if (!ready) {
    const s = neon(dbUrl());
    ready = (async () => {
      await s`CREATE TABLE IF NOT EXISTS sabrina_lightroom_state(id text primary key, data jsonb, updated_at timestamptz DEFAULT now())`;
      return s;
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

let portfolioReady: Promise<any> | null = null;
export function portfolioSql() {
  if (!portfolioDbUrl()) return Promise.resolve(null);
  if (!portfolioReady) {
    portfolioReady = Promise.resolve(neon(portfolioDbUrl()))
      .catch((e) => { portfolioReady = null; throw e; });
  }
  return portfolioReady;
}

export async function getLibrary(): Promise<Library | null> {
  const s = await sql();
  if (!s) return null;
  const rows = await s`SELECT data FROM sabrina_lightroom_state WHERE id='library'`;
  const d = rows[0]?.data;
  if (!d || !Array.isArray(d.photos) || !Array.isArray(d.collections)) return normalizeLibrary(null);
  return normalizeLibrary(d);
}

export async function saveLibrary(lib: Library) {
  const s = await sql();
  if (!s) throw new Error("not-configured");
  // Never persist on-device data URLs to the cloud row.
  const norm = normalizeLibrary(lib);
  const clean: Library = {
    version: norm.version, catalogName: norm.catalogName,
    collections: norm.collections.slice(0, 500),
    photos: norm.photos.slice(0, 5000).map((p) => ({
      ...p, smartPreview: undefined,
      src: p.pathname ? `/api/photo?path=${encodeURIComponent(p.pathname)}` : (p.src?.startsWith("data:") ? "" : p.src || ""),
    })),
    // Presets, publish queue, cover crops, shared albums and backup
    // metadata sync with the library. Smart previews stay on-device.
    presets: norm.presets.slice(0, 200),
    publishQueue: norm.publishQueue.slice(-500),
    coverCrops: norm.coverCrops.slice(0, 500),
    sharedAlbums: (norm.sharedAlbums || []).slice(0, 200),
    backups: (norm.backups || []).slice(-100),
  };
  await s`INSERT INTO sabrina_lightroom_state(id,data,updated_at) VALUES('library',${JSON.stringify(clean)}::jsonb,now())
          ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()`;
  return clean;
}
