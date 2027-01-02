import { NextResponse } from "next/server";
import { get, putImage } from "@vercel/blob";
import { currentUser } from "@/lib/auth";
import {
  canAccessPhotoPath, ifNoneMatchMatches, isPhotoPath, logServerError,
  makeEtag, parseThumbnailWidth, thumbnailPath,
} from "@/lib/server-store";
export const dynamic = "force-dynamic";

/* Private originals are only ever served through this locked route, and
 * only to the account that owns the path:
 * - account uploads live under lightroom/users/<userId>/
 * - pre-accounts uploads live under lightroom/<file> and belong to the
 *   owner (including the legacy session before claiming).
 *
 * Responses carry an ETag and private revalidate-always caching;
 * If-None-Match
 * gets a 304 without touching blob storage. ?w=320|640|1024 (or
 * ?thumb=1) serves a stored WebP thumbnail derivative, generating it on
 * first use when OIDC blob auth allows, and falls back to the original
 * with an X-Darkroom-Thumbnail: original header when it cannot. */
const privateToken = () =>
  process.env.BLOB_READ_WRITE_TOKEN ? { token: process.env.BLOB_READ_WRITE_TOKEN } : {};
const SERVABLE_TYPES = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/avif",
  "image/heic", "image/heif", "image/tiff", "image/bmp",
]);
// Revalidate on every use: a deleted photo or a signed-out/switched
// account must not keep serving from the browser cache. ETag/304 keeps
// revalidation cheap after the auth check above.
const CACHE = "private, max-age=0, must-revalidate";

async function serve(path: string, etag: string, thumbnail: boolean) {
  const result = await get(path, { access: "private", ...privateToken() });
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  const contentType = thumbnail ? "image/webp"
    : (result.blob.contentType || "").toLowerCase();
  const servable = SERVABLE_TYPES.has(contentType);
  return new Response(result.stream, {
    headers: {
      "Content-Type": servable ? contentType : "application/octet-stream",
      "Content-Length": String(result.blob.size),
      "Content-Disposition": servable ? "inline" : "attachment",
      "Cache-Control": CACHE,
      ETag: etag,
      "Content-Security-Policy": "sandbox",
      "X-Content-Type-Options": "nosniff",
      ...(thumbnail ? { "X-Darkroom-Thumbnail": "derivative" } : {}),
    },
  });
}

export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const path = params.get("path") || "";
  if (!isPhotoPath(path) || !canAccessPhotoPath(user, path))
    return NextResponse.json({ error: "Not found." }, { status: 404 });

  const width = parseThumbnailWidth(params.get("w") || params.get("thumb"));
  const target = width ? thumbnailPath(path, width) : path;
  const etag = makeEtag(target);
  if (ifNoneMatchMatches(req.headers.get("if-none-match"), etag)) {
    return new Response(null, {
      status: 304, headers: { ETag: etag, "Cache-Control": CACHE },
    });
  }

  try {
    if (width) {
      const derivative = await serve(target, etag, true).catch(() => null);
      if (derivative) return derivative;
      // Lazily create the derivative for photos uploaded before
      // thumbnails existed (OIDC auth only, bounded by the upload cap).
      if (process.env.BLOB_STORE_ID && !process.env.BLOB_READ_WRITE_TOKEN) {
        try {
          const original = await get(path, { access: "private" });
          if (original?.statusCode === 200 && original.stream &&
              original.blob.size <= 4_400_000 &&
              SERVABLE_TYPES.has((original.blob.contentType || "").toLowerCase())) {
            const bytes = Buffer.from(await new Response(original.stream).arrayBuffer());
            await putImage(target, bytes, {
              access: "private", addRandomSuffix: false, allowOverwrite: true,
              optimizeImage: { width, format: "webp", quality: 75 },
            });
            const created = await serve(target, etag, true).catch(() => null);
            if (created) return created;
          }
        } catch (e) { logServerError("photo-thumbnail", e); }
      }
      const fallback = await serve(path, makeEtag(path), false);
      if (!fallback) return NextResponse.json({ error: "Not found." }, { status: 404 });
      fallback.headers.set("X-Darkroom-Thumbnail", "original");
      return fallback;
    }
    const response = await serve(path, etag, false);
    if (!response) return NextResponse.json({ error: "Not found." }, { status: 404 });
    return response;
  } catch (e) {
    logServerError("photo-get", e);
    return NextResponse.json({ error: "That photo could not be loaded." }, { status: 500 });
  }
}
