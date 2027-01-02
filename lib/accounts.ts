import crypto from "crypto";
import fs from "fs";
import { del } from "@vercel/blob";
import { EXIF_DENY_KEY, normalizeLibrary, type Library } from "./types";
import { applyDelta, type LibraryDelta } from "./library-delta";
import {
  blobConfigured, canAccessPhotoPath, dbUrl, isProduction, logServerError,
  mapBounded, privateBlobOptions, sha256Hex, sql,
} from "./server-store";

/* Darkroom accounts.
 *
 * Production store: Neon tables darkroom_users / darkroom_sessions /
 * darkroom_auth_tokens / darkroom_rate_limits (see lib/server-store.ts
 * for the runtime migrations), and each user's library in
 * sabrina_lightroom_state under id "library:<userId>" with a version
 * counter for optimistic concurrency. Sabrina's pre-accounts library row
 * (id "library") is the legacy row: it is copied to the owner account on
 * claim and kept as a backup, never deleted here.
 *
 * Local/test store: only outside production, when no DATABASE_URL is
 * set, accounts live in a JSON file so two-account isolation can be
 * exercised locally. In production the JSON store is refused outright —
 * a missing DATABASE_URL fails closed instead of silently writing
 * password hashes to an ephemeral file.
 */
export type User = {
  id: string;
  email: string;
  passwordHash: string;
  isOwner: boolean;
  emailVerified: boolean;
  createdAt: number;
  legacy?: boolean;
};
export type PublicUser = {
  id: string; email: string; isOwner: boolean; legacy: boolean; emailVerified: boolean;
};
export const publicUser = (u: User): PublicUser => ({
  id: u.id, email: u.email, isOwner: u.isOwner, legacy: Boolean(u.legacy),
  emailVerified: u.emailVerified,
});
export const LEGACY_USER_ID = "legacy-owner";
export const legacyUser = (): User => ({
  id: LEGACY_USER_ID, email: "", passwordHash: "", isOwner: true,
  emailVerified: true, createdAt: 0, legacy: true,
});

const localStorePath = (): string => {
  if (isProduction()) return ""; // fail closed: never a JSON credential store in prod
  return process.env.DARKROOM_LOCAL_STORE || "/tmp/darkroom-accounts.json";
};
export const accountStoreAvailable = () => Boolean(dbUrl() || localStorePath());
const useLocal = () => !dbUrl();

