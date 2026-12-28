import crypto from "crypto";
import { cookies } from "next/headers";
import {
  accountStoreAvailable, ownerExists, userForSessionToken, type User,
} from "./accounts";

/* Darkroom accounts auth.
 * - Account passwords: scrypt (node crypto), per-user random salt,
 *   timing-safe comparison. Stored as scrypt$N$r$p$salt$hash (base64).
 * - Sessions: random 32-byte token in an httpOnly cookie; only its
 *   SHA-256 hash is stored server-side (see lib/accounts.ts).
 * - The old shared password (LIGHTROOM_PASSWORD / ADMIN_PASSWORD) is now
 *   only the owner-claim proof and, until the owner account is claimed, a
 *   legacy login so Sabrina is never locked out of her existing library.
 *   Once claimed, the shared password no longer logs anyone in.
 */
export const legacyPassword = () =>
  process.env.LIGHTROOM_PASSWORD || process.env.ADMIN_PASSWORD || "";
/** Back-compat name used by older routes. */
export const password = legacyPassword;
export const isProduction = () => process.env.NODE_ENV === "production";
export const setupNeeded = () => isProduction() && !accountStoreAvailable();
export const localPreview = () => !legacyPassword() && !isProduction();

const timingSafeEqualString = (a: string, b: string) => {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
};
export function legacyPasswordMatches(given: string): boolean {
  const want = legacyPassword();
  if (!want) return localPreview();
  return timingSafeEqualString(given, want);
}

/* ---------- password hashing (scrypt) ---------- */
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;
const scryptAsync = (pw: string, salt: Buffer, keylen: number, opts: object) =>
  new Promise<Buffer>((resolve, reject) =>
    crypto.scrypt(pw, salt, keylen, opts, (err, key) => err ? reject(err) : resolve(key)));
export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scryptAsync(pw, salt, SCRYPT.keylen,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p,
    salt.toString("base64"), hash.toString("base64")].join("$");
}
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const parts = String(stored || "").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    await scryptAsync(pw, crypto.randomBytes(16), SCRYPT.keylen,
      { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }).catch(() => Buffer.alloc(0));
    return false;
  }
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, "base64");
  if (!expected.length) return false;
  const actual = await scryptAsync(pw, Buffer.from(saltB64, "base64"),
    expected.length, { N: Number(n) || SCRYPT.N, r: Number(r) || SCRYPT.r, p: Number(p) || SCRYPT.p });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
/** A valid-format hash of a random password, for unknown-email logins. */
let dummyHash: Promise<string> | null = null;
export const verifyAgainstDummy = (pw: string) => {
  dummyHash ??= hashPassword(crypto.randomBytes(24).toString("base64"));
  return dummyHash.then((h) => verifyPassword(pw, h));
};

/* ---------- session cookie ---------- */
export const COOKIE = "lightroom_session";
export const cookieOptions = {
  httpOnly: true, sameSite: "lax" as const, path: "/", maxAge: 30 * 24 * 3600,
  secure: isProduction(),
};
export async function currentUser(): Promise<User | null> {
  const token = (await cookies()).get(COOKIE)?.value || "";
  if (!token) return null;
  try { return await userForSessionToken(token); } catch { return null; }
}
export async function isAuthed(): Promise<boolean> {
  return Boolean(await currentUser());
}
/** True while the existing library can still be claimed by its owner. */
export async function claimAvailable(): Promise<boolean> {
  if (!legacyPassword() && !localPreview()) return false;
  try { return !(await ownerExists()); } catch { return false; }
}

/* ---------- simple login rate limit (per instance, best effort) ---------- */
const failures = new Map<string, { count: number; until: number }>();
export function rateLimited(key: string): boolean {
  const entry = failures.get(key);
  return Boolean(entry && entry.until > Date.now() && entry.count >= 10);
}
export function recordAuthFailure(key: string) {
  const now = Date.now();
  const entry = failures.get(key);
  if (!entry || entry.until <= now) failures.set(key, { count: 1, until: now + 15 * 60 * 1000 });
  else entry.count += 1;
  if (failures.size > 5000) failures.clear();
}
export function clearAuthFailures(key: string) { failures.delete(key); }
export const validEmail = (email: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && email.trim().length <= 254;
