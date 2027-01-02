import { NextResponse } from "next/server";
import {
  COOKIE, cookieOptions, csrfGuard, currentSessionToken, currentUser,
} from "@/lib/auth";
import { listSessions, revokeSessions } from "@/lib/accounts";
import { logServerError, readJsonBody } from "@/lib/server-store";
export const dynamic = "force-dynamic";
/* GET: list this account's sessions. POST { action }:
 * "revoke-others" signs out everywhere else, "revoke-all" everywhere
 * including here. */
export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  try {
    return NextResponse.json({
      sessions: await listSessions(user.id, await currentSessionToken()),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    logServerError("list-sessions", e);
    return NextResponse.json({ error: "Sessions could not be loaded." }, { status: 500 });
  }
}
export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  const body = await readJsonBody(req, 4096);
  const action = "error" in body ? "" : String(body.value.action || "");
  if (action !== "revoke-others" && action !== "revoke-all")
    return NextResponse.json({ error: "Choose which sessions to sign out." }, { status: 400 });
  try {
    const token = await currentSessionToken();
    const revoked = await revokeSessions(user.id,
      action === "revoke-others" ? { keepToken: token } : {});
    const res = NextResponse.json({ ok: true, revoked });
    if (action === "revoke-all")
      res.cookies.set(COOKIE, "", { ...cookieOptions, maxAge: 0 });
    return res;
  } catch (e) {
    logServerError("revoke-sessions", e);
    return NextResponse.json({ error: "Sessions could not be signed out. Try again." }, { status: 500 });
  }
}
