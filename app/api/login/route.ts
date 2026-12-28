import { NextResponse } from "next/server";
import {
  COOKIE, clearAuthFailures, cookieOptions, legacyPassword,
  legacyPasswordMatches, rateLimited, recordAuthFailure, setupNeeded,
  verifyAgainstDummy, verifyPassword,
} from "@/lib/auth";
import {
  LEGACY_USER_ID, createSession, findUserByEmail, legacyUser,
  ownerExists, publicUser,
} from "@/lib/accounts";
export const dynamic = "force-dynamic";

/* Two ways in:
 * - account login: { email, password }
 * - legacy login:  { legacy: true, password } with the old shared
 *   Darkroom password. Only works until the owner account is claimed,
 *   so Sabrina keeps access to her existing library in the meantime. */
export async function POST(req: Request) {
  if (setupNeeded())
    return NextResponse.json({ error: "Darkroom is not set up yet." }, { status: 503 });
  const body = await req.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const pw = String(body.password || "");
  const key = email || "legacy";
  if (rateLimited(key))
    return NextResponse.json({ error: "Too many tries. Wait a few minutes and try again." }, { status: 429 });

  if (body.legacy || !email) {
    if (await ownerExists())
      return NextResponse.json(
        { error: "The owner library has been claimed. Log in with your account email and password." },
        { status: 403 });
    if (!legacyPasswordMatches(pw)) {
      recordAuthFailure(key);
      return NextResponse.json({ error: "That password did not match. Try again." }, { status: 401 });
    }
    clearAuthFailures(key);
    const res = NextResponse.json({ ok: true, user: publicUser(legacyUser()), claimAvailable: true });
    res.cookies.set(COOKIE, await createSession(LEGACY_USER_ID), cookieOptions);
    return res;
  }

  const user = await findUserByEmail(email).catch(() => null);
  const ok = user ? await verifyPassword(pw, user.passwordHash)
    : await verifyAgainstDummy(pw).then(() => false);
  if (!user || !ok) {
    recordAuthFailure(key);
    return NextResponse.json({ error: "That email and password did not match. Try again." }, { status: 401 });
  }
  clearAuthFailures(key);
  const res = NextResponse.json({ ok: true, user: publicUser(user) });
  res.cookies.set(COOKIE, await createSession(user.id), cookieOptions);
  return res;
}
