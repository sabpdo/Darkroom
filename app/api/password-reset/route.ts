import { NextResponse } from "next/server";
import {
  csrfGuard, rateLimit, sendAuthEmail, tooManyRequests, validEmail,
} from "@/lib/auth";
import { createAuthToken, findUserByEmail } from "@/lib/accounts";
import { logServerError, readJsonBody } from "@/lib/server-store";
export const dynamic = "force-dynamic";
/* Request a password-reset link: POST { email }. Always answers the
 * same way; a single-use, one-hour token is emailed only when the
 * account exists and mail delivery is configured. */
export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const body = await readJsonBody(req, 16_384);
  const email = "error" in body ? "" : String(body.value.email || "").trim().toLowerCase();
  const ipLimit = await rateLimit(req, "password-reset-ip", "", 10, 3600_000);
  if (ipLimit.limited) return tooManyRequests(ipLimit.retryAfterSeconds);
  const emailLimit = await rateLimit(req, "password-reset", email, 5, 3600_000);
  if (emailLimit.limited) return tooManyRequests(emailLimit.retryAfterSeconds);
  const generic = NextResponse.json({
    ok: true,
    message: "If an account uses that address, a password reset link is on its way.",
  });
  if (!validEmail(email)) return generic;
  try {
    const user = await findUserByEmail(email);
    if (user) {
      const token = await createAuthToken(user.id, "password-reset", 3600_000);
      await sendAuthEmail(req, "password-reset", email, token);
    }
  } catch (e) { logServerError("password-reset", e); }
  return generic;
}
