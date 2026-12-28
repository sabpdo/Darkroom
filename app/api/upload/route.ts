import { NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { isAuthed } from "@/lib/auth";
import { blobConfigured } from "@/lib/server-store";
export const dynamic = "force-dynamic";
// Uploads go to a PRIVATE Blob store only. If the connected store is public,
// the upload is refused rather than silently making an original public.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!blobConfigured())
    return NextResponse.json({ error: "Private photo storage is not connected yet." }, { status: 501 });
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || !file.type.startsWith("image/"))
    return NextResponse.json({ error: "Choose an image file." }, { status: 400 });
  if (file.size > 4_400_000)
    return NextResponse.json({ error: "That photo is too large to upload here. Try a smaller export." }, { status: 413 });
  const safe = file.name.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-80) || "photo.jpg";
  try {
    const blob = await put(`lightroom/${crypto.randomUUID()}-${safe}`, file, {
      access: "private", addRandomSuffix: false, contentType: file.type,
      // Omit token under OIDC (BLOB_STORE_ID) so the SDK can refresh it;
      // pass the static token only when that is how the store was connected.
      ...(process.env.BLOB_READ_WRITE_TOKEN ? { token: process.env.BLOB_READ_WRITE_TOKEN } : {}),
    });
    return NextResponse.json({ pathname: blob.pathname, src: `/api/photo?path=${encodeURIComponent(blob.pathname)}` });
  } catch (e) {
    console.error("private blob upload failed", e);
    return NextResponse.json({ error: "Upload failed. Check that private photo storage is connected, then try again." }, { status: 500 });
  }
}
