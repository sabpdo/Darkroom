import { NextResponse } from "next/server";
import {
  csrfGuard, hashPassword, passwordPolicyError, rateLimit, tooManyRequests,
} from "@/lib/auth";
import { resetPasswordWithToken } from "@/lib/accounts";
import { logServerError, readJsonBody } from "@/lib/server-store";
export const dynamic = "force-dynamic";
/* Finish a reset: POST { token, password }. Consuming the token,
 * changing the password, and revoking every session happen atomically. */
export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const limit = await rateLimit(req, "password-reset-confirm", "", 20, 3600_000);
  if (limit.limited) return tooManyRequests(limit.retryAfterSeconds);
  const body = await readJsonBody(req, 16_384);
  if ("error" in body)
    return NextResponse.json({ error: "That link could not be used." }, { status: 400 });
  const pw = String(body.value.password || "");
  const policy = passwordPolicyError(pw);
  if (policy) return NextResponse.json({ error: policy }, { status: 400 });
  try {
    const ok = await resetPasswordWithToken(
      String(body.value.token || ""), await hashPassword(pw));
    if (!ok)
      return NextResponse.json(
        { error: "That reset link is no longer valid. Ask for a new one." }, { status: 400 });
    return NextResponse.json({
      ok: true, message: "Password changed. Log in with your new password.",
    });
  } catch (e) {
    logServerError("password-reset-confirm", e);
    return NextResponse.json({ error: "That link could not be used. Try again." }, { status: 500 });
  }
}
