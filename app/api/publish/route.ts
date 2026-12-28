import { NextResponse } from "next/server";
import { del, put } from "@vercel/blob";
import { currentUser } from "@/lib/auth";
import { portfolioDbUrl, portfolioSql } from "@/lib/server-store";
export const dynamic = "force-dynamic";

// Publish hook into the existing sabrina-photography portfolio.
// Portfolio schema (inspected, not modified): sabrina_photo_sections(id,title,subtitle,sort)
// and sabrina_photo_photos(id,section_id,url,caption,location,date,sort,favorite,hidden).
// The client sends the EDITED render, so exposure/contrast/saturation/crop are baked
// into the published copy while the private original stays untouched.
// Portfolio cover crop columns (same ones sabrina-photography uses).
async function ensureCoverColumns(s: any) {
  await s`ALTER TABLE sabrina_photo_sections ADD COLUMN IF NOT EXISTS cover_x double precision DEFAULT 50`;
  await s`ALTER TABLE sabrina_photo_sections ADD COLUMN IF NOT EXISTS cover_y double precision DEFAULT 50`;
  await s`ALTER TABLE sabrina_photo_sections ADD COLUMN IF NOT EXISTS cover_zoom double precision DEFAULT 1`;
}
const clamp = (v: any, lo: number, hi: number, fb: number) => {
  const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};
