import crypto from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  accountStoreAvailable, clearRateLimit, consumeRateLimit, ownerExists,
  peekRateLimit, releaseRateLimit, userForSessionToken, type RateLimitResult,
  type User,
} from "./accounts";
import {
  clientIp, emailAllowed, isProduction, isSameOriginRequest, logServerError,
  parseAllowlist,
} from "./server-store";

/* Darkroom accounts auth.
 * - Account passwords: scrypt (node crypto), per-user random salt,
 *   timing-safe comparison. Stored as scrypt$N$r$p$salt$hash (base64).
 * - Sessions: random 32-byte token in an httpOnly cookie; only its
 *   SHA-256 hash is stored server-side (see lib/accounts.ts).
 * - The old shared password (LIGHTROOM_PASSWORD / ADMIN_PASSWORD) is now
 *   only the owner-claim proof and, until the owner account is claimed, a
 *   legacy login so Sabrina is never locked out of her existing library.
 *   Once claimed, the shared password no longer logs anyone in.
 * - Signup is bounded by env: DARKROOM_SIGNUP_MODE (open|allowlist|closed),
 *   DARKROOM_SIGNUP_ALLOWLIST, DARKROOM_MAX_ACCOUNTS. Email verification
 *   and password reset links are single-use tokens (hash stored) sent via
 *   Resend when RESEND_API_KEY + DARKROOM_EMAIL_FROM are set.
 */
export const legacyPassword = () =>
  process.env.LIGHTROOM_PASSWORD || process.env.ADMIN_PASSWORD || "";
/** Back-compat name used by older routes. */
export const password = legacyPassword;
export { isProduction };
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

/* ---------- signup policy (env) ---------- */
export type SignupMode = "open" | "allowlist" | "closed";
export const signupMode = (): SignupMode => {
  const raw = (process.env.DARKROOM_SIGNUP_MODE || "").trim().toLowerCase();
  if (raw === "closed" || raw === "allowlist" || raw === "open") return raw;
  /* Fail closed: with no explicit policy, signup is allowlist-only when
   * an allowlist exists and closed otherwise. Opening signup is an
   * explicit operator choice (DARKROOM_SIGNUP_MODE=open), never the
   * default on a fresh deploy. Owner claim is unaffected. */
  return parseAllowlist(process.env.DARKROOM_SIGNUP_ALLOWLIST).length ? "allowlist" : "closed";
};
export const signupAllowlist = () => parseAllowlist(process.env.DARKROOM_SIGNUP_ALLOWLIST);
/** Total account cap; default 100, DARKROOM_MAX_ACCOUNTS=0 means unlimited. */
export const maxAccounts = (): number => {
  const raw = process.env.DARKROOM_MAX_ACCOUNTS;
  if (raw === undefined || raw.trim() === "") return 100;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 100;
};
export function signupAllowedFor(email: string): boolean {
  const mode = signupMode();
  if (mode === "closed") return false;
  if (mode === "allowlist") {
    const list = signupAllowlist();
    return list.length > 0 && emailAllowed(email, list);
  }
  const list = signupAllowlist();
  return emailAllowed(email, list);
}

/* ---------- email verification / reset delivery ---------- */
export const mailConfigured = () => Boolean(
  (process.env.RESEND_API_KEY || "").trim() &&
  (process.env.DARKROOM_EMAIL_FROM || process.env.EMAIL_FROM || "").trim());
/** Verification is required when mail can actually deliver it, or when
 *  the operator explicitly forces it. Without mail configured, new
 *  accounts are usable immediately rather than locked out forever —
 *  set the Resend env vars to turn verification on. */
export const emailVerificationRequired = () =>
  process.env.DARKROOM_REQUIRE_EMAIL_VERIFICATION === "1" || mailConfigured();

function appBaseUrl(req: Request): string {
  const configured = (process.env.DARKROOM_APP_URL || "").trim().replace(/\/$/, "");
  if (/^https:\/\//.test(configured) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(configured))
    return configured;
  // Never trust Origin for emailed token links: an attacker could
  // trigger a reset email whose link points at their domain and harvest
  // the token when clicked. Configured URL or the canonical deploy only
  // (localhost outside production for dev).
  void req;
  if (!isProduction()) return "http://localhost:3000";
  return "https://photo-darkroom.vercel.app";
}
/** Send a verify/reset link via Resend. Returns false (never throws)
 *  when mail is not configured or delivery fails; callers keep their
 *  response generic either way so addresses cannot be probed. */
export async function sendAuthEmail(
  req: Request, purpose: "verify-email" | "password-reset", email: string, token: string,
): Promise<boolean> {
  if (!mailConfigured()) return false;
  const base = appBaseUrl(req);
  const link = purpose === "verify-email"
    ? `${base}/?verify=${encodeURIComponent(token)}`
    : `${base}/?reset=${encodeURIComponent(token)}`;
  const subject = purpose === "verify-email"
    ? "Verify your Darkroom account" : "Reset your Darkroom password";
  const intro = purpose === "verify-email"
    ? "Confirm this email address for your Darkroom account:"
    : "Choose a new password for your Darkroom account:";
  const expiry = purpose === "verify-email" ? "24 hours" : "1 hour";
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${(process.env.RESEND_API_KEY || "").trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: (process.env.DARKROOM_EMAIL_FROM || process.env.EMAIL_FROM || "").trim(),
        to: [email],
        subject,
        text: `${intro}\n\n${link}\n\nThis link works once and expires in ${expiry}. ` +
          "If you did not ask for it, ignore this email.",
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) logServerError("send-auth-email", { name: "ResendError", code: response.status });
    return response.ok;
  } catch (error) {
    logServerError("send-auth-email", error);
    return false;
  }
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
  const dummy = () => scryptAsync(pw.slice(0, 256), crypto.randomBytes(16), SCRYPT.keylen,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }).catch(() => Buffer.alloc(0));
  if (parts.length !== 6 || parts[0] !== "scrypt" || pw.length > 256) {
    await dummy();
    return false;
  }
  const [, nRaw, rRaw, pRaw, saltB64, hashB64] = parts;
  // Clamp stored parameters: a tampered row must not turn login into a
  // memory/CPU denial of service.
  const n = Number(nRaw), r = Number(rRaw), p = Number(pRaw);
  const salt = Buffer.from(saltB64, "base64");
  const expected = Buffer.from(hashB64, "base64");
  const paramsOk = Number.isInteger(n) && n >= 1024 && n <= 32768 && (n & (n - 1)) === 0 &&
    Number.isInteger(r) && r >= 1 && r <= 16 &&
    Number.isInteger(p) && p >= 1 && p <= 4 &&
    salt.length >= 8 && salt.length <= 64 &&
    expected.length >= 16 && expected.length <= 128;
  if (!paramsOk) { await dummy(); return false; }
  const actual = await scryptAsync(pw, salt, expected.length, { N: n, r, p })
    .catch(() => Buffer.alloc(0));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
