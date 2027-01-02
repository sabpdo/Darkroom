import { NextResponse } from "next/server";
import {
  csrfGuard, currentSessionToken, currentUser, hashPassword,
  passwordPolicyError, rateLimit, tooManyRequests, verifyPassword,
} from "@/lib/auth";
import { LEGACY_USER_ID, changePassword } from "@/lib/accounts";
import { logServerError, readJsonBody } from "@/lib/server-store";
export const dynamic = "force-dynamic";
/* Change password while signed in: POST { currentPassword, newPassword }.
 * Every other session is revoked; this one stays signed in. */
export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (user.id === LEGACY_USER_ID)
    return NextResponse.json(
      { error: "Claim the owner library first, then change your account password." },
      { status: 403 });
  const limit = await rateLimit(req, "password-change", user.id, 10, 3600_000);
  if (limit.limited) return tooManyRequests(limit.retryAfterSeconds);
  const body = await readJsonBody(req, 16_384);
  if ("error" in body)
    return NextResponse.json({ error: "That request could not be read." }, { status: 400 });
  const current = String(body.value.currentPassword || "");
  const next = String(body.value.newPassword || "");
  const policy = passwordPolicyError(next, user.email);
  if (policy) return NextResponse.json({ error: policy }, { status: 400 });
  if (next === current)
    return NextResponse.json({ error: "Choose a password different from your current one." }, { status: 400 });
  try {
    if (!(await verifyPassword(current, user.passwordHash)))
      return NextResponse.json({ error: "Your current password did not match." }, { status: 401 });
    const ok = await changePassword(
      user.id, user.passwordHash, await hashPassword(next), await currentSessionToken());
    if (!ok)
      return NextResponse.json({ error: "Your password changed in the meantime. Try again." }, { status: 409 });
    return NextResponse.json({ ok: true, message: "Password changed. Other sessions were signed out." });
  } catch (e) {
    logServerError("password-change", e);
    return NextResponse.json({ error: "Changing your password failed. Try again." }, { status: 500 });
  }
}