async function syncCoverCrop(s: any, sectionId: string, cover: any): Promise<boolean> {
  if (!cover || typeof cover !== "object") return false;
  await ensureCoverColumns(s);
  const rows = await s`UPDATE sabrina_photo_sections
    SET cover_x=${clamp(cover.focalX, 0, 100, 50)}, cover_y=${clamp(cover.focalY, 0, 100, 50)},
        cover_zoom=${clamp(cover.zoom, 1, 2.5, 1)}
    WHERE id=${sectionId} RETURNING id`;
  return rows.length > 0;
}
// Publish writes PUBLIC copies, so it must use the portfolio's public store
// token only. The Lightroom private store (OIDC BLOB_STORE_ID or
// BLOB_READ_WRITE_TOKEN) is never used for publishing.
const publishToken = () => (process.env.PORTFOLIO_BLOB_READ_WRITE_TOKEN || "").trim();
const publishConfigured = () => Boolean(portfolioDbUrl() && publishToken());

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!user.isOwner)
    return NextResponse.json(
      { error: "Only the owner account can publish to the portfolio.", configured: false, sections: [], reason: "owner-only" },
      { status: 403 });
  if (!publishConfigured())
    return NextResponse.json({ configured: false, sections: [],
      reason: !publishToken() ? "portfolio-token-missing" : "portfolio-database-missing" });
  try {
    const s = await portfolioSql();
    await ensureCoverColumns(s);
    const rows = await s`SELECT id,title,cover_x,cover_y,cover_zoom FROM sabrina_photo_sections ORDER BY sort`;
    const counts = await s`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE section_id IS NULL)::int AS pool,
      count(*) FILTER (WHERE hidden)::int AS hidden FROM sabrina_photo_photos`;
    return NextResponse.json({ configured: true, portfolio: counts[0], sections: rows.map((r: any) => ({
      id: r.id, title: r.title,
      coverX: r.cover_x ?? 50, coverY: r.cover_y ?? 50, coverZoom: r.cover_zoom ?? 1,
    })) });
  } catch (e) {
    console.error("publish status check failed", e);
    return NextResponse.json({ configured: false, sections: [], reason: "portfolio-database-error" });
  }
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!user.isOwner)
    return NextResponse.json(
      { error: "Only the owner account can publish to the portfolio.", configured: false, sections: [], reason: "owner-only" },
      { status: 403 });
  if (!publishConfigured())
    return NextResponse.json({ error: "Publishing is not set up yet. Your photos stay here." }, { status: 501 });
  const body = await req.json().catch(() => null);
  const sectionId = String(body?.sectionId || "");
  const items: any[] = Array.isArray(body?.photos) ? body.photos.slice(0, 20) : [];
  // Cover-crop-only sync (no photos) is allowed so a saved cover crop can
  // reach the portfolio without publishing anything new.
  if (!sectionId || (!items.length && !body?.coverCrop))
    return NextResponse.json({ error: "Choose a portfolio section and at least one photo." }, { status: 400 });
  try {
    const s = await portfolioSql();
    const isPool = sectionId === "pool";
    if (!isPool) {
      const secs = await s`SELECT id FROM sabrina_photo_sections WHERE id=${sectionId}`;
      if (!secs.length) return NextResponse.json({ error: "That portfolio section was not found." }, { status: 404 });
    }
    const mx = isPool
      ? await s`SELECT COALESCE(MAX(sort),0) AS m FROM sabrina_photo_photos WHERE section_id IS NULL`
      : await s`SELECT COALESCE(MAX(sort),0) AS m FROM sabrina_photo_photos WHERE section_id=${sectionId}`;
    let sort = Number(mx[0].m) + 1;
    const published: string[] = [];
    for (const item of items) {
      const dataUrl = String(item.dataUrl || "");
      const m = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
      if (!m) continue;
      const bytes = Buffer.from(m[2], "base64");
      if (bytes.length > 4_400_000) continue;
      const ext = m[1] === "image/png" ? "png" : m[1] === "image/webp" ? "webp" : "jpg";
      const safe = String(item.name || "photo").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-60) || "photo";
      // Published copies are public by design (the portfolio shows them);
      // this uses the portfolio's public store token when provided.
      const blob = await put(`portfolio/${crypto.randomUUID()}-${safe}.${ext}`, bytes, {
        access: "public", addRandomSuffix: false, contentType: m[1], token: publishToken(),
      });
      const id = crypto.randomUUID();
      await s`INSERT INTO sabrina_photo_photos(id,section_id,url,caption,location,date,sort,favorite,hidden)
              VALUES(${id},${isPool ? null : sectionId},${blob.url},${String(item.caption || item.name || "").slice(0, 240)},'', '',${sort++},false,false)`;
      published.push(id);
    }
    if (!published.length && !body?.coverCrop)
      return NextResponse.json({ error: "Nothing was published. The edited photos may be too large." }, { status: 400 });
    // Cover crop syncs to the portfolio section on publish when provided.
    let coverSynced = false;
    if (body?.coverCrop && !isPool) { try { coverSynced = await syncCoverCrop(s, sectionId, body.coverCrop); } catch { coverSynced = false; } }
    return NextResponse.json({ ok: true, count: published.length, ids: published, coverSynced });
  } catch {
    return NextResponse.json({ error: "Publishing failed. Nothing in your portfolio was changed for the photos that did not finish." }, { status: 500 });
  }
}

// Remove a published photo from the portfolio (row + public copy).
export async function DELETE(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Locked." }, { status: 401 });
  if (!user.isOwner)
    return NextResponse.json(
      { error: "Only the owner account can publish to the portfolio.", configured: false, sections: [], reason: "owner-only" },
      { status: 403 });
  if (!publishConfigured())
    return NextResponse.json({ error: "Publishing is not set up yet." }, { status: 501 });
  const body = await req.json().catch(() => null);
  const id = String(body?.id || "");
  if (!id) return NextResponse.json({ error: "Choose a published photo to remove." }, { status: 400 });
  try {
    const s = await portfolioSql();
    const rows = await s`DELETE FROM sabrina_photo_photos WHERE id=${id} RETURNING url`;
    if (!rows.length) return NextResponse.json({ error: "That photo is not on your portfolio." }, { status: 404 });
    try { await del(rows[0].url, { token: publishToken() }); } catch { /* row already gone */ }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Could not remove it. Try again in a minute." }, { status: 500 });
  }
}