/** A valid-format hash of a random password, for unknown-email logins. */
let dummyHash: Promise<string> | null = null;
export const verifyAgainstDummy = (pw: string) => {
  dummyHash ??= hashPassword(crypto.randomBytes(24).toString("base64"));
  return dummyHash.then((h) => verifyPassword(pw, h));
};

const COMMON_PASSWORDS = new Set([
  "password", "password1", "password123", "12345678", "123456789", "qwerty123",
  "letmein123", "darkroom", "darkroom123", "iloveyou", "admin123", "welcome123",
]);
/** Returns an error message, or "" when the password is acceptable. */
export function passwordPolicyError(pw: string, email = ""): string {
  if (pw.length < 10) return "Use a password of at least 10 characters.";
  if (pw.length > 256) return "That password is too long.";
  if (COMMON_PASSWORDS.has(pw.toLowerCase()))
    return "That password is too common. Choose a less guessable one.";
  const local = email.trim().toLowerCase().split("@")[0];
  if (local && pw.toLowerCase() === local)
    return "Do not use your email name as your password.";
  return "";
}

/* ---------- session cookie ---------- */
export const COOKIE = "lightroom_session";
export const cookieOptions = {
  httpOnly: true, sameSite: "lax" as const, path: "/", maxAge: 30 * 24 * 3600,
  secure: isProduction(), priority: "high" as const,
};
export async function currentSessionToken(): Promise<string> {
  return (await cookies()).get(COOKIE)?.value || "";
}
export async function currentUser(): Promise<User | null> {
  const token = await currentSessionToken();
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

/* ---------- CSRF + rate-limit guards for routes ---------- */
/** Returns a 403 response when a mutation is cross-origin, else null. */
export function csrfGuard(req: Request): NextResponse | null {
  if (isSameOriginRequest(req)) return null;
  return NextResponse.json({ error: "That request could not be verified. Reload and try again." },
    { status: 403 });
}
export const tooManyRequests = (retryAfterSeconds: number) => NextResponse.json(
  { error: "Too many tries. Wait a few minutes and try again." },
  { status: 429, headers: { "Retry-After": String(Math.max(1, retryAfterSeconds)) } });

/** Persistent (Neon) fixed-window limit keyed by bucket + IP + identifier.
 *  Consumes one attempt; check `limited` before doing the work. */
export async function rateLimit(
  req: Request, bucket: string, identifier: string, limit: number, windowMs: number,
  cost = 1,
) {
  return consumeRateLimit(bucket, `${clientIp(req)}\0${identifier}`, limit, windowMs, cost);
}
/** Atomic auth-attempt reservation for login/claim/password-change:
 *  the attempt is consumed BEFORE password verification, so concurrent
 *  guesses cannot all slip past a peek. On success release exactly that
 *  reservation; on failure it stays counted. Prior failures are never
 *  erased by a success. */
export async function reserveAuthAttempt(
  req: Request, bucket: string, identifier: string, limit: number,
): Promise<RateLimitResult> {
  return consumeRateLimit(bucket, `${clientIp(req)}\0${identifier}`, limit, 15 * 60 * 1000);
}
export async function releaseAuthAttempt(
  req: Request, bucket: string, identifier: string, reservation: RateLimitResult,
): Promise<void> {
  await releaseRateLimit(bucket, `${clientIp(req)}\0${identifier}`, reservation.windowStart);
}
/** Legacy peek/record/clear helpers kept for compatibility; routes use
 *  reserve/release above. */
export async function authFailureLimit(
  req: Request, bucket: string, identifier: string, limit: number,
) {
  return peekRateLimit(bucket, `${clientIp(req)}\0${identifier}`, limit);
}
export async function recordAuthFailure(
  req: Request, bucket: string, identifier: string, windowMs = 15 * 60 * 1000,
): Promise<void> {
  await consumeRateLimit(bucket, `${clientIp(req)}\0${identifier}`,
    Number.MAX_SAFE_INTEGER, windowMs);
}
export async function clearAuthFailures(
  req: Request, bucket: string, identifier: string,
): Promise<void> {
  await clearRateLimit(bucket, `${clientIp(req)}\0${identifier}`);
}

export const validEmail = (email: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && email.trim().length <= 254;
export const userAgentOf = (req: Request) =>
  (req.headers.get("user-agent") || "").slice(0, 200);
