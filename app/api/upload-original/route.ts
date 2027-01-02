import { NextResponse } from "next/server";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { csrfGuard, currentUser, rateLimit, tooManyRequests } from "@/lib/auth";
import {
  LEGACY_USER_ID, recordUpload, userStorageBytes,
} from "@/lib/accounts";
import { blobConfigured, logServerError } from "@/lib/server-store";
export const dynamic = "force-dynamic";

/* Retained-original uploads (RAW files, oversized originals) go
 * client-direct to the PRIVATE blob store: they are far past the
 * ~4.5 MB serverless request cap that bounds /api/upload. This route
 * only mints a scoped client token after checking the session, the
 * pathname (the account's own originals/ prefix, allowlisted
 * extension), the declared size, and the storage quota; the bytes
 * never pass through this server. Completion callbacks record the
 * upload for quota/cleanup accounting.
 *
 * Note: client-direct upload needs a read-write token for the private
 * store (BLOB_READ_WRITE_TOKEN). With an OIDC-only connection the token
 * mint fails and the client keeps the working copy only, saying so —
 * it never silently claims the original was retained. */
const MAX_ORIGINAL_BYTES = 150_000_000;
const ORIGINAL_EXT = /\.(dng|cr3|cr2|nef|arw|raf|orf|rw2|heic|heif|tiff?|bmp|jpe?g|png|webp|avif)$/i;

const quotaFor = (isOwner: boolean) => {
  const raw = process.env.DARKROOM_USER_STORAGE_MAX_BYTES;
  if (raw !== undefined && raw.trim() !== "") {
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0) return Math.floor(value);
  }
  return isOwner ? 20_000_000_000 : 2_000_000_000;
};

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as HandleUploadBody | null;
  if (!body) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const isTokenRequest = (body as any).type === "blob.generate-client-token";
  if (isTokenRequest) {
    const csrf = csrfGuard(req);
    if (csrf) return csrf;
  }
  if (!blobConfigured())
    return NextResponse.json(
      { error: "Private photo storage is not connected yet." }, { status: 501 });
  try {
    const result = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const user = await currentUser();
        if (!user) throw new Error("Locked.");
        const limit = await rateLimit(req, "upload-original", user.id, 120, 3600_000);
        if (limit.limited) throw new Error("Too many uploads. Wait a few minutes.");
        const prefix = user.id === LEGACY_USER_ID
          ? "lightroom/originals/" : `lightroom/users/${user.id}/originals/`;
        if (!pathname.startsWith(prefix) || pathname.includes("..")
            || !ORIGINAL_EXT.test(pathname))
          throw new Error("That original cannot be stored here.");
        let size = 0;
        try { size = Number(JSON.parse(clientPayload || "{}").size || 0); } catch { size = 0; }
        if (!Number.isFinite(size) || size <= 0 || size > MAX_ORIGINAL_BYTES)
          throw new Error("That original is too large to store here (150 MB max).");
        const quota = quotaFor(user.isOwner);
        if (quota && (await userStorageBytes(user.id)) + size > quota)
          throw new Error("Your photo storage is full. Delete some photos and try again.");
        return {
          allowedContentTypes: ["application/octet-stream", "image/*"],
          maximumSizeInBytes: Math.min(size, MAX_ORIGINAL_BYTES),
          addRandomSuffix: false,
          tokenPayload: JSON.stringify({ userId: user.id, size }),
        };
      },
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        try {
          const meta = JSON.parse(tokenPayload || "{}");
          if (meta.userId) await recordUpload(String(meta.userId), blob.pathname,
            Number(meta.size || 0));
        } catch (e) { logServerError("upload-original-complete", e); }
      },
    });
    return NextResponse.json(result);
  } catch (e: any) {
    const message = typeof e?.message === "string" && e.message.length < 200
      ? e.message : "Original upload failed.";
    logServerError("upload-original", e);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
