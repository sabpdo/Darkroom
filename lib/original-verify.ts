import { get } from "@vercel/blob";
import { deletePrivateBlobs, getUploadReservation, recordUpload, releaseUploadReservation } from "./accounts";
import {
  originalBytesMatchExtension, originalExtension,
} from "./original-format";
import { logServerError, privateBlobOptions } from "./server-store";

/* Post-upload verification for client-direct retained originals.
 * The bytes bypass this server on the way up, so before an original
 * is recorded as retained we range-read its first bytes back from
 * the private store, check the magic bytes against the extension,
 * and confirm the stored size. A mismatch is deleted on the spot —
 * the private store never becomes arbitrary-file storage under a
 * photo extension. */
export { MAX_ORIGINAL_BYTES } from "./original-format";
import { MAX_ORIGINAL_BYTES } from "./original-format";
const HEAD_BYTES = 65_536;

const privateToken = privateBlobOptions;

async function readHead(pathname: string): Promise<{
  head: Uint8Array; size: number;
} | null> {
  const result = await get(pathname, {
    access: "private", useCache: false,
    headers: { Range: `bytes=0-${HEAD_BYTES - 1}` },
    ...privateToken(),
  });
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  const reader = result.stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < HEAD_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.length) { chunks.push(value); total += value.length; }
    }
  } finally {
    // Range may be ignored upstream; never buffer a whole original.
    await reader.cancel().catch(() => {});
  }
  const head = new Uint8Array(Math.min(total, HEAD_BYTES));
  let offset = 0;
  for (const chunk of chunks) {
    const take = Math.min(chunk.length, head.length - offset);
    head.set(chunk.subarray(0, take), offset);
    offset += take;
    if (offset >= head.length) break;
  }
  return { head, size: result.blob.size };
}

export type VerifyOriginalResult =
  | { ok: true; size: number }
  | { ok: false; reason: "missing" | "size" | "format" };

/**
 * Verify a just-uploaded retained original and record it for
 * quota/cleanup accounting. Deletes the blob on any mismatch.
 * `expectedSize` is the size declared when the token was minted.
 */
export async function verifyRetainedOriginal(
  userId: string, pathname: string, expectedSize?: number,
): Promise<VerifyOriginalResult> {
  // Bound to the reservation minted with the token: no reservation,
  // wrong owner, or wrong declared size => never delete anything.
  const reservation = await getUploadReservation(pathname).catch(() => null);
  if (!reservation || reservation.userId !== userId ||
      (expectedSize !== undefined && expectedSize > 0 && reservation.sizeBytes !== expectedSize))
    return { ok: false, reason: "missing" };
  let found: { head: Uint8Array; size: number } | null = null;
  try {
    found = await readHead(pathname);
  } catch (e) {
    logServerError("original-verify-read", e);
    return { ok: false, reason: "missing" };
  }
  if (!found) {
    if (!reservation.claimedAt) await releaseUploadReservation(pathname).catch(() => {});
    return { ok: false, reason: "missing" };
  }
  const badSize = !Number.isFinite(found.size) || found.size <= 0 ||
    found.size > MAX_ORIGINAL_BYTES ||
    (expectedSize !== undefined && expectedSize > 0 && found.size !== expectedSize);
  if (badSize || !originalBytesMatchExtension(found.head, originalExtension(pathname))) {
    // Claimed originals are never deleted by a re-verify.
    if (!reservation.claimedAt) await deletePrivateBlobs([pathname]).catch(() => {});
    return { ok: false, reason: badSize ? "size" : "format" };
  }
  // Claimed at verify time: the 24h unclaimed sweep must never
  // delete a verified original awaiting its library save.
  await recordUpload(userId, pathname, found.size, { claimed: true });
  return { ok: true, size: found.size };
}
