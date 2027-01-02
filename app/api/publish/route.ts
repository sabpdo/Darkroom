import { NextResponse } from "next/server";
import { del, put } from "@vercel/blob";
import { csrfGuard, currentUser, rateLimit, tooManyRequests } from "@/lib/auth";
import {
  processBlobOrphans, publishLogClaim, publishLogPut, publishLogRelease,
  queueBlobOrphan,
} from "@/lib/accounts";
import {
  imageWithinLimits, logServerError, mapBounded, portfolioDbUrl, portfolioSql,
  readJsonBody, sha256Hex, sniffImage, stripImageMetadata,
} from "@/lib/server-store";
export const dynamic = "force-dynamic";

// Publish hook into the existing sabrina-photography portfolio.
// Portfolio schema (inspected, not modified beyond the cover columns it
// already uses): sabrina_photo_sections(id,title,subtitle,sort) and
// sabrina_photo_photos(id,section_id,url,caption,location,date,sort,
// favorite,hidden). The client sends the EDITED render, so edits are
// baked into the published copy while the private original stays
// untouched. Before anything goes public the bytes are sniffed by magic
// bytes, pixel-capped, and stripped of EXIF/GPS/XMP metadata.
let portfolioSchemaReady: Promise<void> | null = null;
function ensurePortfolioSchema(s: any): Promise<void> {
  if (!portfolioSchemaReady) {
    portfolioSchemaReady = (async () => {
      await s`ALTER TABLE sabrina_photo_sections ADD COLUMN IF NOT EXISTS cover_x double precision DEFAULT 50`;
      await s`ALTER TABLE sabrina_photo_sections ADD COLUMN IF NOT EXISTS cover_y double precision DEFAULT 50`;
      await s`ALTER TABLE sabrina_photo_sections ADD COLUMN IF NOT EXISTS cover_zoom double precision DEFAULT 1`;
      try {
        await s`CREATE INDEX IF NOT EXISTS sabrina_photo_photos_section_sort_idx
                ON sabrina_photo_photos(section_id, sort)`;
      } catch (e) { logServerError("portfolio-index", e); }
    })().catch((e) => { portfolioSchemaReady = null; throw e; });
  }
  return portfolioSchemaReady;
}
const clamp = (v: any, lo: number, hi: number, fb: number) => {
  const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};
// Publish writes PUBLIC copies, so it must use the portfolio's public store
// token only. The Lightroom private store (OIDC BLOB_STORE_ID or
// BLOB_READ_WRITE_TOKEN) is never used for publishing.
const publishToken = () => (process.env.PORTFOLIO_BLOB_READ_WRITE_TOKEN || "").trim();
const publishConfigured = () => Boolean(portfolioDbUrl() && publishToken());
const ownerOnly = () => NextResponse.json(
  { error: "Only the owner account can publish to the portfolio." }, { status: 403 });
