import { NextResponse } from "next/server";
import {
  COOKIE, cookieOptions, hashPassword, legacyPassword, setupNeeded, validEmail,
} from "@/lib/auth";
import { LEGACY_USER_ID, countUsers, createSession, createUser, getUserLibrary, publicUser } from "@/lib/accounts";
export const dynamic = "force-dynamic";

/* Create an account. New accounts get their own empty library and cannot
 * publish to the portfolio. The very first account on a fresh install
 * with no legacy password becomes the owner; when a legacy library
 * exists, ownership only comes from the claim flow. */
export async function POST(req: Request) {
  if (setupNeeded())
    return NextResponse.json({ error: "Darkroom is not set up yet." }, { status: 503 });
  const body = await req.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const pw = String(body.password || "");
  if (!validEmail(email))
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  if (pw.length < 8)
    return NextResponse.json({ error: "Use a password of at least 8 characters." }, { status: 400 });
  try {
    // Bootstrap owner only on a truly fresh install: no accounts, no
    // legacy password, and no pre-accounts library waiting to be claimed.
    const legacy = await getUserLibrary(LEGACY_USER_ID).catch(() => null);
    const isOwner = (await countUsers()) === 0 && !legacyPassword()
      && !legacy?.photos.length && !legacy?.collections.length;
    const user = await createUser(email, await hashPassword(pw), isOwner);
    const res = NextResponse.json({ ok: true, user: publicUser(user) });
    res.cookies.set(COOKIE, await createSession(user.id), cookieOptions);
    return res;
  } catch (e: any) {
    if (e?.message === "email-taken")
      return NextResponse.json({ error: "An account with that email already exists. Log in instead." }, { status: 409 });
    console.error("signup failed", e);
    return NextResponse.json({ error: "Your account could not be created. Try again." }, { status: 500 });
  }
}
