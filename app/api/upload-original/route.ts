import { NextResponse } from "next/server";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { csrfGuard, currentUser, rateLimit, tooManyRequests } from "@/lib/auth";
import {
  LEGACY_USER_ID, cleanupExpiredUploads, deletePrivateBlobs,
  getUploadReservation, releaseUploadReservation, reserveUpload,
} from "@/lib/accounts";
import { MAX_ORIGINAL_BYTES, verifyRetainedOriginal } from "@/lib/original-verify";
import { ORIGINAL_EXTENSIONS, originalExtension } from "@/lib/original-format";
import {
  blobConfigured, canAccessPhotoPath, clientOriginalUploadState,
  logServerError, readJsonBody,
} from "@/lib/server-store";
export const dynamic = "force-dynamic";

/* Retained-original uploads (RAW files, oversized originals) go
 * client-direct to the PRIVATE blob store: they are far past the
 * ~4.5 MB serverless request cap that bounds /api/upload. This route
 * only mints a scoped client token after checking the session, the
 * pathname (the account's own originals/ prefix, allowlisted
 * extension), the declared size, and the storage quota; the bytes
 * never pass through this server. After the upload lands the client
 * calls /api/upload-original/verify, which range-reads the head
 * bytes, checks magic bytes against the extension, and records the
 * upload for quota/cleanup accounting; the completion callback runs
 * the same verification as a backstop and deletes mismatches.
 *
 * Note: client-direct upload needs a read-write token for the private
 * store (BLOB_READ_WRITE_TOKEN); OIDC alone cannot mint a client
 * token, and a token for a different store than BLOB_STORE_ID would
 * split uploads from verify/serve. Both are rejected up front —
 * before any quota is reserved — with a configuration message, and
 * the client keeps the working copy only, saying so. It never
 * silently claims the original was retained. */

const quotaFor = (isOwner: boolean) => {
  const raw = process.env.DARKROOM_USER_STORAGE_MAX_BYTES;
  if (raw !== undefined && raw.trim() !== "") {
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0) return Math.floor(value);
  }
  return isOwner ? 20_000_000_000 : 2_000_000_000;
};

export async function POST(req: Request) {
  const parsed = await readJsonBody(req, 65_536);
  if ("error" in parsed)
    return NextResponse.json({ error: "Bad request." },
      { status: parsed.error === "too-large" ? 413 : 400 });
  const body = parsed.value as HandleUploadBody;
  const isTokenRequest = (body as any).type === "blob.generate-client-token";
  if (isTokenRequest) {
    const csrf = csrfGuard(req);
    if (csrf) return csrf;
  }
  if (!blobConfigured())
    return NextResponse.json(
      { error: "Private photo storage is not connected yet." }, { status: 501 });
  if (isTokenRequest) {
    const state = clientOriginalUploadState();
    if (state !== "ok")
      return NextResponse.json({ error: state === "mismatch"
        ? "Original storage is misconfigured: the read-write token and the connected Blob store are different stores."
        : "Originals over the server upload limit need a read-write token for the private Blob store; the OIDC connection alone cannot mint upload tokens." },
        { status: 501 });
  }
  const reserved: string[] = [];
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
        const rest = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : "";
        // UUID-led filename only: a client-chosen path can never
        // overwrite an existing retained original.
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[A-Za-z0-9._-]+$/i.test(rest)
            || pathname.includes("..") || pathname.endsWith(".")
            || !ORIGINAL_EXTENSIONS.has(originalExtension(pathname)))
          throw new Error("That original cannot be stored here.");
        let size = 0;
        try { size = Number(JSON.parse(clientPayload || "{}").size || 0); } catch { size = 0; }
        if (!Number.isFinite(size) || size <= 0 || size > MAX_ORIGINAL_BYTES)
          throw new Error("That original is too large to store here (150 MB max).");
        const quota = quotaFor(user.isOwner);
        // Reclaim expired unclaimed reservations first so abandoned
        // uploads do not hold quota past their grace period.
        await cleanupExpiredUploads(24 * 3600 * 1000, 25).catch(() => {});
        if (!(await reserveUpload(user.id, pathname, size, quota)))
          throw new Error("Your photo storage is full. Delete some photos and try again.");
        reserved.push(pathname);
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
          if (meta.userId) await verifyRetainedOriginal(
            String(meta.userId), blob.pathname,
            Number(meta.size || 0) > 0 ? Number(meta.size) : undefined);
        } catch (e) { logServerError("upload-original-complete", e); }
      },
    });
    return NextResponse.json(result);
  } catch (e: any) {
    // Token mint failed after reserving: release quota immediately.
    for (const pathname of reserved)
      await releaseUploadReservation(pathname).catch(() => {});
    const message = typeof e?.message === "string" && e.message.length < 200
      ? e.message : "Original upload failed.";
    logServerError("upload-original", e);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

/* Release a reservation whose client-direct upload failed or was
 * cancelled, so quota is freed immediately instead of after the 24h
 * sweep. Bound to the reservation: only its owner, only while
 * unclaimed (a verified/claimed original is never deleted here). */
export async function DELETE(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  const body = await readJsonBody(req, 4096);
  const pathname = "error" in body ? "" : String(body.value.pathname || "");
  if (!canAccessPhotoPath(user, pathname) || !pathname.includes("/originals/"))
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  const reservation = await getUploadReservation(pathname).catch(() => null);
  const ownsReservation = reservation && (reservation.userId === user.id
    || (user.isOwner && reservation.userId === LEGACY_USER_ID
      && pathname.startsWith("lightroom/originals/")));
  if (!ownsReservation)
    return NextResponse.json({ ok: true }); // nothing held; idempotent
  if (reservation.claimedAt)
    return NextResponse.json(
      { error: "That original is retained and cannot be released here." },
      { status: 409 });
  await deletePrivateBlobs([pathname]).catch(() => {});
  await releaseUploadReservation(pathname).catch(() => {});
  return NextResponse.json({ ok: true });
}