/* ---------- local JSON store (dev/test only) ---------- */
type LocalSession = {
  tokenHash: string; userId: string; expiresAt: number;
  id: string; createdAt: number; lastSeenAt: number; userAgent: string;
};
type LocalToken = {
  tokenHash: string; userId: string; purpose: string;
  expiresAt: number; usedAt: number | null; createdAt: number;
};
type LocalStore = {
  users: User[];
  sessions: LocalSession[];
  tokens: LocalToken[];
  libraries: Record<string, Library>;
  libraryVersions: Record<string, number>;
  rateLimits: Record<string, { count: number; windowStart: number; expiresAt: number }>;
  ownerClaim: { claimedBy: string; claimedAt: number } | null;
  uploads: Record<string, { userId: string; sizeBytes: number; createdAt: number; claimedAt: number | null }>;
  blobOrphans: { store: string; target: string; createdAt: number; attempts: number }[];
  publishLog: Record<string, { ids: string[]; createdAt: number }>;
};
const emptyLocal = (): LocalStore => ({
  users: [], sessions: [], tokens: [], libraries: {}, libraryVersions: {},
  rateLimits: {}, ownerClaim: null, uploads: {}, blobOrphans: [], publishLog: {},
});
function readLocal(): LocalStore {
  const path = localStorePath();
  if (!path) return emptyLocal();
  try {
    const raw = JSON.parse(fs.readFileSync(path, "utf8"));
    const store = { ...emptyLocal(), ...raw };
    // Accounts created before verification existed are grandfathered.
    store.users = (Array.isArray(raw.users) ? raw.users : [])
      .map((u: any) => ({ emailVerified: true, ...u }));
    store.sessions = (Array.isArray(raw.sessions) ? raw.sessions : []).map((x: any) => ({
      id: sha256Hex(String(x.tokenHash || "")).slice(0, 32),
      createdAt: 0, lastSeenAt: 0, userAgent: "", ...x,
    }));
    return store;
  } catch { return emptyLocal(); }
}
function writeLocal(store: LocalStore) {
  const path = localStorePath();
  if (!path) throw new Error("account-store-unavailable");
  const tmp = `${path}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(store), { mode: 0o600 });
  fs.renameSync(tmp, path);
}

async function db(): Promise<any> {
  const s = await sql();
  if (!s) throw new Error("account-store-unavailable");
  return s;
}
const isDuplicate = (e: any) =>
  e?.code === "23505" || String(e?.message || "").toLowerCase().includes("duplicate");

/* ---------- users ---------- */
const rowToUser = (r: any): User => ({
  id: String(r.id), email: String(r.email), passwordHash: String(r.password_hash),
  isOwner: Boolean(r.is_owner), emailVerified: r.email_verified !== false,
  createdAt: Number(r.created_at) || 0,
});
export async function findUserByEmail(email: string): Promise<User | null> {
  const clean = email.trim().toLowerCase();
  if (useLocal()) return readLocal().users.find((u) => u.email === clean) || null;
  const s = await db();
  const rows = await s`SELECT * FROM darkroom_users WHERE email=${clean}`;
  return rows[0] ? rowToUser(rows[0]) : null;
}
export async function findUserById(id: string): Promise<User | null> {
  if (id === LEGACY_USER_ID) return legacyUser();
  if (useLocal()) return readLocal().users.find((u) => u.id === id) || null;
  const s = await db();
  const rows = await s`SELECT * FROM darkroom_users WHERE id=${id}`;
  return rows[0] ? rowToUser(rows[0]) : null;
}
export async function countUsers(): Promise<number> {
  if (useLocal()) return readLocal().users.length;
  const s = await db();
  const rows = await s`SELECT count(*)::int AS n FROM darkroom_users`;
  return Number(rows[0]?.n || 0);
}
export async function ownerExists(): Promise<boolean> {
  if (useLocal()) {
    const store = readLocal();
    return Boolean(store.ownerClaim) || store.users.some((u) => u.isOwner);
  }
  const s = await db();
  const rows = await s`SELECT 1 AS ok FROM darkroom_users WHERE is_owner
                       UNION ALL SELECT 1 FROM darkroom_owner_claim LIMIT 1`;
  return rows.length > 0;
}

export type CreateUserOptions = {
  emailVerified?: boolean;
  /** Hard cap on total accounts (0/undefined = unlimited). Enforced
   *  inside the same transaction as the insert, under an advisory lock,
   *  so concurrent signups cannot race past the quota. */
  maxAccounts?: number;
  /** First account on a fresh install (no legacy password/library)
   *  becomes owner — decided atomically in the insert, not by a
   *  check-then-insert in the route. */
  bootstrapOwner?: boolean;
};
export async function createUser(
  email: string, passwordHash: string, isOwner: boolean, options: CreateUserOptions = {},
): Promise<User> {
  const user: User = {
    id: crypto.randomUUID(), email: email.trim().toLowerCase(), passwordHash,
    isOwner, emailVerified: options.emailVerified ?? true, createdAt: Date.now(),
  };
  const max = Math.max(0, Math.floor(options.maxAccounts || 0));
  if (useLocal()) {
    const store = readLocal();
    if (store.users.some((u) => u.email === user.email)) throw new Error("email-taken");
    if (max && store.users.length >= max) throw new Error("signup-quota");
    if (options.bootstrapOwner && store.users.length === 0 && !store.ownerClaim) {
      user.isOwner = true;
      store.ownerClaim = { claimedBy: user.id, claimedAt: Date.now() };
    }
    store.users.push(user); writeLocal(store); return user;
  }
  const s = await db();
  try {
    const results = await s.transaction([
      s`SELECT pg_advisory_xact_lock(hashtext('darkroom-signup'))`,
      s`INSERT INTO darkroom_users(id,email,password_hash,is_owner,email_verified,created_at)
        SELECT ${user.id}, ${user.email}, ${user.passwordHash},
               ${user.isOwner} OR (${Boolean(options.bootstrapOwner)}
                 AND NOT EXISTS (SELECT 1 FROM darkroom_users)
                 AND NOT EXISTS (SELECT 1 FROM darkroom_owner_claim)),
               ${user.emailVerified}, ${user.createdAt}
        WHERE ${max} = 0 OR (SELECT count(*) FROM darkroom_users) < ${max}
        RETURNING is_owner`,
      s`INSERT INTO darkroom_owner_claim(id, claimed_by, claimed_at)
        SELECT 1, ${user.id}, ${Date.now()}
        WHERE EXISTS (SELECT 1 FROM darkroom_users WHERE id=${user.id} AND is_owner)
        ON CONFLICT (id) DO NOTHING`,
    ]);
    const inserted = results[1] as any[];
    if (!inserted.length) throw new Error("signup-quota");
    user.isOwner = Boolean(inserted[0].is_owner);
  } catch (e: any) {
    if (e?.message === "signup-quota") throw e;
    if (isDuplicate(e)) throw new Error("email-taken");
    throw e;
  }
  return user;
}

/* ---------- owner claim: unique, single-use, one transaction ---------- */
export type ClaimResult = { user: User; migrated: boolean };
/** Claim the pre-accounts library as the owner account. Serialised on an
 *  advisory lock inside a single transaction: backfill the single-use
 *  claim row if an owner already exists, insert/upgrade the user only
 *  while no owner and no claim row exist, copy the legacy library only
 *  if the owner's is still empty, and revoke legacy + prior sessions.
 *  A second claim — concurrent or later — can never succeed. */
export async function claimOwnerAccount(input: {
  email: string;
  passwordHash: string; // hash for a brand-new account
  existingUserId?: string;
  expectedPasswordHash?: string; // for upgrading an existing account
}): Promise<ClaimResult> {
  const email = input.email.trim().toLowerCase();
  const now = Date.now();
  if (useLocal()) {
    const store = readLocal();
    if (store.ownerClaim || store.users.some((u) => u.isOwner))
      throw new Error("owner-claimed");
    let user = store.users.find((u) => u.email === email) || null;
    if (user) {
      if (user.id !== input.existingUserId ||
          user.passwordHash !== input.expectedPasswordHash)
        throw new Error("claim-password-mismatch");
      user = { ...user, isOwner: true, emailVerified: true };
      store.users = store.users.map((u) => u.id === user!.id ? user! : u);
    } else {
      if (input.existingUserId) throw new Error("claim-password-mismatch");
      user = { id: crypto.randomUUID(), email, passwordHash: input.passwordHash,
        isOwner: true, emailVerified: true, createdAt: now };
      store.users.push(user);
    }
    store.ownerClaim = { claimedBy: user.id, claimedAt: now };
    store.sessions = store.sessions
      .filter((x) => x.userId !== LEGACY_USER_ID && x.userId !== user!.id);
    const legacy = store.libraries["library"];
    const current = store.libraries[`library:${user.id}`];
    let migrated = false;
    if (legacy && (legacy.photos?.length || legacy.collections?.length) &&
        !(current?.photos?.length || current?.collections?.length)) {
      store.libraries[`library:${user.id}`] = legacy;
      store.libraryVersions[`library:${user.id}`] =
        (store.libraryVersions[`library:${user.id}`] || 0) + 1;
      migrated = true;
    }
    writeLocal(store);
    return { user, migrated };
  }
  const s = await db();
  const newId = input.existingUserId || crypto.randomUUID();
  const results = await s.transaction([
    s`SELECT pg_advisory_xact_lock(hashtext('darkroom-owner-claim'))`,
    // An owner from before the claim table existed still consumes the claim.
    s`INSERT INTO darkroom_owner_claim(id, claimed_by, claimed_at)
      SELECT 1, id, ${now} FROM darkroom_users WHERE is_owner LIMIT 1
      ON CONFLICT (id) DO NOTHING`,
    input.existingUserId
      ? s`WITH claim AS (
            INSERT INTO darkroom_owner_claim(id, claimed_by, claimed_at)
            SELECT 1, ${newId}, ${now}
            WHERE NOT EXISTS (SELECT 1 FROM darkroom_users WHERE is_owner)
              AND EXISTS (SELECT 1 FROM darkroom_users
                          WHERE id=${newId} AND email=${email}
                            AND password_hash=${input.expectedPasswordHash || ""})
            ON CONFLICT (id) DO NOTHING RETURNING id)
          UPDATE darkroom_users SET is_owner=true, email_verified=true, verified_at=${now}
          WHERE id=${newId} AND EXISTS (SELECT 1 FROM claim)
          RETURNING id, email, password_hash, is_owner, email_verified, created_at`
      : s`WITH claim AS (
            INSERT INTO darkroom_owner_claim(id, claimed_by, claimed_at)
            SELECT 1, ${newId}, ${now}
            WHERE NOT EXISTS (SELECT 1 FROM darkroom_users WHERE is_owner)
              AND NOT EXISTS (SELECT 1 FROM darkroom_users WHERE email=${email})
            ON CONFLICT (id) DO NOTHING RETURNING id)
          INSERT INTO darkroom_users(id,email,password_hash,is_owner,email_verified,verified_at,created_at)
          SELECT ${newId}, ${email}, ${input.passwordHash}, true, true, ${now}, ${now}
          WHERE EXISTS (SELECT 1 FROM claim)
          ON CONFLICT (email) DO NOTHING
          RETURNING id, email, password_hash, is_owner, email_verified, created_at`,
    // Copy the legacy library only while the owner's is empty. The
    // claimed_by check ties this to a claim that just succeeded above.
    s`INSERT INTO sabrina_lightroom_state(id, data, updated_at, version)
      SELECT ${`library:${newId}`}, data, now(), 1 FROM sabrina_lightroom_state
      WHERE id='library'
        AND EXISTS (SELECT 1 FROM darkroom_owner_claim WHERE claimed_by=${newId} AND claimed_at=${now})
        AND (jsonb_array_length(coalesce(data->'photos','[]'::jsonb)) > 0
          OR jsonb_array_length(coalesce(data->'collections','[]'::jsonb)) > 0)
      ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=now(),
        version=sabrina_lightroom_state.version+1
      WHERE jsonb_array_length(coalesce(sabrina_lightroom_state.data->'photos','[]'::jsonb)) = 0
        AND jsonb_array_length(coalesce(sabrina_lightroom_state.data->'collections','[]'::jsonb)) = 0
      RETURNING id`,
    s`DELETE FROM darkroom_sessions
      WHERE user_id=${LEGACY_USER_ID}
         OR (user_id=${newId} AND EXISTS (
              SELECT 1 FROM darkroom_owner_claim
              WHERE claimed_by=${newId} AND claimed_at=${now}))`,
  ]);
  const claimed = results[2] as any[];
  if (!claimed.length) {
    // Distinguish "already claimed" from a stale existing-account proof
    // without revealing which emails exist to anyone without the legacy
    // password (the route checks that first).
    if (await ownerExists()) throw new Error("owner-claimed");
    throw new Error("claim-password-mismatch");
  }
  return { user: rowToUser(claimed[0]), migrated: (results[3] as any[]).length > 0 };
}

/* ---------- sessions (only the token hash is stored) ---------- */
const SESSION_MS = 30 * 24 * 3600 * 1000;
const MAX_SESSIONS_PER_USER = 10;
const tokenHash = (token: string) => sha256Hex(token);
export type SessionInfo = {
  id: string; createdAt: number; lastSeenAt: number; expiresAt: number;
  userAgent: string; current: boolean;
};
export async function createSession(
  userId: string, meta: { userAgent?: string } = {},
): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  const expiresAt = now + SESSION_MS;
  const userAgent = String(meta.userAgent || "").slice(0, 200);
  if (useLocal()) {
    const store = readLocal();
    store.sessions = store.sessions.filter((x) => x.expiresAt > now);
    const mine = store.sessions.filter((x) => x.userId === userId)
      .sort((a, b) => a.createdAt - b.createdAt);
    const excess = mine.slice(0, Math.max(0, mine.length - (MAX_SESSIONS_PER_USER - 1)));
    const drop = new Set(excess.map((x) => x.tokenHash));
    store.sessions = store.sessions.filter((x) => !drop.has(x.tokenHash));
    store.sessions.push({ tokenHash: tokenHash(token), userId, expiresAt,
      id: crypto.randomUUID(), createdAt: now, lastSeenAt: now, userAgent });
    writeLocal(store); return token;
  }
  const s = await db();
  await s.transaction([
    s`DELETE FROM darkroom_sessions WHERE expires_at <= ${now}`,
    s`DELETE FROM darkroom_sessions WHERE token_hash IN (
        SELECT token_hash FROM darkroom_sessions WHERE user_id=${userId}
        ORDER BY created_at DESC NULLS LAST
        OFFSET ${MAX_SESSIONS_PER_USER - 1})`,
    s`INSERT INTO darkroom_sessions(token_hash,user_id,expires_at,id,created_at,last_seen_at,user_agent)
      VALUES(${tokenHash(token)},${userId},${expiresAt},${crypto.randomUUID()},${now},${now},${userAgent})`,
  ]);
  return token;
}
export async function userForSessionToken(token: string): Promise<User | null> {
  if (!token) return null;
  const hash = tokenHash(token);
  let userId = "";
  if (useLocal()) {
    const store = readLocal();
    const found = store.sessions.find((x) => x.tokenHash === hash);
    if (!found || found.expiresAt <= Date.now()) return null;
    userId = found.userId;
    if (Date.now() - (found.lastSeenAt || 0) > 3600_000) {
      found.lastSeenAt = Date.now();
      try { writeLocal(store); } catch { /* last-seen is best effort */ }
    }
  } else {
    const s = await db();
    const rows = await s`SELECT user_id,expires_at,last_seen_at FROM darkroom_sessions WHERE token_hash=${hash}`;
    if (!rows[0] || Number(rows[0].expires_at) <= Date.now()) return null;
    userId = String(rows[0].user_id);
    if (Date.now() - Number(rows[0].last_seen_at || 0) > 3600_000) {
      s`UPDATE darkroom_sessions SET last_seen_at=${Date.now()} WHERE token_hash=${hash}`
        .catch(() => { /* best effort */ });
    }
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
  const s = await db();
  await s`DELETE FROM darkroom_sessions WHERE token_hash=${hash}`;
}
export async function listSessions(userId: string, currentToken: string): Promise<SessionInfo[]> {
  const currentHash = currentToken ? tokenHash(currentToken) : "";
  if (useLocal()) {
    return readLocal().sessions
      .filter((x) => x.userId === userId && x.expiresAt > Date.now())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((x) => ({ id: x.id, createdAt: x.createdAt, lastSeenAt: x.lastSeenAt,
        expiresAt: x.expiresAt, userAgent: x.userAgent, current: x.tokenHash === currentHash }));
  }
  const s = await db();
  const rows = await s`SELECT id,token_hash,created_at,last_seen_at,expires_at,user_agent
                       FROM darkroom_sessions
                       WHERE user_id=${userId} AND expires_at > ${Date.now()}
                       ORDER BY created_at DESC NULLS LAST`;
  return rows.map((r: any) => ({
    id: String(r.id || ""), createdAt: Number(r.created_at) || 0,
    lastSeenAt: Number(r.last_seen_at) || 0, expiresAt: Number(r.expires_at) || 0,
    userAgent: String(r.user_agent || ""), current: String(r.token_hash) === currentHash,
  }));
}
/** Revoke sessions: all of them, or all except the current one. */
export async function revokeSessions(
  userId: string, options: { keepToken?: string } = {},
): Promise<number> {
  const keepHash = options.keepToken ? tokenHash(options.keepToken) : "";
  if (useLocal()) {
    const store = readLocal();
    const before = store.sessions.length;
    store.sessions = store.sessions
      .filter((x) => x.userId !== userId || (keepHash && x.tokenHash === keepHash));
    writeLocal(store);
    return before - store.sessions.length;
  }
  const s = await db();
  const rows = keepHash
    ? await s`DELETE FROM darkroom_sessions WHERE user_id=${userId} AND token_hash<>${keepHash} RETURNING token_hash`
    : await s`DELETE FROM darkroom_sessions WHERE user_id=${userId} RETURNING token_hash`;
  return rows.length;
}
export async function touchLastLogin(userId: string): Promise<void> {
  if (useLocal() || userId === LEGACY_USER_ID) return;
  const s = await db();
  await s`UPDATE darkroom_users SET last_login_at=${Date.now()} WHERE id=${userId}`;
}

/* ---------- single-use auth tokens (verify / reset) ---------- */
export type AuthTokenPurpose = "verify-email" | "password-reset";
/** Create a token; only its hash is stored and any earlier unused token
 *  for the same purpose is invalidated, so only the newest link works. */
export async function createAuthToken(
  userId: string, purpose: AuthTokenPurpose, ttlMs: number,
): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  if (useLocal()) {
    const store = readLocal();
    store.tokens = store.tokens.filter((t) =>
      !(t.userId === userId && t.purpose === purpose && !t.usedAt) && t.expiresAt > now);
    store.tokens.push({ tokenHash: tokenHash(token), userId, purpose,
      expiresAt: now + ttlMs, usedAt: null, createdAt: now });
    writeLocal(store); return token;
  }
  const s = await db();
  await s.transaction([
    s`DELETE FROM darkroom_auth_tokens WHERE expires_at <= ${now}`,
    s`DELETE FROM darkroom_auth_tokens
      WHERE user_id=${userId} AND purpose=${purpose} AND used_at IS NULL`,
    s`INSERT INTO darkroom_auth_tokens(token_hash,user_id,purpose,expires_at,created_at)
      VALUES(${tokenHash(token)},${userId},${purpose},${now + ttlMs},${now})`,
  ]);
  return token;
}
/** Consume a token atomically: the UPDATE only matches an unused,
 *  unexpired token, so a link works exactly once even under races. */
export async function consumeAuthToken(
  token: string, purpose: AuthTokenPurpose,
): Promise<string | null> {
  if (!token || token.length > 200) return null;
  const hash = tokenHash(token);
  const now = Date.now();
  if (useLocal()) {
    const store = readLocal();
    const found = store.tokens.find((t) => t.tokenHash === hash && t.purpose === purpose);
    if (!found || found.usedAt || found.expiresAt <= now) return null;
    found.usedAt = now;
    writeLocal(store);
    return found.userId;
  }
  const s = await db();
  const rows = await s`UPDATE darkroom_auth_tokens SET used_at=${now}
                       WHERE token_hash=${hash} AND purpose=${purpose}
                         AND used_at IS NULL AND expires_at > ${now}
                       RETURNING user_id`;
  return rows[0] ? String(rows[0].user_id) : null;
}
export async function verifyEmailWithToken(token: string): Promise<boolean> {
  const userId = await consumeAuthToken(token, "verify-email");
  if (!userId) return false;
  const now = Date.now();
  if (useLocal()) {
    const store = readLocal();
    store.users = store.users.map((u) =>
      u.id === userId ? { ...u, emailVerified: true } : u);
    writeLocal(store); return true;
  }
  const s = await db();
  await s`UPDATE darkroom_users SET email_verified=true, verified_at=${now} WHERE id=${userId}`;
  return true;
}
/** Reset via token: consume + change password + revoke every session in
 *  one statement, so a used link can never be replayed. */
export async function resetPasswordWithToken(
  token: string, newPasswordHash: string,
): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const hash = tokenHash(token);
  const now = Date.now();
  if (useLocal()) {
    const store = readLocal();
    const found = store.tokens.find((t) =>
      t.tokenHash === hash && t.purpose === "password-reset");
    if (!found || found.usedAt || found.expiresAt <= now) return false;
    found.usedAt = now;
    store.users = store.users.map((u) => u.id === found.userId
      ? { ...u, passwordHash: newPasswordHash, emailVerified: true } : u);
    store.sessions = store.sessions.filter((x) => x.userId !== found.userId);
    store.tokens = store.tokens.filter((t) => t.userId !== found.userId || t.usedAt);
    writeLocal(store); return true;
  }
  const s = await db();
  const rows = await s`
    WITH consumed AS (
      UPDATE darkroom_auth_tokens SET used_at=${now}
      WHERE token_hash=${hash} AND purpose='password-reset'
        AND used_at IS NULL AND expires_at > ${now}
      RETURNING user_id),
    updated AS (
      UPDATE darkroom_users
      SET password_hash=${newPasswordHash}, password_changed_at=${now},
          email_verified=true, verified_at=coalesce(verified_at, ${now})
      WHERE id IN (SELECT user_id FROM consumed) RETURNING id),
    revoked AS (
      DELETE FROM darkroom_sessions WHERE user_id IN (SELECT id FROM updated)
      RETURNING token_hash),
    cleared AS (
      DELETE FROM darkroom_auth_tokens
      WHERE user_id IN (SELECT id FROM updated) AND used_at IS NULL
      RETURNING token_hash)
    SELECT id FROM updated`;
  return rows.length > 0;
}
/** Change password while signed in; other sessions are revoked. The
 *  expected-hash guard means a stale proof cannot overwrite a password
 *  that changed in the meantime. */
export async function changePassword(
  userId: string, expectedHash: string, newPasswordHash: string, keepToken: string,
): Promise<boolean> {
  const now = Date.now();
  const keepHash = keepToken ? tokenHash(keepToken) : "";
  if (useLocal()) {
    const store = readLocal();
    const user = store.users.find((u) => u.id === userId);
    if (!user || user.passwordHash !== expectedHash) return false;
    store.users = store.users.map((u) =>
      u.id === userId ? { ...u, passwordHash: newPasswordHash } : u);
    store.sessions = store.sessions.filter((x) =>
      x.userId !== userId || (keepHash && x.tokenHash === keepHash));
    writeLocal(store); return true;
  }
  const s = await db();
  const rows = await s`
    WITH updated AS (
      UPDATE darkroom_users SET password_hash=${newPasswordHash}, password_changed_at=${now}
      WHERE id=${userId} AND password_hash=${expectedHash} RETURNING id),
    revoked AS (
      DELETE FROM darkroom_sessions
      WHERE user_id IN (SELECT id FROM updated) AND token_hash<>${keepHash}
      RETURNING token_hash)
    SELECT id FROM updated`;
  return rows.length > 0;
}

/* ---------- persistent rate limits ---------- */
/* Fixed-window counters in Neon (darkroom_rate_limits), keyed by a hash
 * of bucket+identifier so emails/IPs are not stored in the clear. If the
 * database is unreachable the limiter falls back to a stricter in-memory
 * counter instead of failing open; in production with no database the
 * auth routes already fail closed before reaching here. */
const memoryLimits = new Map<string, { count: number; expiresAt: number; windowStart: number }>();
function memoryConsume(keyHash: string, limit: number, windowMs: number) {
  const now = Date.now();
  const entry = memoryLimits.get(keyHash);
  if (!entry || entry.expiresAt <= now) {
    memoryLimits.set(keyHash, { count: 1, expiresAt: now + windowMs, windowStart: now });
    if (memoryLimits.size > 10000) {
      for (const [k, v] of memoryLimits) if (v.expiresAt <= now) memoryLimits.delete(k);
    }
    return { limited: 1 > limit, count: 1, windowStart: now, retryAfterSeconds: Math.ceil(windowMs / 1000) };
  }
  entry.count += 1;
  return { limited: entry.count > limit, count: entry.count, windowStart: entry.windowStart,
    retryAfterSeconds: Math.max(1, Math.ceil((entry.expiresAt - now) / 1000)) };
}
export type RateLimitResult = { limited: boolean; count: number; retryAfterSeconds: number; windowStart?: number };
export async function consumeRateLimit(
  bucket: string, identifier: string, limit: number, windowMs: number,
): Promise<RateLimitResult> {
  const keyHash = sha256Hex(`${bucket}\0${identifier}`);
  const now = Date.now();
  if (useLocal()) {
    if (!localStorePath()) return memoryConsume(keyHash, Math.max(1, Math.floor(limit / 2)), windowMs);
    const store = readLocal();
    const entry = store.rateLimits[keyHash];
    if (!entry || entry.expiresAt <= now) {
      store.rateLimits[keyHash] = { count: 1, windowStart: now, expiresAt: now + windowMs };
      writeLocal(store);
      return { limited: 1 > limit, count: 1, windowStart: now, retryAfterSeconds: Math.ceil(windowMs / 1000) };
    }
    entry.count += 1;
    writeLocal(store);
    return { limited: entry.count > limit, count: entry.count, windowStart: entry.windowStart,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.expiresAt - now) / 1000)) };
  }
  try {
    const s = await db();
    const rows = await s`
      INSERT INTO darkroom_rate_limits(key_hash, count, window_start, expires_at)
      VALUES(${keyHash}, 1, ${now}, ${now + windowMs})
      ON CONFLICT (key_hash) DO UPDATE SET
        count = CASE WHEN darkroom_rate_limits.expires_at <= ${now}
                     THEN 1 ELSE darkroom_rate_limits.count + 1 END,
        window_start = CASE WHEN darkroom_rate_limits.expires_at <= ${now}
                     THEN ${now} ELSE darkroom_rate_limits.window_start END,
        expires_at = CASE WHEN darkroom_rate_limits.expires_at <= ${now}
                     THEN ${now + windowMs} ELSE darkroom_rate_limits.expires_at END
      RETURNING count, expires_at, window_start`;
    const count = Number(rows[0]?.count || 1);
    const expiresAt = Number(rows[0]?.expires_at || now + windowMs);
    if (Math.random() < 0.02) {
      s`DELETE FROM darkroom_rate_limits WHERE expires_at <= ${now}`.catch(() => {});
    }
    return { limited: count > limit, count,
      windowStart: Number(rows[0]?.window_start || now),
      retryAfterSeconds: Math.max(1, Math.ceil((expiresAt - now) / 1000)) };
  } catch (error) {
    logServerError("rate-limit", error);
    return memoryConsume(keyHash, Math.max(1, Math.floor(limit / 2)), windowMs);
  }
}
export async function peekRateLimit(
  bucket: string, identifier: string, limit: number,
): Promise<RateLimitResult> {
  const keyHash = sha256Hex(`${bucket}\0${identifier}`);
  const now = Date.now();
  if (useLocal()) {
    const entry = localStorePath() ? readLocal().rateLimits[keyHash] : memoryLimits.get(keyHash);
    const count = entry && entry.expiresAt > now ? entry.count : 0;
    return { limited: count >= limit, count,
      retryAfterSeconds: entry ? Math.max(1, Math.ceil((entry.expiresAt - now) / 1000)) : 0 };
  }
  try {
    const s = await db();
    const rows = await s`SELECT count, expires_at FROM darkroom_rate_limits WHERE key_hash=${keyHash}`;
    const count = rows[0] && Number(rows[0].expires_at) > now ? Number(rows[0].count) : 0;
    return { limited: count >= limit, count,
      retryAfterSeconds: rows[0]
        ? Math.max(1, Math.ceil((Number(rows[0].expires_at) - now) / 1000)) : 0 };
  } catch (error) {
    logServerError("rate-limit-peek", error);
    const entry = memoryLimits.get(keyHash);
    const count = entry && entry.expiresAt > now ? entry.count : 0;
    return { limited: count >= Math.max(1, Math.floor(limit / 2)), count, retryAfterSeconds: 60 };
  }
}
export async function clearRateLimit(bucket: string, identifier: string): Promise<void> {
  const keyHash = sha256Hex(`${bucket}\0${identifier}`);
  memoryLimits.delete(keyHash);
  if (useLocal()) {
    if (!localStorePath()) return;
    const store = readLocal();
    delete store.rateLimits[keyHash];
    writeLocal(store); return;
  }
  try {
    const s = await db();
    await s`DELETE FROM darkroom_rate_limits WHERE key_hash=${keyHash}`;
  } catch (error) { logServerError("rate-limit-clear", error); }
}

/** Release ONE previously reserved attempt (auth success path). Only
 *  decrements when the window is still the one the reservation was made
 *  in, so a success can never erase failures recorded by concurrent
 *  attempts or in a later window. */
export async function releaseRateLimit(
  bucket: string, identifier: string, windowStart?: number,
): Promise<void> {
  const keyHash = sha256Hex(`${bucket}\0${identifier}`);
  const now = Date.now();
  const mem = memoryLimits.get(keyHash);
  if (mem && mem.expiresAt > now && (windowStart === undefined || mem.windowStart === windowStart))
    mem.count = Math.max(0, mem.count - 1);
  if (useLocal()) {
    if (!localStorePath()) return;
    try {
      const store = readLocal();
      const entry = store.rateLimits[keyHash];
      if (entry && entry.expiresAt > now &&
          (windowStart === undefined || entry.windowStart === windowStart)) {
        entry.count = Math.max(0, entry.count - 1);
        writeLocal(store);
      }
    } catch (error) { logServerError("rate-limit-release", error); }
    return;
  }
  try {
    const s = await db();
    if (windowStart === undefined) {
      await s`UPDATE darkroom_rate_limits SET count=GREATEST(0,count-1)
              WHERE key_hash=${keyHash} AND expires_at>${now}`;
    } else {
      await s`UPDATE darkroom_rate_limits SET count=GREATEST(0,count-1)
              WHERE key_hash=${keyHash} AND expires_at>${now}
                AND window_start=${windowStart}`;
    }
  } catch (error) { logServerError("rate-limit-release", error); }
}

/* ---------- per-user libraries: schema strip + version + merge ---------- */
const libraryRowId = (userId: string) =>
  userId === LEGACY_USER_ID ? "library" : `library:${userId}`;

/* Fields a stored photo may carry. normalizeLibrary keeps unknown photo
 * fields for forward compatibility on the client; the server strips
 * everything not listed here so a save cannot smuggle arbitrary data
 * (or another account's blob paths) into the catalog row. fileName /
 * width / height are added by the import flow. */
const PHOTO_FIELDS = [
  "id", "name", "caption", "src", "pathname", "rating", "flag", "edits",
  "memberships", "sort", "createdAt", "sample", "keywords", "faceTags",
  "gps", "exif", "raw", "virtualCopyOf", "snapshots", "history",
  "historyIndex", "comments", "folder", "colorLabel", "stackId", "stackTop",
  "fileName", "width", "height", "contentHash", "originalPathname",
  "originalName", "originalBytes", "deletedAt",
] as const;
const SAFE_SRC = /^(data:image\/(?:jpeg|png|webp|gif|avif);base64,[A-Za-z0-9+/=]+|\/api\/photo\?path=[^&]+)$/;

export function cleanLibraryForStore(
  lib: Library, owner: { id: string; isOwner: boolean } = { id: LEGACY_USER_ID, isOwner: true },
): Library {
  const norm = normalizeLibrary(lib);
  const stripDataUrls = blobConfigured();
  const cleanPhoto = (p: any) => {
      const clean: Record<string, unknown> = {};
      for (const field of PHOTO_FIELDS) {
        if (p[field] !== undefined) clean[field] = p[field];
      }
      // A pathname is only kept when it belongs to this account (or is a
      // legacy owner path on the owner account); otherwise the photo
      // keeps its metadata but loses the foreign blob reference.
      const pathname = typeof p.pathname === "string" && canAccessPhotoPath(owner, p.pathname)
        ? p.pathname : undefined;
      if (pathname) clean.pathname = pathname; else delete clean.pathname;
      // Retained originals obey the same ownership rule as working copies.
      const originalPathname = typeof p.originalPathname === "string"
        && canAccessPhotoPath(owner, p.originalPathname) ? p.originalPathname : undefined;
      if (originalPathname) clean.originalPathname = originalPathname;
      else delete clean.originalPathname;
      if (clean.raw && typeof clean.raw === "object") {
        const raw: any = { ...(clean.raw as object) };
        if (originalPathname) { raw.originalPathname = originalPathname; raw.originalRetained = true; }
        else { delete raw.originalPathname; if (!raw.originalRetained) delete raw.originalRetained; }
        clean.raw = raw;
      }
      clean.smartPreview = undefined;
      delete clean.smartPreview;
      let src = pathname
        ? `/api/photo?path=${encodeURIComponent(pathname)}`
        : (typeof p.src === "string" ? p.src : "");
      if (stripDataUrls && src.startsWith("data:")) src = "";
      if (src && !SAFE_SRC.test(src)) src = "";
      clean.src = src;
      if (typeof clean.fileName === "string") clean.fileName = clean.fileName.slice(0, 240);
      for (const dim of ["width", "height"] as const) {
        const value = Number(clean[dim]);
        if (Number.isFinite(value) && value > 0) clean[dim] = Math.round(Math.min(value, 100000));
        else delete clean[dim];
      }
      // EXIF keys are display strings; drop anything that is not a plain
      // label (prototype-pollution keys included).
      if (clean.exif && typeof clean.exif === "object") {
        const exif: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(clean.exif as Record<string, unknown>)) {
          if (/^[A-Za-z0-9][A-Za-z0-9 _.\-]{0,59}$/.test(key) &&
              !EXIF_DENY_KEY.test(key) &&
              (value === null || ["string", "number", "boolean"].includes(typeof value)))
            exif[key] = typeof value === "string" ? value.slice(0, 300) : value;
        }
        clean.exif = exif;
      }
      return clean as Library["photos"][number];
  };
  return {
    version: norm.version, catalogName: norm.catalogName,
    collections: norm.collections.slice(0, 500),
    photos: norm.photos.slice(0, 10000).map(cleanPhoto),
    trash: (norm.trash || []).slice(-2000).map(cleanPhoto),
    presets: norm.presets.slice(0, 500),
    publishQueue: norm.publishQueue.slice(-1000),
    coverCrops: norm.coverCrops.slice(0, 1000),
    sharedAlbums: (norm.sharedAlbums || []).slice(0, 200),
    backups: (norm.backups || []).slice(-100),
  };
}

export type LibrarySnapshot = { library: Library; version: number };
export async function getUserLibraryWithVersion(userId: string): Promise<LibrarySnapshot> {
  if (useLocal()) {
    const store = readLocal();
    const raw = store.libraries[libraryRowId(userId)];
    return { library: normalizeLibrary(raw || null),
      version: store.libraryVersions[libraryRowId(userId)] || (raw ? 1 : 0) };
  }
  const s = await db();
  const rows = await s`SELECT data, version FROM sabrina_lightroom_state WHERE id=${libraryRowId(userId)}`;
  return { library: normalizeLibrary(rows[0]?.data || null),
    version: rows[0] ? Number(rows[0].version) || 1 : 0 };
}
export async function getUserLibrary(userId: string): Promise<Library> {
  return (await getUserLibraryWithVersion(userId)).library;
}

/* Three-way per-item merge: base is what the client last loaded,
 * current is what is stored now, incoming is the client's save. Items
 * changed on only one side take that side; additions from both sides
 * union; deletions stick unless the other side edited the item; items
 * edited on both sides keep the incoming copy and are reported as
 * conflicts so the client can surface them instead of losing work
 * silently. */
const stable = (value: unknown): string => JSON.stringify(value ?? null);
function mergeById<T extends Record<string, any>>(
  base: T[], current: T[], incoming: T[], keyOf: (item: T) => string,
  conflicts: string[], label: string,
): T[] {
  const baseMap = new Map(base.map((item) => [keyOf(item), item]));
  const currentMap = new Map(current.map((item) => [keyOf(item), item]));
  const incomingMap = new Map(incoming.map((item) => [keyOf(item), item]));
  const keys = new Set([...baseMap.keys(), ...currentMap.keys(), ...incomingMap.keys()]);
  const merged: T[] = [];
  for (const key of keys) {
    const b = baseMap.get(key), c = currentMap.get(key), i = incomingMap.get(key);
    if (i && c) {
      if (stable(i) === stable(b)) merged.push(c);
      else if (stable(c) === stable(b) || stable(c) === stable(i)) merged.push(i);
      else {
        const newer = Number(i.updatedAt || 0) >= Number(c.updatedAt || 0) ? i : c;
        merged.push(newer);
        conflicts.push(`${label}:${key}`);
      }
    } else if (i && !c) {
      if (!b) merged.push(i); // added by incoming
      else if (stable(i) !== stable(b)) { merged.push(i); conflicts.push(`${label}:${key}`); }
      // unchanged incoming + deleted in current = deletion stands
    } else if (c && !i) {
      if (!b) merged.push(c); // added by current
      else if (stable(c) !== stable(b)) { merged.push(c); conflicts.push(`${label}:${key}`); }
      // unchanged current + deleted in incoming = deletion stands
    }
  }
  // Preserve incoming order first, then current-only additions.
  const order = new Map<string, number>();
  incoming.forEach((item, index) => order.set(keyOf(item), index));
  current.forEach((item, index) => {
    if (!order.has(keyOf(item))) order.set(keyOf(item), incoming.length + index);
  });
  return merged.sort((a, b) => (order.get(keyOf(a)) || 0) - (order.get(keyOf(b)) || 0));
}
export function mergeLibraries(
  base: Library, current: Library, incoming: Library,
): { library: Library; conflicts: string[] } {
  const conflicts: string[] = [];
  const byId = (item: any) => String(item.id);
  const catalogName = incoming.catalogName === base.catalogName
    ? current.catalogName : incoming.catalogName;
  return {
    conflicts,
    library: {
      ...incoming,
      catalogName,
      collections: mergeById(base.collections, current.collections, incoming.collections, byId, conflicts, "collection"),
      photos: mergeById(base.photos, current.photos, incoming.photos, byId, conflicts, "photo"),
      presets: mergeById(base.presets, current.presets, incoming.presets, byId, conflicts, "preset"),
      publishQueue: mergeById(base.publishQueue, current.publishQueue, incoming.publishQueue, byId, conflicts, "queue"),
      coverCrops: mergeById(base.coverCrops, current.coverCrops, incoming.coverCrops,
        (item: any) => `${item.targetType}:${item.targetId}`, conflicts, "cover"),
      sharedAlbums: mergeById(base.sharedAlbums || [], current.sharedAlbums || [],
        incoming.sharedAlbums || [], byId, conflicts, "album"),
      backups: mergeById(base.backups || [], current.backups || [],
        incoming.backups || [], byId, conflicts, "backup"),
      trash: mergeById(base.trash || [], current.trash || [],
        incoming.trash || [], byId, conflicts, "trash"),
    },
  };
}

export type SaveLibraryResult = {
  library: Library; version: number; merged: boolean; conflicts: string[];
  removedPathnames: string[];
};
const pathnamesOf = (lib: Library): Set<string> => new Set(
  [...lib.photos, ...(lib.trash || [])]
    .flatMap((p: any) => [p.pathname, p.originalPathname]).filter(Boolean));

/** Save with optimistic concurrency. With a baseVersion (+ base library)
 *  a version mismatch merges per item instead of overwriting; without
 *  one (older clients) the save is unconditional but still versioned.
 *  The write itself is a compare-and-swap on the version column. */
export async function saveUserLibraryVersioned(
  user: { id: string; isOwner: boolean }, lib: Library,
  options: { baseVersion?: number; baseLibrary?: Library;
    preserveRemovedBlobs?: boolean } = {},
): Promise<SaveLibraryResult> {
  let incoming = cleanLibraryForStore(lib, user);
  let merged = false;
  let conflicts: string[] = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await getUserLibraryWithVersion(user.id);
    let toStore = incoming;
    if (options.baseVersion !== undefined && options.baseVersion !== current.version) {
      if (!options.baseLibrary) throw new Error("library-conflict");
      const result = mergeLibraries(
        cleanLibraryForStore(options.baseLibrary, user),
        cleanLibraryForStore(current.library, user), incoming);
      toStore = cleanLibraryForStore(result.library, user);
      conflicts = result.conflicts;
      merged = true;
    }
    // Catalog restore passes preserveRemovedBlobs: replacing the catalog
    // must never silently delete originals the backup did not reference.
    const removedPathnames = options.preserveRemovedBlobs ? []
      : [...pathnamesOf(cleanLibraryForStore(current.library, user))]
        .filter((path) => !pathnamesOf(toStore).has(path));
    if (useLocal()) {
      const store = readLocal();
      const version = (store.libraryVersions[libraryRowId(user.id)] || 0) + 1;
      store.libraries[libraryRowId(user.id)] = toStore;
      store.libraryVersions[libraryRowId(user.id)] = version;
      writeLocal(store);
      return { library: toStore, version, merged, conflicts, removedPathnames };
    }
    const s = await db();
    const rows = current.version === 0
      ? await s`INSERT INTO sabrina_lightroom_state(id,data,updated_at,version)
                VALUES(${libraryRowId(user.id)},${JSON.stringify(toStore)}::jsonb,now(),1)
                ON CONFLICT (id) DO NOTHING RETURNING version`
      : await s`UPDATE sabrina_lightroom_state
                SET data=${JSON.stringify(toStore)}::jsonb, updated_at=now(),
                    version=version+1
                WHERE id=${libraryRowId(user.id)} AND version=${current.version}
                RETURNING version`;
    if (rows.length) {
      return { library: toStore, version: Number(rows[0].version),
        merged, conflicts, removedPathnames };
    }
    // Someone saved between our read and write: re-read and merge again.
    if (options.baseVersion === undefined) {
      options = { baseVersion: current.version, baseLibrary: current.library };
      incoming = toStore;
    }
  }
  throw new Error("library-conflict");
}
/** Delta save: applies per-item changes only when the stored version is
 *  exactly the client's base version. A moved version throws
 *  "library-conflict" so the client falls back to the full merge PUT —
 *  a delta never forks the catalog. */
export async function saveUserLibraryDelta(
  user: { id: string; isOwner: boolean }, delta: LibraryDelta,
  options: { preserveRemovedBlobs?: boolean } = {},
): Promise<SaveLibraryResult> {
  const current = await getUserLibraryWithVersion(user.id);
  if (delta.baseVersion !== current.version) throw new Error("library-conflict");
  const applied = applyDelta(cleanLibraryForStore(current.library, user), delta);
  return saveUserLibraryVersioned(user, applied, {
    baseVersion: current.version, baseLibrary: current.library,
    preserveRemovedBlobs: options.preserveRemovedBlobs,
  });
}
export async function saveUserLibrary(userId: string, lib: Library): Promise<Library> {
  const user = userId === LEGACY_USER_ID ? legacyUser() : await findUserById(userId);
  const result = await saveUserLibraryVersioned(
    { id: userId, isOwner: Boolean(user?.isOwner) }, lib);
  return result.library;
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

/* ---------- blob tracking, deletion, orphan cleanup ---------- */
const privateBlobToken = privateBlobOptions;
/** Record a landed upload. `claimed` marks it retained immediately:
 *  a server-verified original must never be swept by the 24h
 *  unclaimed-upload cleanup just because the library save that
 *  references it is delayed, fails, or happens in another tab.
 *  Removal still deletes it via the library-save/delete paths. */
export async function recordUpload(
  userId: string, pathname: string, sizeBytes: number,
  options: { claimed?: boolean } = {},
): Promise<void> {
  const claimedAt = options.claimed ? Date.now() : null;
  try {
    if (useLocal()) {
      if (!localStorePath()) return;
      const store = readLocal();
      const prev = store.uploads[pathname];
      store.uploads[pathname] = { userId, sizeBytes,
        createdAt: prev?.createdAt ?? Date.now(),
        claimedAt: prev?.claimedAt ?? claimedAt };
      writeLocal(store); return;
    }
    const s = await db();
    await s`INSERT INTO darkroom_uploads(pathname,user_id,size_bytes,created_at,claimed_at)
            VALUES(${pathname},${userId},${sizeBytes},${Date.now()},${claimedAt})
            ON CONFLICT (pathname) DO UPDATE SET size_bytes=EXCLUDED.size_bytes,
              claimed_at=coalesce(darkroom_uploads.claimed_at, EXCLUDED.claimed_at)
              WHERE darkroom_uploads.user_id=EXCLUDED.user_id`;
  } catch (error) { logServerError("record-upload", error); throw error; }
}
/** Atomically reserve quota + tracking for an upload BEFORE bytes move.
 *  Serialised per user (advisory lock) so concurrent uploads cannot race
 *  past the quota, and the pathname row doubles as the cleanup record if
 *  the client vanishes. Returns false when quota would be exceeded or
 *  the pathname is already taken (no silent overwrite of an original). */
export async function reserveUpload(
  userId: string, pathname: string, sizeBytes: number, quota: number,
): Promise<boolean> {
  if (useLocal()) {
    if (!localStorePath()) return true; // dev without store: nothing to reserve in
    const store = readLocal();
    if (store.uploads[pathname]) return false;
    const used = Object.values(store.uploads)
      .filter((u) => u.userId === userId)
      .reduce((sum, u) => sum + (u.sizeBytes || 0), 0);
    if (quota && used + sizeBytes > quota) return false;
    store.uploads[pathname] = { userId, sizeBytes, createdAt: Date.now(), claimedAt: null };
    writeLocal(store);
    return true;
  }
  const s = await db();
  const results = await s.transaction([
    s`SELECT pg_advisory_xact_lock(hashtext(${'darkroom-upload:' + userId}))`,
    s`INSERT INTO darkroom_uploads(pathname,user_id,size_bytes,created_at)
      SELECT ${pathname}, ${userId}, ${sizeBytes}, ${Date.now()}
      WHERE ${quota} = 0 OR
        (SELECT coalesce(sum(size_bytes),0) FROM darkroom_uploads
         WHERE user_id=${userId}) + ${sizeBytes} <= ${quota}
      ON CONFLICT (pathname) DO NOTHING
      RETURNING pathname`,
  ]);
  return (results[1] as any[]).length > 0;
}
export async function getUploadReservation(pathname: string): Promise<
  { userId: string; sizeBytes: number; claimedAt: number | null } | null> {
  if (useLocal()) {
    const u = readLocal().uploads[pathname];
    return u ? { userId: u.userId, sizeBytes: u.sizeBytes, claimedAt: u.claimedAt ?? null } : null;
  }
  const s = await db();
  const rows = await s`SELECT user_id, size_bytes, claimed_at FROM darkroom_uploads
                       WHERE pathname=${pathname}`;
  return rows[0] ? { userId: rows[0].user_id, sizeBytes: Number(rows[0].size_bytes),
    claimedAt: rows[0].claimed_at == null ? null : Number(rows[0].claimed_at) } : null;
}
/** Drop a reservation whose upload never landed. */
export async function releaseUploadReservation(pathname: string): Promise<void> {
  try {
    if (useLocal()) {
      if (!localStorePath()) return;
      const store = readLocal();
      if (store.uploads[pathname] && !store.uploads[pathname].claimedAt) {
        delete store.uploads[pathname]; writeLocal(store);
      }
      return;
    }
    const s = await db();
    await s`DELETE FROM darkroom_uploads WHERE pathname=${pathname} AND claimed_at IS NULL`;
  } catch (error) { logServerError("release-upload-reservation", error); }
}
export async function userStorageBytes(userId: string): Promise<number> {
  try {
    if (useLocal()) {
      return Object.values(readLocal().uploads)
        .filter((u) => u.userId === userId)
        .reduce((sum, u) => sum + (u.sizeBytes || 0), 0);
    }
    const s = await db();
    const rows = await s`SELECT coalesce(sum(size_bytes),0)::bigint AS total
                         FROM darkroom_uploads WHERE user_id=${userId}`;
    return Number(rows[0]?.total || 0);
  } catch (error) { logServerError("user-storage-bytes", error); throw error; }
}
export async function markUploadsClaimed(userId: string, pathnames: string[]): Promise<void> {
  if (!pathnames.length) return;
  try {
    if (useLocal()) {
      if (!localStorePath()) return;
      const store = readLocal();
      for (const path of pathnames) {
        if (store.uploads[path]?.userId === userId && !store.uploads[path].claimedAt)
          store.uploads[path].claimedAt = Date.now();
      }
      writeLocal(store); return;
    }
    const s = await db();
    await s`UPDATE darkroom_uploads SET claimed_at=${Date.now()}
            WHERE user_id=${userId} AND claimed_at IS NULL
              AND pathname IN (SELECT jsonb_array_elements_text(${JSON.stringify(pathnames)}::jsonb))`;
  } catch (error) { logServerError("mark-uploads-claimed", error); }
}
export async function queueBlobOrphan(store: "private" | "portfolio", target: string): Promise<void> {
  try {
    if (useLocal()) {
      if (!localStorePath()) return;
      const local = readLocal();
      if (!local.blobOrphans.some((o) => o.store === store && o.target === target))
        local.blobOrphans.push({ store, target, createdAt: Date.now(), attempts: 0 });
      writeLocal(local); return;
    }
    const s = await db();
    await s`INSERT INTO darkroom_blob_orphans(store,target,created_at)
            VALUES(${store},${target},${Date.now()})
            ON CONFLICT (store,target) DO UPDATE SET attempts=darkroom_blob_orphans.attempts+1`;
  } catch (error) { logServerError("queue-blob-orphan", error); }
}
async function deleteOrphanRecord(store: string, target: string): Promise<void> {
  if (useLocal()) {
    if (!localStorePath()) return;
    const local = readLocal();
    local.blobOrphans = local.blobOrphans
      .filter((o) => !(o.store === store && o.target === target));
    writeLocal(local); return;
  }
  const s = await db();
  await s`DELETE FROM darkroom_blob_orphans WHERE store=${store} AND target=${target}`;
}
/** Delete private blobs (originals + thumbnail derivatives). Failures are
 *  queued as orphans for a later retry instead of being forgotten. */
export async function deletePrivateBlobs(pathnames: string[]): Promise<number> {
  const targets = [...new Set(pathnames)].filter(Boolean); // all targets, bounded concurrency below — never silently drop the tail
  if (!targets.length || !blobConfigured()) return 0;
  let deleted = 0;
  await mapBounded(targets, 4, async (pathname) => {
    const derivatives = [320, 640, 1024].map((w) => `${pathname}.thumb-${w}.webp`);
    try {
      await del([pathname, ...derivatives], privateBlobToken());
      deleted += 1;
      if (useLocal()) {
        if (localStorePath()) {
          const store = readLocal();
          delete store.uploads[pathname];
          writeLocal(store);
        }
      } else {
        const s = await db();
        await s`DELETE FROM darkroom_uploads WHERE pathname=${pathname}`;
      }
    } catch (error) {
      logServerError("delete-private-blob", error);
      await queueBlobOrphan("private", pathname);
    }
  }).catch(() => { /* per-item failures already queued */ });
  return deleted;
}
/** Retry queued blob deletions (private originals and portfolio copies),
 *  bounded so a request never turns into a cleanup marathon. */
export async function processBlobOrphans(limit = 10): Promise<number> {
  let orphans: { store: string; target: string }[] = [];
  try {
    if (useLocal()) orphans = readLocal().blobOrphans.slice(0, limit);
    else {
      const s = await db();
      orphans = await s`SELECT store,target FROM darkroom_blob_orphans
                        ORDER BY created_at ASC LIMIT ${limit}`;
    }
  } catch (error) { logServerError("list-blob-orphans", error); return 0; }
  let cleared = 0;
  await mapBounded(orphans, 3, async (orphan) => {
    try {
      if (orphan.store === "portfolio") {
        const token = (process.env.PORTFOLIO_BLOB_READ_WRITE_TOKEN || "").trim();
        if (!token) return;
        await del(orphan.target, { token });
      } else {
        if (!blobConfigured()) return;
        await del([orphan.target,
          ...[320, 640, 1024].map((w) => `${orphan.target}.thumb-${w}.webp`)],
          privateBlobToken());
      }
      await deleteOrphanRecord(orphan.store, orphan.target);
      cleared += 1;
    } catch (error) {
      logServerError("process-blob-orphan", error);
      await queueBlobOrphan(
        orphan.store === "portfolio" ? "portfolio" : "private", orphan.target);
    }
  }).catch(() => { /* per-item failures already re-queued */ });
  return cleared;
}
/** Uploads that were never claimed by a library save (tab closed mid
 *  import, failed save) are deleted after a grace period. */
export async function cleanupExpiredUploads(
  maxAgeMs = 24 * 3600 * 1000, limit = 10,
): Promise<number> {
  const cutoff = Date.now() - maxAgeMs;
  let expired: string[] = [];
  try {
    if (useLocal()) {
      expired = Object.entries(readLocal().uploads)
        .filter(([, u]) => !u.claimedAt && u.createdAt < cutoff)
        .map(([path]) => path).slice(0, limit);
    } else {
      const s = await db();
      const rows = await s`SELECT pathname FROM darkroom_uploads
                           WHERE claimed_at IS NULL AND created_at < ${cutoff}
                           ORDER BY created_at ASC LIMIT ${limit}`;
      expired = rows.map((r: any) => String(r.pathname));
    }
  } catch (error) { logServerError("cleanup-expired-uploads", error); return 0; }
  return expired.length ? deletePrivateBlobs(expired) : 0;
}

/* ---------- publish idempotency log ---------- */
export async function publishLogGet(key: string): Promise<string[] | null> {
  if (!key) return null;
  try {
    if (useLocal()) return readLocal().publishLog[key]?.ids || null;
    const s = await db();
    const rows = await s`SELECT portfolio_ids FROM darkroom_publish_log
                         WHERE idempotency_key=${key}`;
    return rows[0] ? (rows[0].portfolio_ids as string[]) : null;
  } catch { return null; }
}
/** Atomically reserve an idempotency key BEFORE uploading/inserting.
 *  Returns "claimed" for the first caller, the finished ids for a retry
 *  of a completed publish, or "in-progress" for a concurrent duplicate.
 *  Reservation rows carry an empty id list until publishLogPut completes
 *  them; a crashed reservation older than 15 minutes may be reclaimed. */
export async function publishLogClaim(
  key: string,
): Promise<"claimed" | "in-progress" | string[]> {
  if (!key) return "claimed";
  const staleBefore = Date.now() - 15 * 60_000;
  if (useLocal()) {
    if (!localStorePath()) return "claimed";
    const store = readLocal();
    const existing = store.publishLog[key];
    if (existing?.ids?.length) return existing.ids;
    if (existing && existing.createdAt > staleBefore) return "in-progress";
    store.publishLog[key] = { ids: [], createdAt: Date.now() };
    writeLocal(store);
    return "claimed";
  }
  const s = await db();
  const inserted = await s`INSERT INTO darkroom_publish_log(idempotency_key,portfolio_ids,created_at)
      VALUES(${key},'[]'::jsonb,${Date.now()})
      ON CONFLICT (idempotency_key) DO NOTHING RETURNING idempotency_key`;
  if (inserted.length) return "claimed";
  const rows = await s`SELECT portfolio_ids, created_at FROM darkroom_publish_log
                       WHERE idempotency_key=${key}`;
  const ids = (rows[0]?.portfolio_ids || []) as string[];
  if (ids.length) return ids;
  if (Number(rows[0]?.created_at || 0) <= staleBefore) {
    const reclaimed = await s`UPDATE darkroom_publish_log SET created_at=${Date.now()}
        WHERE idempotency_key=${key} AND created_at<=${staleBefore}
        RETURNING idempotency_key`;
    if (reclaimed.length) return "claimed";
  }
  return "in-progress";
}
export async function publishLogRelease(key: string): Promise<void> {
  if (!key) return;
  try {
    if (useLocal()) {
      if (!localStorePath()) return;
      const store = readLocal();
      if (!store.publishLog[key]?.ids?.length) delete store.publishLog[key];
      writeLocal(store); return;
    }
    const s = await db();
    await s`DELETE FROM darkroom_publish_log
            WHERE idempotency_key=${key} AND portfolio_ids='[]'::jsonb`;
  } catch (error) { logServerError("publish-log-release", error); }
}
export async function publishLogPut(key: string, ids: string[]): Promise<void> {
  if (!key) return;
  try {
    if (useLocal()) {
      if (!localStorePath()) return;
      const store = readLocal();
      store.publishLog[key] = { ids, createdAt: Date.now() };
      writeLocal(store); return;
    }
    const s = await db();
    await s`INSERT INTO darkroom_publish_log(idempotency_key,portfolio_ids,created_at)
            VALUES(${key},${JSON.stringify(ids)}::jsonb,${Date.now()})
            ON CONFLICT (idempotency_key) DO UPDATE
              SET portfolio_ids=EXCLUDED.portfolio_ids
              WHERE darkroom_publish_log.portfolio_ids='[]'::jsonb`;
  } catch (error) { logServerError("publish-log", error); throw error; }
}
