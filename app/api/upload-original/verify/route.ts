import { NextResponse } from "next/server";
import { csrfGuard, currentUser, rateLimit, tooManyRequests } from "@/lib/auth";
import { verifyRetainedOriginal } from "@/lib/original-verify";
import {
  blobConfigured, canAccessPhotoPath, logServerError, readJsonBody,
} from "@/lib/server-store";
export const dynamic = "force-dynamic";

/* The client calls this right after a client-direct original upload
 * lands. The server range-reads the head bytes from the private
 * store, checks magic bytes against the extension and the stored
 * size against the declared size, and only then is the original
 * recorded as retained. Mismatches are deleted server-side; the
 * client keeps its working copy and says the original was not kept. */
export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!blobConfigured())
    return NextResponse.json(
      { error: "Private photo storage is not connected yet." }, { status: 501 });
  const limit = await rateLimit(req, "upload-original-verify", user.id, 1200, 3600_000);
  if (limit.limited) return tooManyRequests(limit.retryAfterSeconds);
  const body = await readJsonBody(req, 4096);
  if ("error" in body)
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const pathname = String(body.value.pathname || "");
  const size = Number(body.value.size || 0);
  // Only the account's own originals/ prefix can be verified here.
  if (!canAccessPhotoPath(user, pathname) || !pathname.includes("/originals/"))
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  try {
    const result = await verifyRetainedOriginal(
      user.id, pathname, Number.isFinite(size) && size > 0 ? size : undefined);
    if (!result.ok)
      return NextResponse.json(
        { error: result.reason === "missing"
            ? "That original did not arrive in storage."
            : "That file does not look like the photo format its name claims, so it was not kept." },
        { status: result.reason === "missing" ? 404 : 415 });
    return NextResponse.json({ ok: true, pathname, size: result.size });
  } catch (e) {
    logServerError("upload-original-verify", e);
    return NextResponse.json(
      { error: "That original could not be verified, so it was not kept." },
      { status: 500 });
  }
}
