import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { accountStoreAvailable, getUserLibrary, saveUserLibrary } from "@/lib/accounts";
export const dynamic = "force-dynamic";
/* Each account reads and writes only its own library row. */
export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!accountStoreAvailable()) return NextResponse.json({ configured: false, library: null });
  try { return NextResponse.json({ configured: true, library: await getUserLibrary(user.id) }); }
  catch { return NextResponse.json({ error: "Your catalog could not be loaded. Try again." }, { status: 500 }); }
}
export async function PUT(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!accountStoreAvailable())
    return NextResponse.json({ error: "Account saving is not connected yet." }, { status: 501 });
  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.photos) || !Array.isArray(body.collections))
    return NextResponse.json({ error: "That catalog could not be saved." }, { status: 400 });
  try { await saveUserLibrary(user.id, body); return NextResponse.json({ ok: true }); }
  catch { return NextResponse.json({ error: "Saving failed. Your last saved catalog is unchanged." }, { status: 500 }); }
}
