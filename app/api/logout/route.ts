import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { COOKIE, cookieOptions } from "@/lib/auth";
import { deleteSession } from "@/lib/accounts";
export async function POST() {
  const token = (await cookies()).get(COOKIE)?.value || "";
  try { await deleteSession(token); } catch { /* cookie cleared regardless */ }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE, "", { ...cookieOptions, maxAge: 0 });
  return res;
}
