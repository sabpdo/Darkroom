# Darkroom

**Sort, edit, and publish photos from your browser**

[![Live site](https://img.shields.io/badge/Live-photo--darkroom.vercel.app-black?style=for-the-badge&logo=vercel)](https://photo-darkroom.vercel.app)
[![Next.js](https://img.shields.io/badge/Next.js-15-black?style=for-the-badge&logo=next.js)](https://nextjs.org/)
[![Neon](https://img.shields.io/badge/Neon-Postgres-green?style=for-the-badge&logo=postgresql)](https://neon.tech/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue?style=for-the-badge&logo=typescript)](https://www.typescriptlang.org/)

![Darkroom](https://photo-darkroom.vercel.app/opengraph-image)

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [Prerequisites](#prerequisites)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Project Structure](#project-structure)
- [Development](#development)
- [Deployment](#deployment)
- [How It Works](#how-it-works)
- [Accounts and Storage](#accounts-and-storage)
- [Security](#security)
- [Honest Limits](#honest-limits)

---

## Overview

Darkroom is my private photo workspace in the browser: the place photos go between the camera and my [photography portfolio](https://sabrina-photography.vercel.app). It is organized as three stages — **Cull** to find the keepers, **Edit** to make them yours, and **Deliver** to export, print, and publish — with Map, Book, and Slideshow living inside Deliver.

Editing is non-destructive and built around stacked sliders with hollow circle thumbs, or start from a preset and blend it in with an Amount slider. Originals are never modified, every step lands in history, and the owner account can publish finished photos straight into portfolio chapters with their cover crop synced.

Live at [photo-darkroom.vercel.app](https://photo-darkroom.vercel.app). Accounts are private: each person gets an isolated library, and only the owner can publish to the portfolio.

### Key Capabilities

- **Cull**: grid, single, compare, and survey views with ratings, pick/reject flags, and keyboard flow
- **Edit**: a full non-destructive edit stack driven by sliders, presets, and looks
- **Deliver**: batch export, print layouts, book spreads, and slideshows
- **Publish**: send finished photos to the photography portfolio, cover crop included
- **Private libraries**: per-account storage, with an honest on-device mode when cloud storage is not connected

---

## Features

### Cull

- **Four views**: grid, single, compare (side by side), and survey (many at once), switchable by keyboard
- **Ratings and flags**: 0–5 stars, Pick/Reject flags, and advance-after-rating flow for fast passes
- **Catalog and collections**: all photos, unassigned pool, picks, and rejects; collections you can create, rename, drag photos into, reorder, and copy or paste photos between
- **Organization**: search, flag/rating/keyword filters, manual/newest/name/rating sort, keyword editor with suggestions, and a metadata panel (title, caption, creator, copyright, location editable; camera fields shown when present in the file)
- **Quick Develop**: preset, white balance, exposure, contrast, highlights/shadows, clarity, vibrance, and saturation for selected photos without opening Edit
- **Multi-select**: bulk actions, duplicate in place, and virtual copies that cannot undo past their copied settings

### Edit

- **Sliders**: label and value on one line, thin track full width below, hollow circle thumb; drag the number to scrub, click it to type
- **Presets and looks**: start from a preset and blend it with the Amount slider; save, apply, and delete your own presets, export and import them as JSON, and copy/paste settings between photos
- **Basic panel**: temperature/tint, exposure, contrast, highlights/shadows/whites/blacks, texture/clarity/dehaze, vibrance/saturation
- **Tone curve**: point curve for RGB and individual R/G/B channels
- **Color**: HSL bands and color grading wheels for shadows, midtones, and highlights, plus calibration (shadow tint, primary hue/saturation)
- **Detail and lens**: sharpening, noise reduction, distortion, vignette, and chromatic fringe correction
- **Transform and crop**: perspective, scale, straighten, flip/rotate; free crop with draggable handles, aspect presets (original, 1:1, 4:5, 3:2, 16:9), rule-of-thirds/golden-ratio/diagonal overlays, and a focal point
- **Effects**: grain and vignette
- **Local adjustments**: real segmentation masks (subject/sky/background/people, SegFormer ADE20K running in the browser) plus brush, radial, and linear masks, each with per-mask exposure/contrast/saturation; healing and clone spot removal; red-eye removal
- **Enhance**: canvas denoise, sharpening, and 2x/4x upscale baked into a new copy — the original stays untouched
- **Before/after**: hold or drag to compare with the original at any time
- **Histogram**: live RGB and luminance histogram with clipping notes
- **History and snapshots**: every step is recorded and restorable; named snapshots freeze a look to return to. Masks, healing, red-eye, and free-crop position stay with their photo when settings are copied

### Deliver

- **Batch export**: selected photos as JPEG/PNG/WebP with quality, long-edge size, color space choice, optional watermark, and progress; single-photo export bakes in the whole edit stack
- **Export presets**: save export settings per account and reuse them
- **Print**: preview on a paper sheet (portrait/landscape/square, single or grid, caption and metadata) with browser printing
- **Book**: spreads with page layouts, captions, page numbers, and a page thumbnail strip
- **Slideshow**: full-stage playback with captions, progress, and play/pause/previous/next
- **Map**: photos with GPS coordinates plotted as pins on a schematic stage with labels, counts, zoom, and a photo strip; photos without GPS are listed honestly instead of being placed
- **Publish queue**: send photos to portfolio sections with per-item status and cover-crop sync
- **Shared albums**: shareable album links when cloud storage is connected
- **Watched import**: import from a file picker or camera roll within browser limits

The shell adapts to phones: rails stack, the right rail becomes a bottom sheet, and grids and panels are sized to avoid clipping at small widths. Icons are drawn SVG throughout.

---

## Tech Stack

### Frontend

- **Framework**: Next.js 15 (App Router)
- **Language**: TypeScript
- **UI**: React 19, hand-written CSS, original dark charcoal styling with cream accents
- **Image pipeline**: browser canvas rendering for preview and export, shared between both so what you see is what exports

### Backend and Services

- **Database**: Neon Postgres for account libraries and publish state
- **Storage**: Vercel Blob — a private store for originals, served only through a locked API route; a separate public store receives published portfolio copies
- **Authentication**: email and password accounts, scrypt-hashed with per-user salts, server-side sessions with only the token hash stored
- **Hosting**: Vercel

---

## Prerequisites

- **Node.js**: v20.9 or higher (pinned in `package.json` engines: `>=20.9.0 <25`)
- **npm**: package manager
- **Neon account and Vercel Blob stores**: for cloud libraries and publishing (optional locally — without them the library is on-device only and labeled as such)

---

## Getting Started

### 1. Clone the Repository

```bash
git clone https://github.com/sabpdo/Darkroom.git
cd Darkroom
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Set Up Environment Variables

Create a `.env.local` file (see below). Locally, with no password set, a preview login is available; in production the login fails closed until the password variables are set.

### 4. Run the Development Server

```bash
npm run dev
```

The app will be available at `http://localhost:3000`.

---

## Environment Variables

Names only — real values live in Vercel, never in this repo.

| Variable | Description | Required |
|----------|-------------|----------|
| `LIGHTROOM_PASSWORD` | Legacy owner password, used to claim the pre-accounts library (`ADMIN_PASSWORD` accepted as a fallback name) | Until owner claim is done |
| `DATABASE_URL` | Neon Postgres connection string for cloud libraries and publish (`POSTGRES_URL` also accepted) | For cloud sync |
| `BLOB_STORE_ID` | Private Blob store connected to the project (set automatically via OIDC when connected); enables server storage + thumbnail derivatives | For cloud storage |
| `BLOB_READ_WRITE_TOKEN` | Read-write token **from that same private store**; required for client-direct retained originals over ~4.4 MB (OIDC alone cannot mint upload tokens). If it names a different store than `BLOB_STORE_ID`, the token wins on every path and only OIDC thumbnails turn off | For retained RAW/oversized originals |
| `PORTFOLIO_BLOB_READ_WRITE_TOKEN` | Token for the public Blob store used by the photography portfolio, so published copies get a public URL | For Publish |
| `PORTFOLIO_DATABASE_URL` | Portfolio database connection, if separate | Optional |
| `DARKROOM_SIGNUP_MODE` | `open`, `allowlist`, or `closed` (default: closed, or allowlist when one is set; open is explicit opt-in) | Optional |
| `DARKROOM_SIGNUP_ALLOWLIST` | Comma-separated emails and/or `@domain` entries allowed to sign up | Optional |
| `DARKROOM_MAX_ACCOUNTS` | Total account cap (default 100, `0` = unlimited) | Optional |
| `RESEND_API_KEY` + `DARKROOM_EMAIL_FROM` | Send email-verification and password-reset links via Resend; setting both turns verification on for new accounts | For verification/reset |
| `DARKROOM_APP_URL` | Public base URL used in verification/reset links | Optional |
| `DARKROOM_REQUIRE_EMAIL_VERIFICATION` | `1` forces verification even if mail delivery is broken | Optional |
| `DARKROOM_LIBRARY_MAX_BYTES` | Library save body cap (default 16 MB; delta saves are far smaller) | Optional |
| `DARKROOM_MAX_IMAGE_PIXELS` | Upload pixel cap (default 80 MP) | Optional |
| `DARKROOM_USER_STORAGE_MAX_BYTES` | Per-account private-blob quota (default 2 GB, owner 20 GB; `0` = off) | Optional |

Uploads through the server are capped near Vercel's roughly 4.5 MB request limit; larger photos re-encode at original dimensions first and only downscale when needed (the import summary says so). Original RAW/oversized files (up to 150 MB) upload client-direct from the browser to the private store with a scoped signed token, bypassing the serverless cap; the server then range-reads the head bytes, checks magic bytes against the extension and the stored size, and deletes mismatches before recording the original as retained (quota-reserved before the token is minted). Without a read-write token from the same private store the photo is labeled as not retained (OIDC alone cannot mint client upload tokens, and when a token names a different store than the OIDC connection the token wins on every path, so uploads and verification cannot split). A verified original is claimed at verify time, so the 24h unclaimed-upload sweep can never delete it while its library save is pending; failed/cancelled uploads release their quota reservation immediately. Uploads refuse a public store on purpose — originals only ever go to the private store.

---

## Project Structure

```
Darkroom/
├── app/
│   ├── page.tsx      # The workspace: Cull, Edit, Deliver, Map, Book, Slideshow
│   ├── panels.tsx    # Reusable panels: sliders, histogram, curve, wheels, history
│   ├── api/          # Auth, library sync, photo serving, publish routes
│   ├── icons/        # Drawn SVG icons
│   ├── manifest.ts   # PWA manifest
│   ├── opengraph-image.tsx
│   └── globals.css   # Site styles
├── lib/
│   ├── types.ts          # Library, photo, edits, preset, and mask types
│   ├── render.ts         # Canvas render pipeline shared by preview and export
│   ├── audit.ts          # EXIF/GPS parsing, catalog backup, PDF, export naming
│   ├── exif-write.ts     # EXIF embedding for exported JPEGs
│   ├── rawdecode.ts      # LibRaw WASM decode (working copy + native export)
│   ├── segment.ts        # SegFormer masks (SRI-verified CDN bundle)
│   ├── library-delta.ts  # Delta saves + three-way catalog merge (pure)
│   ├── accounts.ts       # Accounts, libraries, quota/orphan tracking
│   └── server-store.ts   # Blob/photo serving, sniffing, metadata stripping
└── tests/                # node --test unit/regression tests (CI runs them)
```

---

## Development

```bash
npm run dev        # development server (local preview login)
npm run build      # production build
npm start          # production server
npm run typecheck  # TypeScript check
npm run lint       # typecheck + test syntax
npm test           # node --test security-helper tests
```

---

Darkroom is installable (PWA manifest + service worker). The service worker caches only the app shell and static assets for offline opening; API responses and photos are never cached. Signup is closed by default (allowlist when one is configured); open signup requires `DARKROOM_SIGNUP_MODE=open`. Per-account storage quota defaults to 2 GB (owner 20 GB). Deleted photos go to Trash with originals kept until permanently deleted, catalog restore is confirm-first with an automatic backup and undo, and batch export downloads one ZIP.

## Deployment

Deployed on Vercel (project `photo-darkroom`) from this repo (`sabpdo/Darkroom`). Pushes to `main` auto-deploy; a failed Vercel build is never promoted, so production keeps serving the last good deployment. GitHub CI (`.github/workflows/ci.yml`) runs typecheck + tests + build on every push/PR, but it does not by itself gate Vercel promotion — to make CI a hard gate, require the CI check in branch protection / Vercel deployment checks in the repo/project settings. Set the environment variables above in Vercel (Production) and redeploy after changing them; connecting a private Blob store to the project sets `BLOB_STORE_ID` automatically.

---

## How It Works

### Three Stages, One Library

Cull, Edit, and Deliver are views over the same library, with a shared filmstrip and filter bar. Ratings and flags set while culling carry into export selection; edits made in Edit are what Deliver exports and what Publish sends to the portfolio. Map, Book, and Slideshow live inside Deliver rather than competing for top-level space.

### Non-Destructive by Construction

An edit is data, not pixels: each photo stores its adjustment stack, and preview and export run the same canvas render pipeline over the untouched original. History records each named step (preset applied, mask added, crop changed) so any point can be restored, and snapshots freeze a full look. Copying settings between photos deliberately leaves masks, healing, red-eye, and free-crop position behind, because those belong to one frame.

### Publish, Not Export-and-Reupload

The owner account publishes directly into photography portfolio chapters. The publish queue tracks each item's status, and the cover crop (focal point and zoom) syncs to the portfolio section, so the chapter cover framing set here is the framing visitors see.

---

## Accounts and Storage

- Each account has an isolated library: its own Neon row, its own Blob upload prefix, and its own on-device library key
- Only the owner account can publish to the portfolio or see the Portfolio admin link; the server returns 403 for other accounts
- The pre-accounts library is claimed from the login screen via "Claim owner library", proving ownership with the legacy shared password and choosing an email and new password. The library is copied to the owner account and the legacy row kept as a backup; after claiming, the shared password stops working
- With `DATABASE_URL` and a connected private Blob store, library state syncs to Neon and originals live in the private store, served only through the locked `/api/photo` route
- Without them, photos and edits persist in this browser only (IndexedDB), clearly labeled "On this device only" in the header. There is no fake cloud sync, and device-mode photos do not move to the cloud automatically later — re-add them after connecting storage

---

## Security

- **Accounts**: scrypt password hashes with per-user salts; sessions are random tokens in an httpOnly, SameSite=Lax cookie with only the token hash stored server-side (30 days, max 10 per account, list/revoke via `GET|POST /api/sessions`). Password change (`POST /api/account/password`) revokes other sessions.
- **Signup bounds**: `DARKROOM_SIGNUP_MODE` / `DARKROOM_SIGNUP_ALLOWLIST` / `DARKROOM_MAX_ACCOUNTS` cap who can register; the quota is enforced inside the signup transaction. Existing accounts are never affected by these settings.
- **Verification and reset**: single-use, hashed, expiring tokens (`POST /api/verify-email`, `/api/verify-email/resend`, `/api/password-reset`, `/api/password-reset/confirm`), delivered via Resend when `RESEND_API_KEY` + `DARKROOM_EMAIL_FROM` are set. Reset consumes the token, changes the password, and revokes all sessions atomically. Responses are generic so registered addresses cannot be probed. Accounts that predate verification are grandfathered as verified.
- **Owner claim**: one transaction under an advisory lock with a single-use claim row and a unique partial index on the owner flag — exactly one claim can ever succeed, the legacy library copies only while the owner's is empty, and legacy sessions are revoked. The claim is Sabrina's to make; nothing here claims it automatically.
- **Rate limits**: persistent fixed-window counters in Neon (`darkroom_rate_limits`, hashed keys) for login/claim/signup/reset/upload/publish/library saves, with a stricter in-memory fallback if the database is unreachable.
- **CSRF**: every mutation checks Origin/Sec-Fetch-Site against the host, on top of the SameSite cookie.
- **Uploads and publishing**: files are identified by magic bytes (never the declared MIME type), SVG is rejected, dimensions/frames are pixel-capped, and published copies are stripped of EXIF/GPS/XMP before upload. Publish validates the whole batch first, uploads with bounded parallelism, inserts all portfolio rows in one transaction, and deletes or queues orphaned blobs on any failure. Removing photos from a library deletes their private blobs; unclaimed uploads expire after 24 hours.
- **Library sync**: saves are byte-capped, unknown fields and foreign blob paths are stripped server-side, and each library row carries a version. Clients that send `{ library, baseVersion, base }` get a per-item three-way merge on conflict instead of an overwrite; older unconditional saves still work.
- **Photo proxy**: `/api/photo` is owner-scoped, ETag/304-aware, privately cacheable, and serves stored WebP thumbnails with `?w=320|640|1024` (generated on upload/first use when OIDC blob auth is available, original as fallback).
- **Headers and optimizer**: CSP, HSTS, frame denial, and friends on every route; the Next image optimizer only proxies known Vercel Blob/portfolio hosts and never SVG.
- **Fail closed**: in production there is no JSON-file account store — without `DATABASE_URL` the app refuses account operations instead of writing credentials to disk. Runtime migrations are additive (`IF NOT EXISTS` tables/columns/indexes; auth tokens carry a foreign key to users — sessions intentionally do not, because the pre-claim legacy session uses a sentinel id).
- **Disclosure**: error messages and the signed-out session response reveal only what the login screen needs; server logs carry an error scope/name/code, never bodies, tokens, or connection strings. `.env*` files are git-ignored except `.env.example` (names only).

---

## Honest Limits

- **Canvas approximations**: lens correction, perspective transform, clarity/texture, dehaze, sharpening, noise reduction, calibration, and red-eye are manual canvas operations — useful for everyday fixes, not a substitute for a dedicated RAW pipeline on difficult files
- **Denoise and upscale** smooth and resample pixels in the browser; they do not recover real detail, and large upscales soften
- **Healing and fill** copy and blend nearby pixels; busy backgrounds will show it
- **Segmentation masks** run a SegFormer ADE20K model in the browser (transformers.js; first use downloads about 27 MB, then it is cached; the photo is never uploaded). Subject means the detected person, or a region you pick from what the model found — there is no generic subject class. Older approximation masks (color/position guesses) still render and are labelled as approximations
- **RAW decoding** happens in the browser with LibRaw compiled to WebAssembly (CR2/CR3/DNG/NEF/ARW and friends): camera white balance, sRGB, stored as a working-copy JPEG capped at 3000px on the long edge (large sensors decode at half size for editing). The original RAW file is retained in private storage at import, and export re-decodes it at native size; photos imported before retention existed export from the working copy and say so. If decode fails, import falls back to the embedded JPEG preview and labels the photo preview-based
- **No true tether**: a web page cannot hold a USB camera tether — no live view, no camera control; watched import depends on the browser's file and camera pickers
- **Sync only if env is set**: cloud sync, shared albums, and publishing exist only when the storage variables are configured
- **Display P3 is approximate**: the canvas pipeline is sRGB-based, so sRGB is the accurate export path
- **Export caps**: pixel-level edits cap export at 3000px on the long edge so phones stay responsive, except native re-decodes of retained RAW originals, which export at native size within the device pixel-area budget; basic edits export up to 4000px. The Map stage is a schematic plot of GPS coordinates, not a street-map tile service

## Audit hardening (Jan 2027)

Audit 1-33 pass: orphan-retry quota release, preserved-blob grace sweep, retention/decode caps aligned at 150 MB, import cancel aborts upload+decode, batch-aware rate limits, catalog merge via local merge + delta (no double-catalog 413), CSP without a script CDN, export EXIF/filename restored with a native-decode cache, and a mobile layout pass (bottom chrome, reference/compare panes, crop height, login/import/deliver at 320px, landscape two-column edit, scrolling menus).

Owner bootstrap/claim and auth rate limits fail closed and reserve atomically; catalog restore requires confirmation with a backup download and undo snapshot; float rendering is area-budgeted by device with cooperative cancellation; segmentation is SRI-verified and revision-pinned under CSP; publish is payload-scoped idempotent with deterministic ids/blobs; history/snapshots are byte-pruned; RAW originals are retained before working copies with server verification; imports are byte-bounded with content-hash duplicate detection; saves flush on pagehide/logout; uploads reserve quota before bytes move; private photos revalidate instead of immutable caching. iPhone Safari and real CR2 device checks remain Sabrina's to verify: large-RAW import/native export on a real iPhone is **unverified** (mitigations in place — original retained before decode, half-size decode and 2000px working copy on constrained devices, chunked multipart original upload, skipped whole-file hash over 30 MB — but no device test has confirmed memory headroom).
