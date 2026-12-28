import { NextResponse } from "next/server";
import { get } from "@vercel/blob";
import { currentUser } from "@/lib/auth";
export const dynamic = "force-dynamic";
/* Private originals are only ever served through this locked route, and
 * only to the account that owns the path:
 * - account uploads live under lightroom/users/<userId>/
 * - pre-accounts uploads live under lightroom/<file> and belong to the
 *   owner (including the legacy session before claiming). */
function canAccessPhotoPath(user: { id: string; isOwner: boolean }, path: string): boolean {
  if (!path.startsWith("lightroom/") || path.includes("..")) return false;
  if (path.startsWith(`lightroom/users/${user.id}/`)) return true;
  if (path.startsWith("lightroom/users/")) return false;
  return user.isOwner;
}
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  const path = new URL(req.url).searchParams.get("path") || "";
  if (!path.startsWith("lightroom/") || path.includes(".."))
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (!canAccessPhotoPath(user, path))
    return NextResponse.json({ error: "That photo belongs to another account." }, { status: 403 });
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
        "Content-Security-Policy": "sandbox",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "That photo could not be loaded." }, { status: 500 });
  }
}
