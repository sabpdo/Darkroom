import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { cloudConfigured, getLibrary, saveLibrary } from "@/lib/server-store";
export const dynamic = "force-dynamic";
export async function GET() {
  if (!(await isAuthed())) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!cloudConfigured()) return NextResponse.json({ configured: false, library: null });
  try { return NextResponse.json({ configured: true, library: await getLibrary() }); }
  catch { return NextResponse.json({ error: "Your library could not be loaded. Try again." }, { status: 500 }); }
}
export async function PUT(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!cloudConfigured()) return NextResponse.json({ error: "Cloud saving is not connected yet." }, { status: 501 });
  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.photos) || !Array.isArray(body.collections))
    return NextResponse.json({ error: "That library could not be saved." }, { status: 400 });
  try { await saveLibrary(body); return NextResponse.json({ ok: true }); }
  catch { return NextResponse.json({ error: "Saving failed. Your last saved library is unchanged." }, { status: 500 }); }
}
