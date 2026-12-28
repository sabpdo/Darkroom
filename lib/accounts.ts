import crypto from "crypto";
import fs from "fs";
import { normalizeLibrary, type Library } from "./types";
import { blobConfigured, dbUrl, sql } from "./server-store";

/* Darkroom accounts.
 *
 * Production store: Neon tables darkroom_users / darkroom_sessions, and
 * each user's library in sabrina_lightroom_state under id
 * "library:<userId>". Sabrina's pre-accounts library row (id "library")
 * is the legacy row: it is copied to the owner account on claim and kept
 * as a backup, never deleted here.
 *
 * Local/test store: when no DATABASE_URL is set and this is not
 * production (or DARKROOM_LOCAL_STORE points at a file), accounts live in
 * a JSON file so two-account isolation can be exercised locally. That
 * file holds password hashes, so treat it like a credential store.
 */
export type User = {
  id: string;
  email: string;
  passwordHash: string;
  isOwner: boolean;
  createdAt: number;
  legacy?: boolean;
};
export type PublicUser = { id: string; email: string; isOwner: boolean; legacy: boolean };
export const publicUser = (u: User): PublicUser => ({
  id: u.id, email: u.email, isOwner: u.isOwner, legacy: Boolean(u.legacy),
});
export const LEGACY_USER_ID = "legacy-owner";
export const legacyUser = (): User => ({
  id: LEGACY_USER_ID, email: "", passwordHash: "", isOwner: true,
  createdAt: 0, legacy: true,
});

const isProduction = () => process.env.NODE_ENV === "production";
const localStorePath = () =>
  process.env.DARKROOM_LOCAL_STORE || (isProduction() ? "" : "/tmp/darkroom-accounts.json");
export const accountStoreAvailable = () => Boolean(dbUrl() || localStorePath());

/* ---------- local JSON store (dev/test only) ---------- */
type LocalStore = {
  users: User[];
  sessions: { tokenHash: string; userId: string; expiresAt: number }[];
  libraries: Record<string, Library>;
};
const emptyLocal = (): LocalStore => ({ users: [], sessions: [], libraries: {} });
function readLocal(): LocalStore {
  const path = localStorePath();
  if (!path) return emptyLocal();
  try {
    const raw = JSON.parse(fs.readFileSync(path, "utf8"));
    return {
      users: Array.isArray(raw.users) ? raw.users : [],
      sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
      libraries: raw.libraries && typeof raw.libraries === "object" ? raw.libraries : {},
    };
  } catch { return emptyLocal(); }
}
function writeLocal(store: LocalStore) {
  const path = localStorePath();
  if (!path) throw new Error("account-store-unavailable");
  fs.writeFileSync(path, JSON.stringify(store), { mode: 0o600 });
}
const useLocal = () => !dbUrl();

/* ---------- users ---------- */
const rowToUser = (r: any): User => ({
  id: String(r.id), email: String(r.email), passwordHash: String(r.password_hash),
  isOwner: Boolean(r.is_owner), createdAt: Number(r.created_at) || 0,
});
export async function findUserByEmail(email: string): Promise<User | null> {
  const clean = email.trim().toLowerCase();
  if (useLocal()) return readLocal().users.find((u) => u.email === clean) || null;
  const s = await sql(); if (!s) return null;
  const rows = await s`SELECT * FROM darkroom_users WHERE email=${clean}`;
  return rows[0] ? rowToUser(rows[0]) : null;
}
export async function findUserById(id: string): Promise<User | null> {
  if (id === LEGACY_USER_ID) return legacyUser();
  if (useLocal()) return readLocal().users.find((u) => u.id === id) || null;
  const s = await sql(); if (!s) return null;
  const rows = await s`SELECT * FROM darkroom_users WHERE id=${id}`;
  return rows[0] ? rowToUser(rows[0]) : null;
}
export async function countUsers(): Promise<number> {
  if (useLocal()) return readLocal().users.length;
  const s = await sql(); if (!s) return 0;
  const rows = await s`SELECT count(*)::int AS n FROM darkroom_users`;
  return Number(rows[0]?.n || 0);
}
export async function ownerExists(): Promise<boolean> {
  if (useLocal()) return readLocal().users.some((u) => u.isOwner);
  const s = await sql(); if (!s) return false;
  const rows = await s`SELECT id FROM darkroom_users WHERE is_owner LIMIT 1`;
  return rows.length > 0;
}
export async function createUser(email: string, passwordHash: string, isOwner: boolean): Promise<User> {
  const user: User = {
    id: crypto.randomUUID(), email: email.trim().toLowerCase(),
    passwordHash, isOwner, createdAt: Date.now(),
  };
  if (useLocal()) {
    const store = readLocal();
    if (store.users.some((u) => u.email === user.email)) throw new Error("email-taken");
    store.users.push(user); writeLocal(store); return user;
  }
  const s = await sql(); if (!s) throw new Error("account-store-unavailable");
  try {
    await s`INSERT INTO darkroom_users(id,email,password_hash,is_owner,created_at)
            VALUES(${user.id},${user.email},${user.passwordHash},${user.isOwner},${user.createdAt})`;
  } catch (e: any) {
    if (String(e?.message || e).includes("duplicate") || e?.code === "23505")
      throw new Error("email-taken");
    throw e;
  }
  return user;
}
export async function makeOwner(userId: string): Promise<void> {
  if (useLocal()) {
    const store = readLocal();
    store.users = store.users.map((u) => u.id === userId ? { ...u, isOwner: true } : u);
    writeLocal(store); return;
  }
  const s = await sql(); if (!s) throw new Error("account-store-unavailable");
  await s`UPDATE darkroom_users SET is_owner=true WHERE id=${userId}`;
}

