import { NextResponse } from "next/server";
import { csrfGuard, rateLimit, tooManyRequests } from "@/lib/auth";
import { verifyEmailWithToken } from "@/lib/accounts";
import { logServerError, readJsonBody } from "@/lib/server-store";
export const dynamic = "force-dynamic";
/* Consume a single-use verification token: POST { token }. */
export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const limit = await rateLimit(req, "verify-email", "", 20, 3600_000);
  if (limit.limited) return tooManyRequests(limit.retryAfterSeconds);
  const body = await readJsonBody(req, 16_384);
  if ("error" in body)
    return NextResponse.json({ error: "That link could not be used." }, { status: 400 });
  try {
    const ok = await verifyEmailWithToken(String(body.value.token || ""));
    if (!ok)
      return NextResponse.json(
        { error: "That verification link is no longer valid. Log in to get a new one." },
        { status: 400 });
    return NextResponse.json({ ok: true, message: "Email verified. You can log in now." });
  } catch (e) {
    logServerError("verify-email", e);
    return NextResponse.json({ error: "That link could not be used. Try again." }, { status: 500 });
  }
}
