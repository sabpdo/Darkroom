import { NextResponse } from "next/server";
import { COOKIE, cookieOptions, csrfGuard, currentSessionToken } from "@/lib/auth";
import { deleteSession } from "@/lib/accounts";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const token = await currentSessionToken();
  try { await deleteSession(token); } catch { /* cookie cleared regardless */ }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE, "", { ...cookieOptions, maxAge: 0 });
  return res;
}
