import { NextResponse } from "next/server";
import { COOKIE, cookieOptions } from "@/lib/auth";
export async function POST() {
  const res = NextResponse.json({ ok: true });
  // Clear with the same flags the session cookie was set with (incl. Secure).
  res.cookies.set(COOKIE, "", { ...cookieOptions, maxAge: 0 });
  return res;
}
