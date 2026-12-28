# Lightroom

## Accounts

Darkroom has its own accounts (email + password, scrypt-hashed with a
per-user salt; server-side sessions, only the token hash stored). Each
account has an isolated library (Neon row `library:<userId>`, Blob uploads
under `lightroom/users/<userId>/`, on-device library keyed per account).
Only the owner account can publish to the portfolio or see the Portfolio
admin link; the server returns 403 for other accounts.

Migration: the pre-accounts library (row `library`) is claimed from the
login screen via "Claim owner library", proving ownership with the current
shared Darkroom password (`LIGHTROOM_PASSWORD`) and choosing an email +
new password. The library is copied to the owner account and the legacy
row is kept as a backup. Until claimed, the shared password still logs in
as the legacy owner; after claiming it stops working. Keep
`LIGHTROOM_PASSWORD` set until the claim is done.

A separate, private photo library app: Next.js + React + TypeScript, with a
dark charcoal, Lightroom Classic–style module interior and cream accents
(original styling; no Adobe branding, logos, or trade dress). No GitHub
required to run or deploy it; add the repo later and connect it to the same
Vercel project.

## Classic UI

The shell follows the Classic module layout:

- **Top module bar** (`.module-bar`, modules right-aligned in
  `.module-tabs` / `.module-tab`): **Library · Develop · Map · Book ·
  Slideshow · Print**.
- **Left rail** (`.classic-left`, `.panel-stack`): Catalog, Folders,
  Collections, Presets, Snapshots, History — compact panels with small
  uppercase headers (`.panel-head`).
- **Center stage** (`.classic-center`): Library grid / Develop canvas /
  Map plot (`.map-stage`) / Book spread (`.book-stage`, `.book-page`) /
  Slideshow stage (`.slideshow-stage`) / Print preview (`.print-stage`,
  paper `.print-sheet`).
- **Right rail** (`.classic-right`): Library shows Quick Develop
  (`.quick-develop`), Keywording (`.keyword-chip`) and Metadata
  (`.metadata-grid`); Develop shows Histogram and the adjustment panels;
  other modules show their layout/output panels.
- **Bottom**: filter bar (`.filter-bar`) above the stage and a filmstrip
  (`.filmstrip`) fixed at the bottom of the shell, with History
  (`.history-list`) and Snapshots (`.snapshot-list`) in the left rail.
- **Phones**: rails stack, the right rail becomes a bottom sheet, the
  module bar wraps with a scrollable module row, and grids/panels are
  sized to avoid clipping at 360px and 390px widths. Icons are drawn SVG,
  never emoji.

Reusable panel components live in `app/panels.tsx`: `Range`, `Section`,
`Histogram`, `ColorWheel`, `ToneCurve`, `PublishQueuePanel`,
`CollectionCoverPanel`, plus `PanelHead`, `KeywordEditor`,
`MetadataPanel`, `HistoryPanel`, `SnapshotPanel`, `QuickDevelopPanel`,
`EnhancePanel`, `BatchExportPanel`, and `SharedAlbumPanel`.

## The 12 audit features

1. **Classic modules** — Library, Develop, Map, Book, Slideshow, and Print
   in one top module bar, each with its own left/center/right panels and a
   shared bottom filmstrip + filter bar.
2. **Catalog, folders, and collections** — Catalog views (all photos,
   unassigned pool, picks, rejects), folder-style grouping, and
   collections: create/rename/delete, drag photos in/out, drag to reorder,
   tick collections from a photo, multi-select bulk actions, copy/paste
   photos between collections, duplicate in place.
3. **Library organisation** — ratings (0–5 stars), Pick/Reject flags,
   search, flag/rating/keyword filters, manual/newest/name/rating sort,
   keyword editor with suggestions, and a metadata panel (title, caption,
   creator, copyright, location editable; camera/EXIF-style fields shown
   when present in the file).
4. **Quick Develop** — preset, white balance, exposure/contrast,
   highlights/shadows, clarity, vibrance, and saturation for the selected
   photos from the Library right rail, without opening Develop.
5. **Develop edit stack** — non-destructive, saved per photo: Basic
   (temp/tint, exposure, contrast, highlights/shadows/whites/blacks,
   texture/clarity/dehaze, vibrance/saturation), point Tone Curve
   (RGB + R/G/B), HSL + colour grading wheels (shadows/midtones/highlights),
   Detail (sharpening, noise reduction), Lens Corrections
   (distortion/vignette/chromatic fringe), Transform (perspective
   vertical/horizontal, scale, straighten, flip/rotate), Effects (grain,
   vignette), Calibration (shadow tint, primary hue/saturation), crop
   (free with draggable handles, original, 1:1, 4:5, 3:2, 16:9;
   rule-of-thirds / golden-ratio / diagonal overlays; straighten; focal
   point), before/after drag compare, and a live RGB + luminance histogram
   with clipping notes.
6. **Local adjustments** — brush/radial/linear masks with per-mask
   exposure/contrast/saturation, healing + clone spot removal, red-eye
   removal, and heuristic subject/sky mask starters you refine by brush.
7. **Enhance** — canvas denoise, sharpening, and 2×/4× upscale, plus a
   content-aware-fill approximation for small spots and edges, baked into
   a new copy; the original is untouched.
8. **History, snapshots, and presets** — Develop history list with
   restore, named snapshots, save/apply/delete presets (apply to selected
   photos, export/import as JSON), and copy/paste settings between photos.
   Masks, healing, red-eye, and free-crop position stay with their photo.
