import { NextResponse } from "next/server";
import { csrfGuard, currentUser, rateLimit, tooManyRequests } from "@/lib/auth";
import {
  accountStoreAvailable, cleanupExpiredUploads, deletePrivateBlobs,
  getUserLibraryWithVersion, markUploadsClaimed, processBlobOrphans,
  releasePreservedBlobs,
  saveUserLibraryDelta, saveUserLibraryVersioned,
} from "@/lib/accounts";
import { logServerError, readJsonBody } from "@/lib/server-store";
import { validateDelta } from "@/lib/library-delta";
export const dynamic = "force-dynamic";

/* Each account reads and writes only its own library row.
 *
 * GET  -> { configured, library, version }
 * PUT  -> either the library itself (older clients, unconditional) or
 *         { library, baseVersion, base } where base is the library the
 *         client last loaded. A version mismatch then merges per item
 *         (photos/collections/presets/queue/covers/albums) instead of
 *         overwriting another tab's work, and the response reports
 *         { ok, version, merged, conflicts, library }.
 * Delta saves ({ delta: { baseVersion, sections } }) apply per-item
 * changes when the version still matches, else 409 for a full merge.
 * Bodies are byte-capped (DARKROOM_LIBRARY_MAX_BYTES, default 16 MB),
 * unknown fields are stripped server-side, and blobs whose photos were
 * removed are deleted after the save lands. */
const maxLibraryBytes = () => {
  const value = Number(process.env.DARKROOM_LIBRARY_MAX_BYTES || 0);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 16_000_000;
};

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!accountStoreAvailable()) return NextResponse.json({ configured: false, library: null, version: 0 },
    { headers: { "Cache-Control": "private, no-store" } });
  try {
    const { library, version } = await getUserLibraryWithVersion(user.id);
    return NextResponse.json({ configured: true, library, version },
      { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    logServerError("library-get", e);
    return NextResponse.json({ error: "Your catalog could not be loaded. Try again." }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!accountStoreAvailable())
    return NextResponse.json({ error: "Account saving is not connected yet." }, { status: 501 });
  const limit = await rateLimit(req, "library-save", user.id, 240, 60_000);
  if (limit.limited) return tooManyRequests(limit.retryAfterSeconds);

  const body = await readJsonBody(req, maxLibraryBytes());
  if ("error" in body) {
    return body.error === "too-large"
      ? NextResponse.json(
          { error: "That catalog is too large to save here. Remove some photos or previews and try again." },
          { status: 413 })
      : NextResponse.json({ error: "That catalog could not be saved." }, { status: 400 });
  }
  const payload = body.value;
  const preserveRemovedBlobs = payload?.preserveRemovedBlobs === true;
  if (payload && typeof payload === "object" && payload.delta) {
    const delta = payload.delta;
    if (validateDelta(delta))
      return NextResponse.json({ error: "That catalog could not be saved." }, { status: 400 });
    try {
      const result = await saveUserLibraryDelta(user,
        { ...delta, baseVersion: Number(delta.baseVersion) },
        { preserveRemovedBlobs });
      const remaining = [...result.library.photos, ...(result.library.trash || [])]
        .flatMap((ph: any) => [ph.pathname, ph.originalPathname]).filter(Boolean) as string[];
      await markUploadsClaimed(user.id, remaining);
      if (result.removedPathnames.length)
        await deletePrivateBlobs(result.removedPathnames);
      if (result.preservedPathnames.length)
        await releasePreservedBlobs(result.preservedPathnames);
      await cleanupExpiredUploads(24 * 3600 * 1000, 5);
      await processBlobOrphans(5);
      return NextResponse.json({ ok: true, version: result.version,
        merged: false, conflicts: [], delta: true });
    } catch (e: any) {
      if (e?.message === "library-conflict") {
        const current = await getUserLibraryWithVersion(user.id).catch(() => null);
        return NextResponse.json(
          { error: "Your catalog changed in another tab. Merging the newest copy.",
            version: current?.version, library: current?.library },
          { status: 409 });
      }
      logServerError("library-delta", e);
      return NextResponse.json({ error: "Saving failed. Your last saved catalog is unchanged." }, { status: 500 });
    }
  }
  const wrapped = payload && typeof payload === "object" && "library" in payload;
  const library = wrapped ? payload.library : payload;
  if (!library || !Array.isArray(library.photos) || !Array.isArray(library.collections))
    return NextResponse.json({ error: "That catalog could not be saved." }, { status: 400 });
  if (library.photos.length > 10000 || library.collections.length > 500)
    return NextResponse.json(
      { error: "That catalog has too many items to save here." }, { status: 413 });
  const baseVersion = wrapped && Number.isFinite(Number(payload.baseVersion))
    ? Number(payload.baseVersion) : undefined;
  const baseLibrary = wrapped && payload.base && Array.isArray(payload.base.photos)
    ? payload.base : undefined;

  try {
    const result = await saveUserLibraryVersioned(user, library,
      { baseVersion, baseLibrary, preserveRemovedBlobs });
    // Photos removed by this save lose their private blobs (bounded;
    // failures queue as orphans). Remaining photos claim their uploads
    // so the expired-upload cleanup never touches them.
    const remaining = [...result.library.photos, ...(result.library.trash || [])]
      .flatMap((p: any) => [p.pathname, p.originalPathname]).filter(Boolean) as string[];
    await markUploadsClaimed(user.id, remaining);
    if (result.removedPathnames.length)
      await deletePrivateBlobs(result.removedPathnames);
    if (result.preservedPathnames.length)
      await releasePreservedBlobs(result.preservedPathnames);
    // Opportunistic, bounded housekeeping.
    await cleanupExpiredUploads(24 * 3600 * 1000, 5);
    await processBlobOrphans(5);
    return NextResponse.json({
      ok: true, version: result.version, merged: result.merged,
      conflicts: result.conflicts,
      ...(result.merged ? { library: result.library } : {}),
    });
  } catch (e: any) {
    if (e?.message === "library-conflict") {
      const current = await getUserLibraryWithVersion(user.id).catch(() => null);
      return NextResponse.json(
        { error: "Your catalog changed in another tab. Reload to get the newest copy.",
          version: current?.version, library: current?.library },
        { status: 409 });
    }
    logServerError("library-put", e);
    return NextResponse.json({ error: "Saving failed. Your last saved catalog is unchanged." }, { status: 500 });
  }
}
