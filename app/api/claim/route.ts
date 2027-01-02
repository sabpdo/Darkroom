import { NextResponse } from "next/server";
import {
  COOKIE, authFailureLimit, clearAuthFailures, cookieOptions, csrfGuard,
  hashPassword, legacyPasswordMatches, passwordPolicyError, recordAuthFailure,
  setupNeeded, tooManyRequests, userAgentOf, validEmail, verifyPassword,
} from "@/lib/auth";
import {
  claimOwnerAccount, createSession, findUserByEmail, ownerExists, publicUser,
} from "@/lib/accounts";
import { logServerError, readJsonBody } from "@/lib/server-store";
export const dynamic = "force-dynamic";

/* Claim the existing (pre-accounts) library as the owner account.
 * Proof is the current shared Darkroom password. The claim itself is a
 * single transaction guarded by an advisory lock and a single-use claim
 * row (see claimOwnerAccount): exactly one claim can ever succeed, the
 * legacy library is copied only while the owner's is empty, the legacy
 * row stays as a backup, and legacy/prior sessions are revoked. After
 * claiming, the shared password no longer logs anyone in. */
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
  const legacyPw = String(body.value.legacyPassword || "");
  if (!validEmail(email))
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  const policy = passwordPolicyError(pw, email);
  if (policy) return NextResponse.json({ error: policy }, { status: 400 });

  const failures = await authFailureLimit(req, "claim", email, 8);
  if (failures.limited) return tooManyRequests(failures.retryAfterSeconds);
  const ipFailures = await authFailureLimit(req, "claim-ip", "", 20);
  if (ipFailures.limited) return tooManyRequests(ipFailures.retryAfterSeconds);

  if (await ownerExists().catch(() => false))
    return NextResponse.json({ error: "The owner library has already been claimed." }, { status: 409 });
  if (!legacyPasswordMatches(legacyPw)) {
    await recordAuthFailure(req, "claim", email);
    await recordAuthFailure(req, "claim-ip", "");
    return NextResponse.json(
      { error: "That current Darkroom password did not match, so nothing was claimed." },
      { status: 401 });
  }
  try {
    const existing = await findUserByEmail(email);
    if (existing && !(await verifyPassword(pw, existing.passwordHash))) {
      await recordAuthFailure(req, "claim", email);
      return NextResponse.json(
        { error: "Those details did not match an account that can claim the library." },
        { status: 409 });
    }
    const { user, migrated } = await claimOwnerAccount({
      email,
      passwordHash: existing ? existing.passwordHash : await hashPassword(pw),
      existingUserId: existing?.id,
      expectedPasswordHash: existing?.passwordHash,
    });
    await clearAuthFailures(req, "claim", email);
    const res = NextResponse.json({ ok: true, user: publicUser(user), migrated });
    res.cookies.set(COOKIE, await createSession(user.id, { userAgent: userAgentOf(req) }), cookieOptions);
    return res;
  } catch (e: any) {
    if (e?.message === "owner-claimed")
      return NextResponse.json({ error: "The owner library has already been claimed." }, { status: 409 });
    if (e?.message === "claim-password-mismatch")
      return NextResponse.json(
        { error: "Those details did not match an account that can claim the library." },
        { status: 409 });
    logServerError("claim", e);
    return NextResponse.json({ error: "Claiming failed. Your existing library is unchanged." }, { status: 500 });
  }
}
