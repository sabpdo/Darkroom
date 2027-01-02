import { NextResponse } from "next/server";
import {
  COOKIE, cookieOptions, csrfGuard, emailVerificationRequired, hashPassword,
  legacyPassword, maxAccounts, passwordPolicyError, rateLimit, sendAuthEmail,
  setupNeeded, signupAllowedFor, tooManyRequests, userAgentOf, validEmail,
} from "@/lib/auth";
import {
  LEGACY_USER_ID, createAuthToken, createSession, createUser, getUserLibrary,
  publicUser,
} from "@/lib/accounts";
import { logServerError, readJsonBody } from "@/lib/server-store";
export const dynamic = "force-dynamic";

/* Create an account. Bounded by DARKROOM_SIGNUP_MODE /
 * DARKROOM_SIGNUP_ALLOWLIST / DARKROOM_MAX_ACCOUNTS, rate-limited per IP
 * and email, and email-verified when mail delivery is configured.
 * New accounts get their own empty library and cannot publish. The very
 * first account on a fresh install with no legacy password becomes the
 * owner (decided atomically in createUser); when a legacy library
 * exists, ownership only comes from the claim flow. */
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
  if (!validEmail(email))
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  const policy = passwordPolicyError(pw, email);
  if (policy) return NextResponse.json({ error: policy }, { status: 400 });

  const ipLimit = await rateLimit(req, "signup-ip", "", 10, 3600_000);
  if (ipLimit.limited) return tooManyRequests(ipLimit.retryAfterSeconds);
  const emailLimit = await rateLimit(req, "signup-email", email, 5, 3600_000);
  if (emailLimit.limited) return tooManyRequests(emailLimit.retryAfterSeconds);

  if (!signupAllowedFor(email))
    return NextResponse.json(
      { error: "New accounts are not open for that email address." }, { status: 403 });

  try {
    // Bootstrap owner only on a truly fresh install: no legacy password
    // and no pre-accounts library waiting to be claimed. createUser
    // re-checks "no accounts yet" inside its transaction.
    // Fail closed: if the legacy library cannot be read we cannot prove
    // this is a fresh install, so nobody bootstraps as owner.
    let legacy;
    try { legacy = await getUserLibrary(LEGACY_USER_ID); }
    catch (e) {
      logServerError("signup-legacy-check", e);
      return NextResponse.json(
        { error: "Signup is temporarily unavailable. Try again in a moment." },
        { status: 503 });
    }
    const bootstrapOwner = !legacyPassword()
      && !legacy.photos.length && !legacy.collections.length;
    const verificationRequired = emailVerificationRequired();
    const user = await createUser(email, await hashPassword(pw), false, {
      emailVerified: !verificationRequired,
      maxAccounts: maxAccounts(),
      bootstrapOwner,
    });
    if (verificationRequired && !user.emailVerified) {
      const token = await createAuthToken(user.id, "verify-email", 24 * 3600_000);
      await sendAuthEmail(req, "verify-email", email, token);
      return NextResponse.json({
        ok: true, user: publicUser(user), verificationRequired: true,
        message: "Check your email to verify your account, then log in.",
      });
    }
    const res = NextResponse.json({
      ok: true, user: publicUser(user), verificationRequired: false,
    });
    res.cookies.set(COOKIE,
      await createSession(user.id, { userAgent: userAgentOf(req) }), cookieOptions);
    return res;
  } catch (e: any) {
    if (e?.message === "signup-quota")
      return NextResponse.json(
        { error: "Darkroom is not accepting new accounts right now." }, { status: 403 });
    if (e?.message === "email-taken")
      // Generic on purpose: do not confirm whether an address is registered.
      return NextResponse.json(
        { error: "That account could not be created. Try logging in, or reset your password." },
        { status: 409 });
    logServerError("signup", e);
    return NextResponse.json({ error: "Your account could not be created. Try again." }, { status: 500 });
  }
}
