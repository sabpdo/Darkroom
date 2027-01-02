import { NextResponse } from "next/server";
import { put, putImage } from "@vercel/blob";
import { csrfGuard, currentUser, rateLimit, tooManyRequests } from "@/lib/auth";
import {
  LEGACY_USER_ID, cleanupExpiredUploads, deletePrivateBlobs,
  releaseUploadReservation, reserveUpload,
} from "@/lib/accounts";
import {
  blobConfigured, canAccessPhotoPath, imageWithinLimits, isSvgBytes,
  logServerError, mapBounded, readJsonBody, sniffImage, thumbnailPath,
  THUMBNAIL_WIDTHS,
} from "@/lib/server-store";
export const dynamic = "force-dynamic";

/* Uploads go to a PRIVATE Blob store only, under the account's own
 * prefix (lightroom/users/<userId>/). The legacy session keeps the old
 * lightroom/ prefix so those paths stay owner paths after claiming.
 *
 * The file is identified by magic bytes — never the declared MIME type —
 * SVG (script-bearing) is rejected, and dimensions/frames are capped so
 * a small file cannot declare a gigapixel canvas. Stored content type
 * and extension come from the sniffed format. Thumbnail derivatives are
 * generated when OIDC blob auth is available (best effort). */
const MAX_UPLOAD_BYTES = 4_400_000;
const privateToken = () =>
  process.env.BLOB_READ_WRITE_TOKEN ? { token: process.env.BLOB_READ_WRITE_TOKEN } : {};
const maxPixels = () => {
  const value = Number(process.env.DARKROOM_MAX_IMAGE_PIXELS || 0);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
};
/* Per-account storage quota. Default 2 GB (owner 20 GB) so open signup
 * can never fill the blob store unbounded; set
 * DARKROOM_USER_STORAGE_MAX_BYTES=0 explicitly to disable, or any
 * positive byte count to override for every account. */
const storageQuota = (isOwner: boolean) => {
  const raw = process.env.DARKROOM_USER_STORAGE_MAX_BYTES;
  if (raw !== undefined && raw.trim() !== "") {
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0) return Math.floor(value);
  }
  return isOwner ? 20_000_000_000 : 2_000_000_000;
};

export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!blobConfigured())
    return NextResponse.json({ error: "Private photo storage is not connected yet." }, { status: 501 });
  const limit = await rateLimit(req, "upload", user.id, 120, 3600_000);
  if (limit.limited) return tooManyRequests(limit.retryAfterSeconds);

  const declaredRaw = req.headers.get("content-length");
  if (!declaredRaw)
    return NextResponse.json({ error: "That upload could not be measured. Try again." }, { status: 411 });
  const declared = Number(declaredRaw);
  if (!Number.isFinite(declared) || declared > MAX_UPLOAD_BYTES + 65536)
    return NextResponse.json({ error: "That photo is too large to upload here. Try a smaller export." }, { status: 413 });
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File))
    return NextResponse.json({ error: "Choose an image file." }, { status: 400 });
  if (file.size > MAX_UPLOAD_BYTES)
    return NextResponse.json({ error: "That photo is too large to upload here. Try a smaller export." }, { status: 413 });
  const bytes = Buffer.from(await file.arrayBuffer());
  if (isSvgBytes(bytes))
    return NextResponse.json({ error: "SVG files cannot be uploaded as photos." }, { status: 415 });
  const sniffed = sniffImage(bytes);
  if (!sniffed)
    return NextResponse.json({ error: "That file is not a recognised photo format." }, { status: 415 });
  if (!imageWithinLimits(sniffed, maxPixels()))
    return NextResponse.json({ error: "That photo's dimensions are too large to store here." }, { status: 413 });

  const quota = storageQuota(user.isOwner);
  const base = file.name.replace(/\.[^.]*$/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(-60) || "photo";
  const prefix = user.id === LEGACY_USER_ID ? "lightroom" : `lightroom/users/${user.id}`;
  const pathname = `${prefix}/${crypto.randomUUID()}-${base}.${sniffed.extension}`;
  // Reserve quota/tracking atomically before bytes move; fail closed if
  // accounting is unavailable rather than uploading untracked.
  let reserved = false;
  try { reserved = await reserveUpload(user.id, pathname, bytes.length, quota); }
  catch (e) {
    logServerError("upload-reserve", e);
    return NextResponse.json({ error: "Upload failed. Try again in a moment." }, { status: 503 });
  }
  if (!reserved)
    return NextResponse.json(
      { error: "Your photo storage is full. Delete some photos and try again." },
      { status: 413 });
  let uploaded = false;
  try {
    const blob = await put(pathname, bytes, {
      access: "private", addRandomSuffix: false, contentType: sniffed.contentType,
      ...privateToken(),
    });
    uploaded = true;
    // Thumbnail derivatives via Vercel image optimisation (OIDC only;
    // a static token cannot call it). Failure never fails the upload —
    // the photo proxy falls back to the original.
    if (process.env.BLOB_STORE_ID && !process.env.BLOB_READ_WRITE_TOKEN &&
        ["image/jpeg", "image/png", "image/webp", "image/avif"].includes(sniffed.contentType)) {
      await mapBounded(THUMBNAIL_WIDTHS, 2, async (width) => {
        if (sniffed.width <= width) return;
        await putImage(thumbnailPath(blob.pathname, width), bytes, {
          access: "private", addRandomSuffix: false,
          optimizeImage: { width, format: "webp", quality: 75 },
        });
      }).catch((e) => logServerError("upload-thumbnails", e));
    }
    await cleanupExpiredUploads(24 * 3600 * 1000, 5);
    return NextResponse.json({
      pathname: blob.pathname,
      src: `/api/photo?path=${encodeURIComponent(blob.pathname)}`,
      width: sniffed.width, height: sniffed.height, contentType: sniffed.contentType,
    });
  } catch (e) {
    if (uploaded) await deletePrivateBlobs([pathname]).catch(() => {});
    else await releaseUploadReservation(pathname);
    logServerError("upload", e);
    return NextResponse.json({ error: "Upload failed. Check that private photo storage is connected, then try again." }, { status: 500 });
  }
}

/* Delete one of your own private blobs: DELETE { pathname }. */
export async function DELETE(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  const body = await readJsonBody(req, 4096);
  const pathname = "error" in body ? "" : String(body.value.pathname || "");
  if (!canAccessPhotoPath(user, pathname))
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  await deletePrivateBlobs([pathname]);
  return NextResponse.json({ ok: true });
}
