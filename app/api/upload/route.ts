import { NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { currentUser } from "@/lib/auth";
import { LEGACY_USER_ID } from "@/lib/accounts";
import { blobConfigured } from "@/lib/server-store";
export const dynamic = "force-dynamic";
/* Uploads go to a PRIVATE Blob store only, under the account's own
 * prefix (lightroom/users/<userId>/). The legacy session keeps the old
 * lightroom/ prefix so those paths stay owner paths after claiming. */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!blobConfigured())
    return NextResponse.json({ error: "Private photo storage is not connected yet." }, { status: 501 });
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || !file.type.startsWith("image/"))
    return NextResponse.json({ error: "Choose an image file." }, { status: 400 });
  if (file.size > 4_400_000)
    return NextResponse.json({ error: "That photo is too large to upload here. Try a smaller export." }, { status: 413 });
  const safe = file.name.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-80) || "photo.jpg";
  const prefix = user.id === LEGACY_USER_ID ? "lightroom" : `lightroom/users/${user.id}`;
  try {
    const blob = await put(`${prefix}/${crypto.randomUUID()}-${safe}`, file, {
      access: "private", addRandomSuffix: false, contentType: file.type,
      ...(process.env.BLOB_READ_WRITE_TOKEN ? { token: process.env.BLOB_READ_WRITE_TOKEN } : {}),
    });
    return NextResponse.json({ pathname: blob.pathname, src: `/api/photo?path=${encodeURIComponent(blob.pathname)}` });
  } catch (e) {
    console.error("private blob upload failed", e);
    return NextResponse.json({ error: "Upload failed. Check that private photo storage is connected, then try again." }, { status: 500 });
  }
}