9. **Map** — photos with GPS coordinates plotted as pins on a schematic
   map stage with labels, counts, zoom controls, and a photo strip;
   photos without GPS are listed honestly instead of being placed.
10. **Book and Slideshow** — book spreads with page layouts, captions,
    page numbers, and a page thumbnail strip; a full-stage slideshow with
    captions, progress, and play/pause/previous/next controls.
11. **Print and batch export** — print preview on a paper sheet
    (portrait/landscape/square, single or grid layout, caption/metadata)
    with browser printing, and batch export of selected photos
    (JPEG/PNG/WebP, quality, long-edge size, sRGB or Display P3
    approximation, optional watermark, progress). Single-photo export
    bakes in the whole edit stack; originals are never modified.
12. **Publish, shared albums, tether, and sync** — publish queue for
    portfolio sections with per-item status and cover-crop sync; shared
    album links when cloud storage is connected; tethered-style import
    from a watched file picker/camera roll within browser limits; library
    sync only when the storage env vars below are set.

Also included: private password login (signed HttpOnly cookie, 7 days)
that fails closed in production until a password env var is set, an
unassigned private pool for new uploads, and cover-crop framing
(focal point + zoom) per collection and per portfolio section, synced to
`sabrina_photo_sections.cover_x/cover_y/cover_zoom` on publish when
connected.

## Honest limits (vs Adobe Lightroom / Camera Raw)

- **No Adobe AI and no RAW develop.** This is not Adobe Camera Raw: there
  are no Adobe AI models, no camera/lens profiles, and no Adobe-grade
  subject/sky detection.
- **Embedded preview only for RAW.** RAW files are not developed; at best
  the embedded JPEG preview inside the file is what you see and edit.
  Everyday editing works on the JPEG/PNG/WebP you uploaded.
- **Masks are heuristic.** Subject/sky masks are colour-and-position
  guesses to start from, not AI segmentation — refine them with the brush
  and check edges.
- **Denoise/upscale are canvas operations.** Enhance smooths and
  resamples pixels in the browser; it does not recover real detail the
  way Adobe's AI denoise/super-resolution does, and large upscales soften.
- **Content-aware fill is an approximation.** Healing/clone/fill copy and
  blend nearby pixels; busy backgrounds will show it.
- **Tether has browser limits.** A web page cannot hold a true USB camera
  tether: no live view, no camera control, and imports depend on the
  browser's file/camera pickers and permissions. Treat it as watched
  import, not tethered capture.
- **Sync only if env is set.** Cloud sync, shared albums, and publishing
  exist only when the env vars below are configured. Without them the
  library is on-device only and clearly labelled; there is no fake sync,
  no public link, and device-mode photos do not move to the cloud
  automatically later.
- **Display P3 is approximate.** The canvas pipeline is sRGB-based, so
  P3 export is an approximation and colours may shift slightly in P3
  viewers; sRGB is the accurate path.
- Lens correction, perspective transform, clarity/texture, dehaze,
  sharpening, noise reduction, calibration, and red-eye are manual canvas
  approximations — useful for everyday fixes, not a substitute for
  Adobe's RAW pipeline on difficult files.
- Pixel-level edits cap export at 3000px on the long edge so phones stay
  responsive; basic edits export up to 4000px. The Map stage is a
  schematic plot of GPS coordinates, not a street-map tile service.

## Storage — honest states

- With `DATABASE_URL` + a connected private Blob store (`BLOB_STORE_ID`
  via OIDC, or a static `BLOB_READ_WRITE_TOKEN`): library
  state syncs to Neon table `sabrina_lightroom_state` (same Neon database as
  the portfolio; portfolio tables untouched until publish), and originals are
  stored in a **private** Blob store, served only through the locked
  `/api/photo` route. Uploads refuse a public store on purpose.
- Without them: photos and edits persist in this browser only (IndexedDB),
  clearly labelled "On this device only" in the header. No fake cloud sync.
  Note: device-mode photos do not move to the cloud automatically later;
  re-add them after connecting storage if you want them synced.

## Setup (Vercel, no GitHub needed)

1. Create/open the Vercel project `sabrina-lightroom` (framework: Next.js).
2. Project → Settings → Environment Variables (Production), add:
   - `LIGHTROOM_PASSWORD` — your private login password (choose a strong one;
     `ADMIN_PASSWORD` is accepted as a fallback name). **Required.**
   - `DATABASE_URL` — same Neon value as sabrina-photography (enables cloud
     library + publish). `POSTGRES_URL` also accepted.
   - A **private** Blob store connected to this project (Storage → Blob →
     create a private store → connect). Connecting sets `BLOB_STORE_ID`
     (OIDC) automatically; a static `BLOB_READ_WRITE_TOKEN` also works.
     Required for cloud originals; do not reuse the portfolio's public
     store here.
   - `PORTFOLIO_BLOB_READ_WRITE_TOKEN` — optional, for Publish: token from the
     public Blob store used by sabrina-photography, so published copies get a
     public URL. Without it, Publish stays disconnected (the private store
     is never used for public copies).
3. Redeploy. Open the site, log in, add photos.
4. Later, when the GitHub repo exists: push this folder, then Vercel project →
   Settings → Git → connect the repo for auto-deploys. Env vars stay as-is.

Uploads through the server are capped near Vercel's ~4.5 MB request limit;
larger photos are shrunk client-side to max 3000px JPEG before cloud upload.

## Local

```bash
npm install
npm run dev        # local preview login (no password set locally)
LIGHTROOM_PASSWORD=... npm run build && npm start
npm run typecheck
```