const isBlobUrl = (url: string) => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" &&
      parsed.hostname.endsWith(".public.blob.vercel-storage.com");
  } catch { return false; }
};

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!user.isOwner) return ownerOnly();
  if (!publishConfigured())
    return NextResponse.json({ configured: false, sections: [], reason: "not-configured" },
      { headers: { "Cache-Control": "private, no-store" } });
  try {
    const s = await portfolioSql();
    // No DDL on the read path: cover columns are added by the first
    // publish; until then fall back to the base columns.
    let rows: any[];
    try {
      rows = await s`SELECT id,title,cover_x,cover_y,cover_zoom FROM sabrina_photo_sections ORDER BY sort`;
    } catch {
      rows = await s`SELECT id,title FROM sabrina_photo_sections ORDER BY sort`;
    }
    const counts = await s`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE section_id IS NULL)::int AS pool,
      count(*) FILTER (WHERE hidden)::int AS hidden FROM sabrina_photo_photos`;
    return NextResponse.json({ configured: true, portfolio: counts[0], sections: rows.map((r: any) => ({
      id: r.id, title: r.title,
      coverX: r.cover_x ?? 50, coverY: r.cover_y ?? 50, coverZoom: r.cover_zoom ?? 1,
    })) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    logServerError("publish-status", e);
    return NextResponse.json({ configured: false, sections: [], reason: "unavailable" },
      { headers: { "Cache-Control": "private, no-store" } });
  }
}

type PreparedPhoto = {
  id: string; bytes: Buffer; contentType: string; extension: string;
  caption: string; name: string; location: string; date: string;
};
/** Deterministic UUID-shaped id from a seed: retries of the same publish
 *  converge on the same portfolio row/blob instead of duplicating. */
const deterministicId = (seed: string): string => {
  const h = sha256Hex(seed);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-` +
    `${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export async function POST(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!user.isOwner) return ownerOnly();
  if (!publishConfigured())
    return NextResponse.json({ error: "Publishing is not set up yet. Your photos stay here." }, { status: 501 });
  const body = await readJsonBody(req, 24_000_000);
  if ("error" in body) {
    return body.error === "too-large"
      ? NextResponse.json({ error: "Those photos are too large to publish together. Publish fewer at a time." }, { status: 413 })
      : NextResponse.json({ error: "That publish request could not be read." }, { status: 400 });
  }
  const payload = body.value;
  const sectionId = String(payload?.sectionId || "");
  if (Array.isArray(payload?.photos) && payload.photos.length > 20)
    return NextResponse.json(
      { error: "Publish at most 20 photos at a time." }, { status: 400 });
  const items: any[] = Array.isArray(payload?.photos) ? payload.photos : [];
  // A batch counts per photo, not per request.
  const limit = await rateLimit(req, "publish", user.id, 240, 3600_000,
    Math.max(1, items.length));
  if (limit.limited) return tooManyRequests(limit.retryAfterSeconds);
  const rawKey = String(payload?.idempotencyKey || "").slice(0, 200);
  // Scope the key to this user AND this exact payload: the same queue id
  // replayed with different photos is a different publish, never a
  // silent replay of the old result (and cover sync still runs).
  const payloadHash = sha256Hex(JSON.stringify({
    sectionId, coverCrop: payload?.coverCrop || null,
    photos: items.map((i: any) => ({
      d: sha256Hex(String(i?.dataUrl || "")), c: i?.caption || "", n: i?.name || "",
      l: i?.location || "", t: i?.date || "",
    })),
  }));
  const idempotencyKey = rawKey
    ? sha256Hex(`${user.id}\0${rawKey}\0${payloadHash}`) : "";
  // Cover-crop-only sync (no photos) is allowed so a saved cover crop can
  // reach the portfolio without publishing anything new.
  if (!sectionId || sectionId.length > 200 || (!items.length && !payload?.coverCrop))
    return NextResponse.json({ error: "Choose a portfolio section and at least one photo." }, { status: 400 });
  /* Publishing photos requires an idempotency key (the queue item id):
   * retries and double-taps replay the first result instead of
   * duplicating portfolio rows. Cover-crop-only syncs are naturally
   * idempotent and need no key. */
  if (items.length && !idempotencyKey)
    return NextResponse.json(
      { error: "That publish request is missing its retry key. Reload and try again." },
      { status: 400 });
  let claimed = false;
  if (idempotencyKey && items.length) {
    const claim = await publishLogClaim(idempotencyKey);
    if (Array.isArray(claim))
      return NextResponse.json({ ok: true, count: claim.length, ids: claim, duplicate: true });
    if (claim === "in-progress")
      return NextResponse.json(
        { error: "That publish is already in progress. Wait a moment, then check the queue." },
        { status: 409 });
    claimed = true;
  }

  // Validate and strip every photo BEFORE uploading anything, so a bad
  // item fails the whole batch with nothing public and nothing orphaned.
  const prepared: PreparedPhoto[] = [];
  for (const [index, item] of items.entries()) {
    const dataUrl = String(item?.dataUrl || "");
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      if (claimed) await publishLogRelease(idempotencyKey);
      return NextResponse.json({ error: "One of those photos is not a publishable image." }, { status: 415 });
    }
    const raw = Buffer.from(match[2], "base64");
    if (raw.length > 4_400_000) {
      if (claimed) await publishLogRelease(idempotencyKey);
      return NextResponse.json({ error: "One of those edited photos is too large to publish." }, { status: 413 });
    }
    const sniffed = sniffImage(raw);
    if (!sniffed || sniffed.contentType !== match[1] || !imageWithinLimits(sniffed, 40_000_000)) {
      if (claimed) await publishLogRelease(idempotencyKey);
      return NextResponse.json({ error: "One of those photos is not a publishable image." }, { status: 415 });
    }
    const caption = String(item.caption || item.name || "");
    const location = String(item.location || "");
    const date = String(item.date || "");
    if (caption.length > 500 || location.length > 200 || date.length > 40) {
      if (claimed) await publishLogRelease(idempotencyKey);
      return NextResponse.json(
        { error: "A caption, location, or date is too long to publish." }, { status: 400 });
    }
    const bytes = stripImageMetadata(raw, sniffed.contentType);
    prepared.push({
      id: deterministicId(`${idempotencyKey}\0${index}\0${sha256Hex(bytes.toString("base64"))}`),
      bytes,
      contentType: sniffed.contentType,
      extension: sniffed.extension,
      caption,
      location,
      date,
      name: String(item.name || "photo").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-60) || "photo",
    });
  }

  const uploaded: { photo: PreparedPhoto; url: string }[] = [];
  try {
    const s = await portfolioSql();
    await ensurePortfolioSchema(s);
    const isPool = sectionId === "pool";
    if (!isPool) {
      const secs = await s`SELECT id FROM sabrina_photo_sections WHERE id=${sectionId}`;
      if (!secs.length) {
        if (claimed) await publishLogRelease(idempotencyKey);
        return NextResponse.json({ error: "That portfolio section was not found." }, { status: 404 });
      }
    }
    await processBlobOrphans(5);

    // Bounded parallel uploads; on any failure every blob from this
    // batch is deleted (or queued as an orphan) and nothing is inserted.
    try {
      const results = await mapBounded(prepared, 3, async (photo) => {
        const blob = await put(`portfolio/${photo.id}-${photo.name}.${photo.extension}`,
          photo.bytes, {
            access: "public", addRandomSuffix: false, allowOverwrite: true,
            contentType: photo.contentType, token: publishToken(),
            cacheControlMaxAge: 31536000,
          });
        return { photo, url: blob.url };
      });
      uploaded.push(...results);
    } catch (e: any) {
      const partial = (e?.results || []).filter(Boolean) as typeof uploaded;
      await mapBounded(partial, 3, async ({ url }) => {
        try { await del(url, { token: publishToken() }); }
        catch { await queueBlobOrphan("portfolio", url); }
      }).catch(() => {});
      throw e;
    }

    // All rows (and the cover crop) land in one transaction, serialised
    // on an advisory lock so sort values cannot collide with a
    // concurrent publish. If it fails, the uploaded blobs are removed.
    const cover = payload?.coverCrop && !isPool ? payload.coverCrop : null;
    const queries: any[] = [
      s`SELECT pg_advisory_xact_lock(hashtext('darkroom-publish'))`,
    ];
    uploaded.forEach(({ photo, url }) => {
      queries.push(s`
        INSERT INTO sabrina_photo_photos(id,section_id,url,caption,location,date,sort,favorite,hidden)
        SELECT ${photo.id}, ${isPool ? null : sectionId}, ${url}, ${photo.caption},
               ${photo.location}, ${photo.date},
               coalesce((SELECT max(sort) FROM sabrina_photo_photos
                         WHERE section_id IS NOT DISTINCT FROM ${isPool ? null : sectionId}), 0)
                 + 1,
               false, false
        ON CONFLICT (id) DO NOTHING`);
    });
    if (cover) {
      queries.push(s`UPDATE sabrina_photo_sections
        SET cover_x=${clamp(cover.focalX, 0, 100, 50)},
            cover_y=${clamp(cover.focalY, 0, 100, 50)},
            cover_zoom=${clamp(cover.zoom, 1, 2.5, 1)}
        WHERE id=${sectionId} RETURNING id`);
    }
    let coverSynced = false;
    try {
      const results = await s.transaction(queries);
      if (cover) coverSynced = (results[results.length - 1] as any[]).length > 0;
    } catch (e) {
      await mapBounded(uploaded, 3, async ({ url }) => {
        try { await del(url, { token: publishToken() }); }
        catch { await queueBlobOrphan("portfolio", url); }
      }).catch(() => {});
      throw e;
    }
    const ids = uploaded.map(({ photo }) => photo.id);
    if (idempotencyKey) await publishLogPut(idempotencyKey, ids);
    return NextResponse.json({ ok: true, count: ids.length, ids, coverSynced });
  } catch (e) {
    if (claimed) await publishLogRelease(idempotencyKey);
    logServerError("publish", e);
    return NextResponse.json(
      { error: "Publishing failed. Nothing new went public; try again in a minute." },
      { status: 500 });
  }
}

