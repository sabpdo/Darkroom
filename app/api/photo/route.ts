import { NextResponse } from "next/server";
import { get } from "@vercel/blob";
import { isAuthed } from "@/lib/auth";
export const dynamic = "force-dynamic";
// Private originals are only ever served through this locked route.
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "Locked." }, { status: 401 });
  const path = new URL(req.url).searchParams.get("path") || "";
  if (!path.startsWith("lightroom/") || path.includes(".."))
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  try {
    const result = await get(path, {
      access: "private",
      ...(process.env.BLOB_READ_WRITE_TOKEN ? { token: process.env.BLOB_READ_WRITE_TOKEN } : {}),
    });
    if (!result || result.statusCode !== 200 || !result.stream)
      return NextResponse.json({ error: "Not found." }, { status: 404 });
    return new Response(result.stream, {
      headers: {
        "Content-Type": result.blob.contentType || "image/jpeg",
        "Cache-Control": "private, max-age=3600",
        "Content-Disposition": "inline",
        // An uploaded SVG must never run script in this origin if opened
        // directly; sandboxing does not affect <img> display.
        "Content-Security-Policy": "sandbox",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "That photo could not be loaded." }, { status: 500 });
  }
}
