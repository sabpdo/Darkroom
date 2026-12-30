import { neon } from "@neondatabase/serverless";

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
      /* Independent tables: create in parallel so a cold instance
         pays one Neon round trip, not three sequential ones. */
      await Promise.all([
        s`CREATE TABLE IF NOT EXISTS sabrina_lightroom_state(id text primary key, data jsonb, updated_at timestamptz DEFAULT now())`,
        s`CREATE TABLE IF NOT EXISTS darkroom_users(id text primary key, email text unique not null, password_hash text not null, is_owner boolean not null default false, created_at bigint not null default 0)`,
        s`CREATE TABLE IF NOT EXISTS darkroom_sessions(token_hash text primary key, user_id text not null, expires_at bigint not null)`,
      ]);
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