/* ---------- sessions (only the token hash is stored) ---------- */
const SESSION_MS = 30 * 24 * 3600 * 1000;
const tokenHash = (token: string) =>
  crypto.createHash("sha256").update(token).digest("hex");
export async function createSession(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + SESSION_MS;
  if (useLocal()) {
    const store = readLocal();
    store.sessions = store.sessions.filter((x) => x.expiresAt > Date.now());
    store.sessions.push({ tokenHash: tokenHash(token), userId, expiresAt });
    writeLocal(store); return token;
  }
  const s = await sql(); if (!s) throw new Error("account-store-unavailable");
  await s`INSERT INTO darkroom_sessions(token_hash,user_id,expires_at)
          VALUES(${tokenHash(token)},${userId},${expiresAt})`;
  return token;
}
export async function userForSessionToken(token: string): Promise<User | null> {
  if (!token) return null;
  const hash = tokenHash(token);
  let userId = "";
  if (useLocal()) {
    const found = readLocal().sessions.find((x) => x.tokenHash === hash);
    if (!found || found.expiresAt <= Date.now()) return null;
    userId = found.userId;
  } else {
    const s = await sql(); if (!s) return null;
    const rows = await s`SELECT user_id,expires_at FROM darkroom_sessions WHERE token_hash=${hash}`;
    if (!rows[0] || Number(rows[0].expires_at) <= Date.now()) return null;
    userId = String(rows[0].user_id);
  }
  // A legacy-password session stops working once the owner account is
  // claimed, so the shared password cannot bypass the account afterwards.
  if (userId === LEGACY_USER_ID && await ownerExists()) return null;
  return findUserById(userId);
}
export async function deleteSession(token: string): Promise<void> {
  if (!token) return;
  const hash = tokenHash(token);
  if (useLocal()) {
    const store = readLocal();
    store.sessions = store.sessions.filter((x) => x.tokenHash !== hash);
    writeLocal(store); return;
  }
  const s = await sql(); if (!s) return;
  await s`DELETE FROM darkroom_sessions WHERE token_hash=${hash}`;
}

/* ---------- per-user libraries ---------- */
const libraryRowId = (userId: string) =>
  userId === LEGACY_USER_ID ? "library" : `library:${userId}`;
export function cleanLibraryForStore(lib: Library): Library {
  const norm = normalizeLibrary(lib);
  const stripDataUrls = blobConfigured();
  return {
    version: norm.version, catalogName: norm.catalogName,
    collections: norm.collections.slice(0, 500),
    photos: norm.photos.slice(0, 5000).map((p) => ({
      ...p, smartPreview: undefined,
      src: p.pathname ? `/api/photo?path=${encodeURIComponent(p.pathname)}`
        : (stripDataUrls && p.src?.startsWith("data:") ? "" : p.src || ""),
    })),
    presets: norm.presets.slice(0, 200),
    publishQueue: norm.publishQueue.slice(-500),
    coverCrops: norm.coverCrops.slice(0, 500),
    sharedAlbums: (norm.sharedAlbums || []).slice(0, 200),
    backups: (norm.backups || []).slice(-100),
  };
}
export async function getUserLibrary(userId: string): Promise<Library> {
  if (useLocal()) {
    const raw = readLocal().libraries[libraryRowId(userId)];
    return normalizeLibrary(raw || null);
  }
  const s = await sql();
  if (!s) return normalizeLibrary(null);
  const rows = await s`SELECT data FROM sabrina_lightroom_state WHERE id=${libraryRowId(userId)}`;
  return normalizeLibrary(rows[0]?.data || null);
}
export async function saveUserLibrary(userId: string, lib: Library): Promise<Library> {
  const clean = cleanLibraryForStore(lib);
  if (useLocal()) {
    const store = readLocal();
    store.libraries[libraryRowId(userId)] = clean;
    writeLocal(store); return clean;
  }
  const s = await sql(); if (!s) throw new Error("account-store-unavailable");
  await s`INSERT INTO sabrina_lightroom_state(id,data,updated_at)
          VALUES(${libraryRowId(userId)},${JSON.stringify(clean)}::jsonb,now())
          ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()`;
  return clean;
}
/** Copy the pre-accounts legacy library to the owner account if the owner
 *  library is still empty. The legacy row stays as a backup. */
export async function migrateLegacyLibrary(ownerId: string): Promise<boolean> {
  const legacy = await getUserLibrary(LEGACY_USER_ID);
  if (!legacy.photos.length && !legacy.collections.length) return false;
  const current = await getUserLibrary(ownerId);
  if (current.photos.length || current.collections.length) return false;
  await saveUserLibrary(ownerId, legacy);
  return true;
}