// Remove a published photo from the portfolio (row + public copy). If
// the blob delete fails it is queued as an orphan and retried later.
export async function DELETE(req: Request) {
  const csrf = csrfGuard(req);
  if (csrf) return csrf;
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!user.isOwner) return ownerOnly();
  if (!publishConfigured())
    return NextResponse.json({ error: "Publishing is not set up yet." }, { status: 501 });
  const body = await readJsonBody(req, 4096);
  const id = "error" in body ? "" : String(body.value.id || "");
  if (!id || id.length > 200)
    return NextResponse.json({ error: "Choose a published photo to remove." }, { status: 400 });
  try {
    const s = await portfolioSql();
    const rows = await s`DELETE FROM sabrina_photo_photos WHERE id=${id} RETURNING url`;
    if (!rows.length) return NextResponse.json({ error: "That photo is not on your portfolio." }, { status: 404 });
    const url = String(rows[0].url || "");
    let cleanupQueued = false;
    if (isBlobUrl(url)) {
      try { await del(url, { token: publishToken() }); }
      catch (e) {
        logServerError("publish-delete-blob", e);
        await queueBlobOrphan("portfolio", url);
        cleanupQueued = true;
      }
    }
    return NextResponse.json({ ok: true, cleanupQueued });
  } catch (e) {
    logServerError("publish-delete", e);
    return NextResponse.json({ error: "Could not remove it. Try again in a minute." }, { status: 500 });
  }
}
