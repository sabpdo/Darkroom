import { NextResponse } from "next/server";
import {
  COOKIE, authFailureLimit, clearAuthFailures, cookieOptions, csrfGuard,
  emailVerificationRequired, legacyPasswordMatches, recordAuthFailure,
  sendAuthEmail, setupNeeded, tooManyRequests, userAgentOf,
  verifyAgainstDummy, verifyPassword,
} from "@/lib/auth";
import {
  LEGACY_USER_ID, createAuthToken, createSession, findUserByEmail, legacyUser,
  ownerExists, publicUser, touchLastLogin,
} from "@/lib/accounts";
import { logServerError, readJsonBody } from "@/lib/server-store";
export const dynamic = "force-dynamic";

/* Two ways in:
 * - account login: { email, password }
 * - legacy login:  { legacy: true, password } with the old shared
 *   Darkroom password. Only works until the owner account is claimed,
 *   so Sabrina keeps access to her existing library in the meantime.
 * Failures are counted in a persistent (Neon) rate limiter keyed by
 * IP + account; error text never reveals whether an email exists. */
export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  if (setupNeeded())
    return NextResponse.json({ error: "Darkroom is not set up yet." }, { status: 503 });
  const body = await readJsonBody(req, 16_384);
  if ("error" in body)
    return NextResponse.json({ error: "That request could not be read." }, { status: 400 });
  const email = String(body.value.email || "").trim().toLowerCase();
  const pw = String(body.value.password || "");
  const identifier = email || "legacy";

  const failures = await authFailureLimit(req, "login", identifier, 10);
  if (failures.limited) return tooManyRequests(failures.retryAfterSeconds);
  const ipFailures = await authFailureLimit(req, "login-ip", "", 30);
  if (ipFailures.limited) return tooManyRequests(ipFailures.retryAfterSeconds);

  try {
    if (body.value.legacy || !email) {
      if (await ownerExists())
        return NextResponse.json(
          { error: "Log in with your account email and password." }, { status: 403 });
      if (!legacyPasswordMatches(pw)) {
        await recordAuthFailure(req, "login", identifier);
        await recordAuthFailure(req, "login-ip", "");
        return NextResponse.json({ error: "That password did not match. Try again." }, { status: 401 });
      }
      await clearAuthFailures(req, "login", identifier);
      const res = NextResponse.json({ ok: true, user: publicUser(legacyUser()), claimAvailable: true });
      res.cookies.set(COOKIE, await createSession(LEGACY_USER_ID, { userAgent: userAgentOf(req) }), cookieOptions);
      return res;
    }

    const user = await findUserByEmail(email).catch(() => null);
    const ok = user ? await verifyPassword(pw, user.passwordHash)
      : await verifyAgainstDummy(pw).then(() => false);
    if (!user || !ok) {
      await recordAuthFailure(req, "login", identifier);
      await recordAuthFailure(req, "login-ip", "");
      return NextResponse.json({ error: "That email and password did not match. Try again." }, { status: 401 });
    }
    if (!user.emailVerified && emailVerificationRequired()) {
      // Correct password, unverified address: send a fresh link (the
      // token creation invalidates older ones) and explain.
      const token = await createAuthToken(user.id, "verify-email", 24 * 3600_000);
      await sendAuthEmail(req, "verify-email", email, token);
      return NextResponse.json(
        { error: "Verify your email first — a new verification link is on its way.",
          verificationRequired: true },
        { status: 403 });
    }
    await clearAuthFailures(req, "login", identifier);
    await touchLastLogin(user.id).catch(() => {});
    const res = NextResponse.json({ ok: true, user: publicUser(user) });
    res.cookies.set(COOKIE, await createSession(user.id, { userAgent: userAgentOf(req) }), cookieOptions);
    return res;
  } catch (e) {
    logServerError("login", e);
    return NextResponse.json({ error: "Logging in failed. Try again." }, { status: 500 });
  }
}
