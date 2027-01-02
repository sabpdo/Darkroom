import { NextResponse } from "next/server";
import {
  csrfGuard, rateLimit, sendAuthEmail, tooManyRequests, validEmail,
} from "@/lib/auth";
import { createAuthToken, findUserByEmail } from "@/lib/accounts";
import { logServerError, readJsonBody } from "@/lib/server-store";
export const dynamic = "force-dynamic";
/* Resend a verification link: POST { email }. Always answers the same
 * way so registered addresses cannot be probed. */
export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const body = await readJsonBody(req, 16_384);
  const email = "error" in body ? "" : String(body.value.email || "").trim().toLowerCase();
  const limit = await rateLimit(req, "verify-resend", email, 5, 3600_000);
  if (limit.limited) return tooManyRequests(limit.retryAfterSeconds);
  const generic = NextResponse.json({
    ok: true,
    message: "If that address needs verification, a new link is on its way.",
  });
  if (!validEmail(email)) return generic;
  try {
    const user = await findUserByEmail(email);
    if (user && !user.emailVerified) {
      const token = await createAuthToken(user.id, "verify-email", 24 * 3600_000);
      await sendAuthEmail(req, "verify-email", email, token);
    }
  } catch (e) { logServerError("verify-resend", e); }
  return generic;
}
