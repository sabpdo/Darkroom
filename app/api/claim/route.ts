import { NextResponse } from "next/server";
import {
  COOKIE, cookieOptions, hashPassword, legacyPasswordMatches,
  rateLimited, recordAuthFailure, setupNeeded, validEmail, verifyPassword,
} from "@/lib/auth";
import {
  createSession, createUser, findUserByEmail, makeOwner,
  migrateLegacyLibrary, ownerExists, publicUser,
} from "@/lib/accounts";
export const dynamic = "force-dynamic";

/* Claim the existing (pre-accounts) library as the owner account.
 * Proof is the current shared Darkroom password. The legacy library is
 * copied to the owner account; the legacy row stays as a backup. After
 * claiming, the shared password no longer logs anyone in. If an account
 * with that email already exists, its password must match and it is
 * upgraded to owner instead of creating a second account. */
export async function POST(req: Request) {
  if (setupNeeded())
    return NextResponse.json({ error: "Darkroom is not set up yet." }, { status: 503 });
  const body = await req.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const pw = String(body.password || "");
  const legacyPw = String(body.legacyPassword || "");
  if (!validEmail(email))
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  if (pw.length < 8)
    return NextResponse.json({ error: "Use a new password of at least 8 characters." }, { status: 400 });
  if (rateLimited("claim"))
    return NextResponse.json({ error: "Too many tries. Wait a few minutes and try again." }, { status: 429 });
  if (await ownerExists())
    return NextResponse.json({ error: "The owner library has already been claimed." }, { status: 409 });
  if (!legacyPasswordMatches(legacyPw)) {
    recordAuthFailure("claim");
    return NextResponse.json(
      { error: "That current Darkroom password did not match, so nothing was claimed." },
      { status: 401 });
  }
  try {
    let user = await findUserByEmail(email);
    if (user) {
      if (!(await verifyPassword(pw, user.passwordHash)))
        return NextResponse.json(
          { error: "An account with that email exists. Enter its password to make it the owner account." },
          { status: 409 });
      await makeOwner(user.id);
      user = { ...user, isOwner: true };
    } else {
      user = await createUser(email, await hashPassword(pw), true);
    }
    const migrated = await migrateLegacyLibrary(user.id);
    const res = NextResponse.json({ ok: true, user: publicUser(user), migrated });
    res.cookies.set(COOKIE, await createSession(user.id), cookieOptions);
    return res;
  } catch (e) {
    console.error("claim failed", e);
    return NextResponse.json({ error: "Claiming failed. Your existing library is unchanged." }, { status: 500 });
  }
}
