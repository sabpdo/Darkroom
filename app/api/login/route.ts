import { NextResponse } from "next/server";
import { COOKIE, cookieOptions, makeToken, passwordMatches, setupNeeded } from "@/lib/auth";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (setupNeeded())
    return NextResponse.json({ error: "This private library is not set up yet." }, { status: 503 });
  const body = await req.json().catch(() => ({}));
  if (!passwordMatches(String(body.password || "")))
    return NextResponse.json({ error: "That password did not match. Try again." }, { status: 401 });
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE, makeToken(), cookieOptions);
  return res;
}
