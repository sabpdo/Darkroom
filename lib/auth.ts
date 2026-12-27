import crypto from "crypto";
import { cookies } from "next/headers";

// Password comes only from the environment. Nothing real is hardcoded or recorded.
// LIGHTROOM_PASSWORD is preferred; ADMIN_PASSWORD is accepted so the same value
// used for the photography admin can be reused if Sabrina chooses.
export const password = () => process.env.LIGHTROOM_PASSWORD || process.env.ADMIN_PASSWORD || "";
export const isProduction = () => process.env.NODE_ENV === "production";
// Fail closed in production when no password is set. In local development only,
// a preview login is allowed so the app can be tried before env vars exist.
export const setupNeeded = () => !password() && isProduction();
const secret = () => password() || (isProduction() ? "" : "local-preview-only");
export const COOKIE = "lightroom_session";

export function makeToken() {
  const exp = Date.now() + 7 * 864e5;
  const sig = crypto.createHmac("sha256", secret()).update(String(exp)).digest("hex");
  return `${exp}.${sig}`;
}
export function passwordMatches(given: string) {
  const want = password();
  if (!want) return !isProduction(); // local preview only
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(want).digest();
  return crypto.timingSafeEqual(a, b);
}
export async function isAuthed() {
  if (!secret()) return false;
  const t = (await cookies()).get(COOKIE)?.value || "";
  const [exp, sig] = t.split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const want = crypto.createHmac("sha256", secret()).update(exp).digest("hex");
  return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
export const cookieOptions = {
  httpOnly: true, sameSite: "lax" as const, path: "/", maxAge: 7 * 86400,
  secure: isProduction(),
};
