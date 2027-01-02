"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Aspect, Collection, CoverCrop, Edits, Flag, Grading, HSL_BANDS, HslBandName, Library, Mask, MaskComponent, MaskType,
  Photo, Preset, QueueItem, applyPreset, aspectValue, defaultEdits, emptyLibrary, filterCss,
  hasAdvancedEdits, newMask, normalizeEdits, normalizeLibrary, normalizeLibraryWithReport, normalizePreset, presetFromEdits,
  SYNC_GROUPS, applySyncGroups, type SyncGroupId, type OutputSharpenTarget,
  LENS_PROFILES, CAMERA_PROFILES, CALIBRATION_PRESETS,
  applyLensProfile, applyCameraProfile, applyCalibrationPreset,
} from "@/lib/types";
import { cropFractionsFor, displayToFullFrame, fullFrameToDisplay, loadImage, maskOverlayUrl, renderEdited } from "@/lib/render";
import { SEG_DOWNLOAD_MB, segmentPhoto, segmenterLoaded, type SegLabelMask } from "@/lib/segment";
import { CollectionCoverPanel, ColorWheel, EditedPreview, Histogram, PublishQueuePanel, Range, Section, SectionGroup, ToneCurve, type Section as PortfolioSection } from "./panels";
import { computeDelta, deltaBytes, deltaIsEmpty, stripForWire } from "@/lib/library-delta";
import { buildZip } from "@/lib/zip";
import { RAW_ACCEPT, RAW_EXTENSIONS, isRawFilename } from "@/lib/raw-formats";
import { safeOriginalFilename } from "@/lib/original-format";

/* Darkroom: Sabrina's private photo workspace. Stages are Cull / Edit /
   Deliver (Map, Book, Slideshow and Print live inside Deliver / the more
   menu). Original name, mark and drawn icons; no emoji.
   Newer per-photo fields (keywords, faces, GPS, EXIF, snapshots, history,
   smart previews, comments, enhance) are read/written defensively via
   `any` so this page keeps working whether or not lib/types.ts has been
   extended with them yet. lib/audit.ts is loaded dynamically if present. */

/* ---------------- icons (drawn, no emoji) ---------------- */
const I = ({ d, size = 17, fill = false }: { d: string; size?: number; fill?: boolean }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={fill ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
const icon = {
  upload: "M12 16V4m0 0 4 4m-4-4L8 8M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3",
  lock: "M6 11V8a6 6 0 1 1 12 0v3M5 11h14v9H5zM12 15v2",
  plus: "M12 5v14M5 12h14",
  star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z",
  flag: "M5 21V4m0 1h11l-2.5 3.5L16 12H5",
  x: "M6 6l12 12M18 6L6 18",
  check: "M4.5 12.5 10 18 19.5 6.5",
  copy: "M9 9h10v11H9zM5 15H4V4h11v1",
  paste: "M9 4h6v3H9zM9 5H6v15h12V5h-3",
  download: "M12 4v12m0 0 4-4m-4 4-4-4M4 19h16",
  trash: "M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13",
  search: "M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zm4.5 10.5L20 20",
  image: "M4 5h16v14H4zM4 15l5-5 4 4 3-3 4 4M9 9h.01",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  layers: "M12 3 3 8l9 5 9-5zM3 13l9 5 9-5",
  inbox: "M4 13l2-8h12l2 8v6H4zM4 13h5l1.5 2h3L15 13h5",
  sliders: "M5 7h9M18 7h1M5 17h3M12 17h7M16 4v6M10 14v6",
  send: "M4 12 20 4l-5 16-3.5-6.5zM11.5 13.5 20 4",
  pencil: "M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zm9.5-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  focal: "M12 2v4M12 18v4M2 12h4M18 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm0 3.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6z",
  redeye: "M2.5 12S6 5.5 12 5.5c2.4 0 4.5 1 6.2 2.3M21.5 12S18 18.5 12 18.5c-2.4 0-4.5-1-6.2-2.3M12 9.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4zM4 4l16 16",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  compare: "M12 3v18M12 5H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6M12 5h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-6",
  chart: "M4 20V10M10 20V4M16 20v-8M22 20H2",
  brush: "M4 20c3 0 5-1.5 5-4L15.5 9.5a2.1 2.1 0 0 0-3-3L6 13c-2.5 0-4 2-4 4l2 3zM14 5l5 5",
  heal: "M7 21a4 4 0 0 1-4-4c0-3 2-5 4-5h10v9zM13 4l7 7M17 3l4 4",
  aperture: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 5a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  wheel: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v9l7.8 4.5M12 12L4.2 16.5",
  bookmark: "M6 3h12v18l-6-4.5L6 21z",
  queue: "M4 6h13M4 12h13M4 18h8M19 15l3 3-3 3",
  cover: "M4 5h16v14H4zM4 5l8 7 8-7",
  undo: "M8 5 4 9l4 4M4 9h9a7 7 0 0 1 0 14h-3",
  crop: "M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14",
  flip: "M12 3v18M7 8l-4 4 4 4M17 8l4 4-4 4",
  rotate: "M20 12a8 8 0 1 1-2.3-5.6M20 3v5h-5",
  pin: "M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zm0-8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  book: "M5 3h14v18H5zM5 3v18M9 7h6M9 11h6",
  play: "M7 4l13 8-13 8z",
  pause: "M7 4h4v16H7zM13 4h4v16h-4z",
  printer: "M7 8V3h10v5M7 17H4V8h16v9h-3M7 14h10v7H7z",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  tag: "M3 12V4h8l9 9-8 8zM7.5 7.5h.01",
  face: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 10h.01M15 10h.01M8.5 15a5 5 0 0 0 7 0",
  share: "M12 3v12m0-12L8 7m4-4 4 4M5 13v7h14v-7",
  comment: "M4 5h16v11H9l-5 4z",
  history: "M4 12a8 8 0 1 1 2.3 5.6M4 21v-5h5M12 8v4l3 2",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9z",
  expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  prev: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  panel: "M4 5h16v14H4zM9 5v14",
  sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M20 13.5A8.5 8.5 0 1 1 10.5 4a7 7 0 0 0 9.5 9.5z",
  auto: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18",
  dropper: "M14.5 3.5a2.1 2.1 0 0 1 3 0l3 3a2.1 2.1 0 0 1 0 3l-1.2 1.2-6-6zM12.3 5.7l6 6-6.8 6.8H6v-5.5zM6 18.5 3 21",
};
/* Darkroom mark: an enlarger lamp cone over a print tray, one copper
   safelight wedge. Original line icon; matches favicon/manifest icons. */
const LogoMark = ({ size = 34 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
    <path className="logo-wedge" d="M32 30 20 50h24z" fill="#D08B5B" />
    <g fill="none" stroke="currentColor" strokeWidth="3.6" strokeLinecap="square">
      <path d="M14 12h36M20 12l4 10h16l4-10M32 22v4" />
      <path d="M10 50h44M14 57h36" />
    </g>
  </svg>
);


/* ---------------- accessibility helpers ----------------
   One place decides whether a global shortcut may run: never while
   typing, never while a modal dialog/sheet is open, and (for the
   panel toggle) never on Tab itself -- Tab always moves focus. */
const isEditableTarget = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return Boolean(el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA"
    || el.tagName === "SELECT" || el.isContentEditable
    || el.closest?.("[contenteditable='true']")));
};
const modalOpen = (): boolean =>
  typeof document !== "undefined"
  && Boolean(document.querySelector("[aria-modal='true']"));
const FOCUSABLE = "a[href],button:not([disabled]),input:not([disabled]):not([type='hidden']),"
  + "select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])";
/* Focus trap + restore for dialogs and overlay sheets. On open, focus
   moves to the first control (or the container); Tab/Shift+Tab cycle
   inside; on close, focus returns to whatever opened it. */
function useFocusTrap(ref: React.RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const node = ref.current;
    if (!node) return;
    const previous = document.activeElement as HTMLElement | null;
    const focusables = () => [...node.querySelectorAll<HTMLElement>(FOCUSABLE)]
      .filter((el) => el.offsetParent !== null || el === document.activeElement);
    const first = node.querySelector<HTMLElement>("[data-autofocus]")
      || focusables()[0] || node;
    if (!node.contains(document.activeElement)) first.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = focusables();
      if (!items.length) { e.preventDefault(); node.focus({ preventScroll: true }); return; }
      const idx = items.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && idx <= 0) { e.preventDefault(); items[items.length - 1].focus(); }
      else if (!e.shiftKey && idx === items.length - 1) { e.preventDefault(); items[0].focus(); }
      else if (idx === -1) { e.preventDefault(); items[0].focus(); }
    };
    node.addEventListener("keydown", onKey);
    return () => {
      node.removeEventListener("keydown", onKey);
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    };
  }, [ref, active]);
}
/* Arrow-key navigation for tablists and menus (roving focus, Home/End,
   wrap-around). Tabs activate on arrow, per the ARIA tabs pattern. */
const arrowNav = (selector: string, activate: boolean) =>
  (e: React.KeyboardEvent<HTMLElement>) => {
    const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)]
      .filter((el) => !(el as HTMLButtonElement).disabled);
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement as HTMLElement);
    if (idx === -1 && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault(); e.stopPropagation();
    const next = e.key === "Home" ? 0
      : e.key === "End" ? items.length - 1
      : (idx + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1)
        + items.length) % items.length;
    items[next].focus();
    if (activate) items[next].click();
  };
const tabListKeys = arrowNav("[role='tab']", true);
const menuKeys = arrowNav("[role='menuitem'],[role='menuitemradio'],[role='menuitemcheckbox']", false);
const groupKeys = arrowNav("button:not([disabled]),a[href]", false);

/* ---------------- walkthrough ----------------
   Click-through intro shown on first open; replay from More > Walkthrough,
   or preview from the login screen. Plain pages, drawn icons only. */
const TOUR_STEPS: { icon: string; title: string; body: string; points: [string, string][] }[] = [
  { icon: "aperture", title: "Welcome to Darkroom",
    body: "Your private place to sort, edit, and share your photos. It works in three stages, and your originals are never changed.",
    points: [["grid", "Cull — pick the keepers"], ["sliders", "Edit — make them yours"], ["send", "Deliver — export and share"]] },
  { icon: "grid", title: "Cull: find the keepers",
    body: "Import a shoot, then move fast. Rate with the number keys, flag picks and rejects, and compare near-duplicates side by side.",
    points: [["star", "1–5 to rate, P to pick, X to reject"], ["compare", "Compare and Survey views for close calls"], ["folder", "Collections and folders to stay organized"]] },
  { icon: "sliders", title: "Edit: shape the photo",
    body: "Start from a preset and blend it with the Amount slider, or work the circle sliders yourself — light, color, curve, crop, and masks.",
    points: [["sparkle", "Presets you can dial up or down"], ["eye", "Hold to see the original, any time"], ["history", "History and snapshots if you change your mind"]] },
  { icon: "send", title: "Deliver: send it out",
    body: "Export finished photos at the size you need, print them, build a book or slideshow, or publish straight to your portfolio.",
    points: [["download", "Export with size and watermark options"], ["book", "Books, slideshows, and prints"], ["pin", "A map of where your photos were taken"]] },
  { icon: "lock", title: "Your photos stay yours",
    body: "Edits sit on top of the original file, so nothing is ever overwritten. Your library is private to your account, and Backup saves a copy of your catalog.",
    points: [["check", "Non-destructive, always undoable"], ["lock", "Private library, your account only"], ["history", "Replay this tour from the More menu"]] },
];
function Walkthrough({ onClose, onTrySample }: { onClose: () => void; onTrySample?: () => void }) {
  const [step, setStep] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);
  useFocusTrap(cardRef, true);
  const last = step === TOUR_STEPS.length - 1;
  const cur = TOUR_STEPS[step];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") setStep((v) => Math.min(TOUR_STEPS.length - 1, v + 1));
      else if (e.key === "ArrowLeft") setStep((v) => Math.max(0, v - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="tour-scrim" onClick={onClose}>
      <div ref={cardRef} className="tour-card" role="dialog" aria-modal="true"
        aria-labelledby="tour-title" tabIndex={-1}
        onClick={(e) => e.stopPropagation()}>
        <button type="button" className="tour-skip" onClick={onClose}>Skip</button>
        <div className="tour-art" key={step}>
          <span className="tour-ring"><I d={icon[cur.icon as keyof typeof icon]} size={44} /></span>
        </div>
        <h2 id="tour-title">{cur.title}</h2>
        <p>{cur.body}</p>
        <ul className="tour-points">
          {cur.points.map(([ic, text]) => (
            <li key={text}><I d={icon[ic as keyof typeof icon]} size={16} /><span>{text}</span></li>
          ))}
        </ul>
        <div className="tour-dots" aria-hidden="true">
          {TOUR_STEPS.map((_, i) => <span key={i} className={i === step ? "on" : ""} />)}
        </div>
        <div className="tour-nav">
          <button type="button" className="btn ghost" disabled={step === 0}
            onClick={() => setStep(step - 1)}>Back</button>
          {last && onTrySample ? (
            <button type="button" className="btn grow" autoFocus
              onClick={() => { onClose(); onTrySample(); }}>Try with sample photos</button>
          ) : (
            <button type="button" className="btn grow" autoFocus
              onClick={() => (last ? onClose() : setStep(step + 1))}>
              {last ? "Start" : "Next"}</button>
          )}
        </div>
        <p className="tour-count" role="status">Step {step + 1} of {TOUR_STEPS.length}</p>
      </div>
    </div>
  );
}

type ThemePref = "dark" | "light" | "system";
/* UUIDs lead retained-original pathnames and the server only accepts
 * UUID-shaped names, so the fallback (no crypto.randomUUID, e.g.
 * older Safari / non-secure contexts) must still mint a real v4 UUID
 * from getRandomValues instead of a random string the server rejects. */
const uid = (): string => {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
/* Phones / low-memory devices: large-RAW import and native export use
 * lighter decode settings (see lib/rawdecode.ts). Safari exposes no
 * deviceMemory, so iPhone/iPad UA + touch + small screen count too.
 * Large RAW on a real iPhone is still unverified — see README. */
const constrainedDevice = (): boolean => {
  try {
    const nav: any = navigator;
    const mem = Number(nav.deviceMemory || 0);
    if (mem && mem <= 4) return true;
    if (/iPhone|iPad|Android/i.test(String(nav.userAgent || ""))) return true;
    return Number(nav.maxTouchPoints || 0) > 1
      && Math.min(screen.width, screen.height) < 900;
  } catch { return false; }
};
const edited = (raw: Edits) => { const e = normalizeEdits(raw);
  return e.exposure !== 0 || e.contrast !== 0 || e.saturation !== 0 || e.zoom !== 1 || e.aspect !== "original" || e.focalX !== 50 || e.focalY !== 50 || hasAdvancedEdits(e); };
type Module = "library" | "develop" | "map" | "book" | "slideshow" | "print";
const MODULES: { id: Module; label: string }[] = [
  { id: "library", label: "Cull" }, { id: "develop", label: "Edit" },
  { id: "print", label: "Deliver" }, { id: "map", label: "Map" },
  { id: "book", label: "Book" }, { id: "slideshow", label: "Slideshow" },
];
/* ---------- formatting helpers (plurals, dates, camera names) ---------- */
const plural = (n: number, word: string, many = word + "s") => `${n} ${n === 1 ? word : many}`;
const fmtDate = (v: any): string => {
  if (v === undefined || v === null || v === "") return "";
  let d: Date;
  if (typeof v === "number") d = new Date(v);
  else {
    const m = String(v).match(/^(\d{4})[:\/-](\d{2})[:\/-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
    d = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : new Date(v);
  }
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
};
const BRANDS: Record<string, string> = {
  canon: "Canon", nikon: "Nikon", "nikon corporation": "Nikon", sony: "Sony",
  fujifilm: "Fujifilm", fuji: "Fujifilm", leica: "Leica", olympus: "Olympus",
  "om digital solutions": "OM System", panasonic: "Panasonic", apple: "Apple",
  samsung: "Samsung", google: "Google", pentax: "Pentax", ricoh: "Ricoh",
  hasselblad: "Hasselblad", sigma: "Sigma", tamron: "Tamron",
};
const cameraName = (make: any, model: any): string => {
  const brand = BRANDS[String(make || "").trim().toLowerCase()] || String(make || "").trim();
  let name = String(model || "").trim();
  if (brand && name.toLowerCase().startsWith(brand.toLowerCase() + " ")) name = name.slice(brand.length + 1);
  if (brand && name.toLowerCase() === brand.toLowerCase()) name = "";
  return [brand, name].filter(Boolean).join(" ");
};
/* History label from the edit diff, e.g. "Exposure +0.60 stops". */
const historyLabel = (prev: any, next: any): string => {
  const parts: string[] = [];
  const signed = (v: number) => (v > 0 ? "+" : "") + v;
  const num = (label: string, a: any, b: any, fmt: (v: number) => string) => {
    if (typeof b === "number" && a !== b) parts.push(`${label} ${fmt(b)}`);
  };
  num("Exposure", prev?.exposure, next.exposure, (v) => `${v > 0 ? "+" : ""}${(v / 100).toFixed(2)} stops`);
  num("Contrast", prev?.contrast, next.contrast, signed);
  num("Saturation", prev?.saturation, next.saturation, signed);
  const basicLabels: Record<string, string> = { temp: "Temperature", tint: "Tint", highlights: "Highlights",
    shadows: "Shadows", whites: "Whites", blacks: "Blacks", texture: "Texture",
    clarity: "Clarity", dehaze: "Dehaze", vibrance: "Vibrance" };
  for (const [k, label] of Object.entries(basicLabels))
    num(label, prev?.basic?.[k], next.basic?.[k], signed);
  num("Crop zoom", prev?.zoom, next.zoom, (v) => v.toFixed(2) + "x");
  num("Focal across", prev?.focalX, next.focalX, (v) => v + "%");
  num("Focal down", prev?.focalY, next.focalY, (v) => v + "%");
  num("Straighten", prev?.straighten, next.straighten, (v) => v.toFixed(1) + " degrees");
  num("Sharpening", prev?.detail?.sharpen, next.detail?.sharpen, String);
  num("Sharpening radius", prev?.detail?.radius, next.detail?.radius, (v) => v.toFixed(1));
  num("Noise reduction", prev?.detail?.noise, next.detail?.noise, String);
  num("Color noise", prev?.detail?.noiseColor, next.detail?.noiseColor, String);
  num("Lens distortion", prev?.lens?.distortion, next.lens?.distortion, signed);
  num("Lens vignette", prev?.lens?.vignette, next.lens?.vignette, signed);
  num("Chromatic fringe", prev?.lens?.chromatic, next.lens?.chromatic, signed);
  num("Geometry vertical", prev?.transform?.vertical, next.transform?.vertical, signed);
  num("Geometry horizontal", prev?.transform?.horizontal, next.transform?.horizontal, signed);
  num("Geometry scale", prev?.transform?.scale, next.transform?.scale, (v) => v + "%");
  num("Grain", prev?.effects?.grain, next.effects?.grain, String);
  num("Grain size", prev?.effects?.grainSize, next.effects?.grainSize, String);
  num("Grain roughness", prev?.effects?.grainRoughness, next.effects?.grainRoughness, String);
  num("Vignette", prev?.effects?.vignette, next.effects?.vignette, signed);
  num("Vignette midpoint", prev?.effects?.vignetteMidpoint, next.effects?.vignetteMidpoint, String);
  num("Vignette feather", prev?.effects?.vignetteFeather, next.effects?.vignetteFeather, String);
  num("Shadow tint", prev?.calibration?.shadowTint, next.calibration?.shadowTint, signed);
  num("Red primary hue", prev?.calibration?.redHue, next.calibration?.redHue, signed);
  num("Red primary saturation", prev?.calibration?.redSat, next.calibration?.redSat, signed);
  num("Green primary hue", prev?.calibration?.greenHue, next.calibration?.greenHue, signed);
  num("Green primary saturation", prev?.calibration?.greenSat, next.calibration?.greenSat, signed);
  num("Blue primary hue", prev?.calibration?.blueHue, next.calibration?.blueHue, signed);
  num("Blue primary saturation", prev?.calibration?.blueSat, next.calibration?.blueSat, signed);
  num("Grading blending", prev?.grading?.blending, next.grading?.blending, String);
  num("Grading balance", prev?.grading?.balance, next.grading?.balance, signed);
  for (const band of HSL_BANDS) for (const k of ["hue", "saturation", "luminance"] as const)
    num(`${band[0].toUpperCase() + band.slice(1)} ${k}`, prev?.grading?.hsl?.[band]?.[k], next.grading?.hsl?.[band]?.[k], signed);
  if (prev?.flipH !== next.flipH || prev?.flipV !== next.flipV) parts.push("Flip");
  if (prev?.rotate !== next.rotate) parts.push(`Rotate ${next.rotate} degrees`);
  if (JSON.stringify(prev?.cropRect) !== JSON.stringify(next.cropRect)) parts.push("Crop frame");
  if (prev?.aspect !== next.aspect) parts.push(`Crop shape ${next.aspect === "original" ? "Original" : next.aspect}`);
  if ((prev?.masks?.length || 0) !== next.masks.length)
    parts.push(next.masks.length > (prev?.masks?.length || 0) ? "Mask added" : "Mask removed");
  else if (JSON.stringify(prev?.masks) !== JSON.stringify(next.masks)) parts.push("Mask adjusted");
  if ((prev?.heals?.length || 0) !== next.heals.length) parts.push("Healing spot");
  if ((prev?.redeye?.length || 0) !== next.redeye.length) parts.push("Red-eye spot");
  if (JSON.stringify(prev?.curves) !== JSON.stringify(next.curves)) parts.push("Curve");
  for (const zone of ["shadows", "midtones", "highlights"] as const)
    if (JSON.stringify(prev?.grading?.[zone]) !== JSON.stringify(next.grading?.[zone]))
      parts.push(`Grading ${zone}`);
  if (!parts.length) return "Edit";
  return parts.length > 2 ? `${parts[0]}, ${parts[1]} and ${parts.length - 2} more` : parts.join(", ");
};
/* Leaf paths that changed between two edit stacks (arrays count as one
   leaf). History grouping uses these: dragging one slider keeps updating
   its pending step, but touching a different slider commits the pending
   step first -- one slider change is always one history step. */
const changedPaths = (prev: any, next: any, base = ""): string[] => {
  if (JSON.stringify(prev) === JSON.stringify(next)) return [];
  const plain = (v: any) => v && typeof v === "object" && !Array.isArray(v);
  if (!plain(prev) || !plain(next)) return [base];
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  return [...keys].flatMap((k) => changedPaths(prev[k], next[k], base ? `${base}.${k}` : k));
};
/* A change that only returns values to their defaults is a Reset, and is
   named as one ("Reset all edits", "Reset Light and color", ...). */
const resetStepLabel = (prev: any, next: any): string | null => {
  const dflt: any = defaultEdits();
  if (JSON.stringify(next) === JSON.stringify(dflt)) return "Reset all edits";
  const paths = changedPaths(prev, next);
  if (!paths.length) return null;
  const at = (o: any, path: string) => path.split(".").reduce((v, k) => v?.[k], o);
  if (!paths.every((path) => JSON.stringify(at(next, path)) === JSON.stringify(at(dflt, path))))
    return null;
  const section: Record<string, string> = { basic: "Light and color", curves: "Curve",
    grading: "Color grading", detail: "Detail", lens: "Lens", transform: "Geometry",
    effects: "Effects", calibration: "Calibration", masks: "Masking", heals: "Healing",
    redeye: "Red-eye", cropRect: "Crop", aspect: "Crop", zoom: "Crop", enhance: "Enhance" };
  const tops = [...new Set(paths.map((path) => path.split(".")[0]))];
  return tops.length === 1 && section[tops[0]] ? `Reset ${section[tops[0]]}` : "Reset";
};
/* Explicit name for the next recorded step (preset, snapshot, sync...). */
let nextHistoryLabel: string | null = null;
const isRaw = isRawFilename;
const px = (p: Photo): any => p as any; // defensive access to newer fields
const keywordsOf = (p: Photo): string[] => Array.isArray(px(p).keywords) ? px(p).keywords : [];
const LABELS = [["red", "#C0392B"], ["yellow", "#D4AC0D"], ["green", "#229954"], ["blue", "#2471A3"], ["purple", "#7D3C98"]] as const;
const labelOf = (p: Photo): string => (px(p).colorLabel as string) || "";
const cameraOf = (p: Photo): string => { const e = px(p).exif || {};
  return String(e.camera || [e.make, e.model].filter(Boolean).join(" ").replace(/^(\S+) \1\b/, "$1") || ""); };
const lensOf = (p: Photo): string => { const e = px(p).exif || {}; return String(e.lensModel || e.lens || ""); };
const takenOf = (p: Photo): number => { const e = px(p).exif || {};
  const raw = e.dateTimeOriginal || e.dateTime || e.takenAt;
  const t = typeof raw === "number" ? raw : raw ? Date.parse(String(raw).replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3")) : NaN;
  return Number.isFinite(t) && t > 0 ? t : p.createdAt; };
const monthOf = (p: Photo): string => { const d = new Date(takenOf(p));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
const stackOf = (p: Photo): string => (px(p).stackId as string) || "";
const facesOf = (p: Photo): any[] => Array.isArray(px(p).faceTags) ? px(p).faceTags : Array.isArray(px(p).faces) ? px(p).faces : [];
const gpsOf = (p: Photo): { lat: number; lon: number } | null => {
  /* An explicit gps:null means "removed" -- never fall back to the EXIF
     copy, or Remove GPS would silently keep showing the location.
     Blank strings are missing data, not 0,0 in the Gulf of Guinea. */
  if ("gps" in px(p) && px(p).gps === null) return null;
  const g = px(p).gps;
  const rawLat = g?.lat ?? px(p).exif?.gpsLat;
  const rawLon = g?.lng ?? g?.lon ?? px(p).exif?.gpsLng;
  const blank = (v: any) => v === undefined || v === null
    || (typeof v === "string" && v.trim() === "") || typeof v === "boolean";
  if (blank(rawLat) || blank(rawLon)) return null;
  const lat = Number(rawLat), lon = Number(rawLon);
  return Number.isFinite(lat) && Number.isFinite(lon)
    && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
};
const downloadBlob = (blob: Blob, name: string): boolean => {
  try {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return true;
  } catch { return false; }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* lib/audit.ts is optional / may land concurrently: load it dynamically and
   use whatever helpers it exports, with local fallbacks otherwise. */
let auditCache: any = undefined;
async function audit(): Promise<any> {
  if (auditCache !== undefined) return auditCache;
  try { auditCache = await import("@/lib/audit" as any); }
  catch { auditCache = null; }
  return auditCache;
}
async function auditCall(names: string[], ...args: any[]): Promise<any> {
  const mod = await audit(); if (!mod) return undefined;
  for (const n of names) {
    const fn = mod[n] || mod.default?.[n];
    if (typeof fn === "function") { try { return await fn(...args); } catch { return undefined; } }
  }
  return undefined;
}

/* ---------------- on-device storage (IndexedDB) ---------------- */
let idbPromise: Promise<IDBDatabase> | null = null;
function idb(): Promise<IDBDatabase> {
  if (!idbPromise) {
    idbPromise = new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open("sabrina-lightroom", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onblocked = () => rej(new Error("IndexedDB blocked by another tab."));
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => { db.close(); idbPromise = null; };
        db.onclose = () => { idbPromise = null; };
        res(db);
      };
      r.onerror = () => { idbPromise = null; rej(r.error); };
    }).catch((e) => { idbPromise = null; throw e; });
  }
  return idbPromise as Promise<IDBDatabase>;
}
async function idbDelete(key: string): Promise<void> {
  try {
    const db = await idb();
    await new Promise<void>((res) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").delete(key);
      tx.oncomplete = () => res(); tx.onerror = () => res(); tx.onabort = () => res();
    });
  } catch { /* best effort */ }
}
/* On-device library is keyed per account so two accounts on the same
   browser never see each other's photos. The legacy session keeps the
   original "library" key. */
const idbKeyFor = (user: { id: string; legacy?: boolean } | null) =>
  !user || user.legacy ? "library" : `library:${user.id}`;
async function idbGet(key = "library"): Promise<Library | null> {
  try {
    const db = await idb();
    return await new Promise((res) => {
      const q = db.transaction("kv").objectStore("kv").get(key);
      q.onsuccess = () => res((q.result as Library) || null); q.onerror = () => res(null);
    });
  } catch { return null; }
}
async function idbPut(lib: Library, key = "library"): Promise<boolean> {
  try {
    const db = await idb();
    return await new Promise((res) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(lib, key);
      tx.oncomplete = () => res(true);
      tx.onerror = () => res(false);
      tx.onabort = () => res(false);
    });
  } catch { return false; }
}
/* Local-save metadata: when the on-device copy was written, which server
 * version it was based on, and whether it holds edits the cloud has not
 * confirmed yet. This is what makes "saved on this device" honest and
 * lets a reload recover unsynced edits instead of forking silently. */
type LocalMeta = { savedAt: number; baseVersion: number | null; dirty: boolean };
async function idbGetMeta(key: string): Promise<LocalMeta | null> {
  try {
    const db = await idb();
    return await new Promise((res) => {
      const q = db.transaction("kv").objectStore("kv").get(`${key}:meta`);
      q.onsuccess = () => res((q.result as LocalMeta) || null);
      q.onerror = () => res(null);
    });
  } catch { return null; }
}
async function idbPutMeta(key: string, meta: LocalMeta): Promise<boolean> {
  try {
    const db = await idb();
    return await new Promise((res) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(meta, `${key}:meta`);
      tx.oncomplete = () => res(true);
      tx.onerror = () => res(false);
      tx.onabort = () => res(false);
    });
  } catch { return false; }
}

/* Working-copy upload preparation. The server route caps near 4.4 MB:
 * files under it upload untouched (original bytes, original size).
 * Larger files re-encode at ORIGINAL dimensions first (quality steps),
 * and only downscale when that still does not fit — and then the
 * caller is told, so the downscale is never silent. The retained
 * original (client-direct upload) is the real fix for big files. */
async function shrinkForUpload(file: File):
    Promise<{ file: File; downscaled: boolean; reencoded: boolean }> {
  if (file.size <= 4_350_000 || isRaw(file.name))
    return { file, downscaled: false, reencoded: false };
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    // Transparency must survive: alpha images re-encode as PNG, never
    // JPEG-on-black. JPEG-bound opaque images flatten on white.
    const probe = document.createElement("canvas");
    probe.width = Math.min(128, img.naturalWidth); probe.height = Math.min(128, img.naturalHeight);
    const pctx = probe.getContext("2d", { willReadFrequently: true })!;
    pctx.drawImage(img, 0, 0, probe.width, probe.height);
    const pxData = pctx.getImageData(0, 0, probe.width, probe.height).data;
    let hasAlpha = false;
    for (let i = 3; i < pxData.length; i += 4) if (pxData[i] < 250) { hasAlpha = true; break; }
    const mime = hasAlpha ? "image/png" : "image/jpeg";
    const encode = async (scale: number, quality: number) => {
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = c.getContext("2d")!;
      if (!hasAlpha) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); }
      ctx.drawImage(img, 0, 0, c.width, c.height);
      return new Promise<Blob | null>((res) => c.toBlob(res, mime, quality));
    };
    const name = file.name.replace(/\.\w+$/, "") + (hasAlpha ? ".png" : ".jpg");
    for (const quality of [0.92, 0.85, 0.78]) {
      const blob = await encode(1, quality);
      if (blob && blob.size <= 4_350_000)
        return { file: new File([blob], name, { type: mime }),
          downscaled: false, reencoded: true };
    }
    for (const longEdge of [4000, 3000, 2400]) {
      const scale = Math.min(1, longEdge / Math.max(img.naturalWidth, img.naturalHeight));
      if (scale >= 1) continue;
      const blob = await encode(scale, 0.88);
      if (blob && blob.size <= 4_350_000)
        return { file: new File([blob], name, { type: mime }),
          downscaled: true, reencoded: true };
    }
    const blob = await encode(0.5, 0.85);
    if (blob) return { file: new File([blob], name, { type: mime }),
      downscaled: true, reencoded: true };
    return { file, downscaled: false, reencoded: false };
  } finally { URL.revokeObjectURL(url); }
}
function samplePhoto(name: string, stops: string[], sort: number): Photo {
  const c = document.createElement("canvas"); c.width = 1200; c.height = 900;
  const x = c.getContext("2d")!;
  const g = x.createLinearGradient(0, 0, 1200, 900);
  stops.forEach((s, i) => g.addColorStop(i / (stops.length - 1), s));
  x.fillStyle = g; x.fillRect(0, 0, 1200, 900);
  x.fillStyle = "rgba(255,253,248,.85)"; x.beginPath(); x.arc(880, 240, 110, 0, 7); x.fill();
  x.fillStyle = "rgba(43,38,32,.28)";
  x.beginPath(); x.moveTo(0, 900); x.lineTo(420, 480); x.lineTo(760, 900); x.closePath(); x.fill();
  x.fillStyle = "rgba(43,38,32,.45)";
  x.beginPath(); x.moveTo(430, 900); x.lineTo(860, 540); x.lineTo(1200, 900); x.closePath(); x.fill();
  return {
    id: uid(), name, caption: "", src: c.toDataURL("image/jpeg", 0.9), rating: 0, flag: "none",
    edits: defaultEdits(), memberships: [], sort, createdAt: Date.now(), sample: true,
  };
}
/* Placeholder frame for a RAW file whose embedded preview we could not read. */
function rawPlaceholder(name: string): string {
  const c = document.createElement("canvas"); c.width = 1200; c.height = 900;
  const x = c.getContext("2d")!;
  x.fillStyle = "#333"; x.fillRect(0, 0, 1200, 900);
  x.strokeStyle = "#D9A05B"; x.lineWidth = 6; x.strokeRect(60, 60, 1080, 780);
  x.fillStyle = "#F1E8D8"; x.textAlign = "center";
  x.font = "600 54px Georgia, serif"; x.fillText("RAW", 600, 400);
  x.font = "30px sans-serif"; x.fillStyle = "#A99F8D";
  x.fillText(name.slice(0, 42), 600, 470);
  x.font = "24px sans-serif";
  x.fillText("No preview", 600, 530);
  x.fillText("Export a JPEG from your camera app to edit it here.", 600, 570);
  return c.toDataURL("image/jpeg", 0.9);
}

/* -------- minimal JPEG EXIF reader (fallback when lib/audit is absent) -------- */
async function readExif(file: File): Promise<any> {
  const viaAudit = await auditCall(["readExif", "parseExif", "extractExif", "getExif"], file);
  if (viaAudit && typeof viaAudit === "object") return viaAudit;
  try {
    const buf = new Uint8Array(await file.slice(0, 262144).arrayBuffer());
    if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    let off = 2;
    while (off + 4 < buf.length) {
      if (buf[off] !== 0xff) break;
      const marker = buf[off + 1], size = (buf[off + 2] << 8) | buf[off + 3];
      if (marker === 0xe1 && buf[off + 4] === 0x45 && buf[off + 5] === 0x78) { // "Ex"
        return parseTiff(buf.subarray(off + 10, off + 2 + size));
      }
      off += 2 + size;
    }
  } catch { /* not a JPEG or no EXIF */ }
  return null;
}
function parseTiff(t: Uint8Array): any {
  const le = t[0] === 0x49;
  const u16 = (o: number) => le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1];
  const u32 = (o: number) => le
    ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16) | (t[o + 3] << 24)) >>> 0
    : ((t[o] << 24) | (t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]) >>> 0;
  const typeSize: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  const readVal = (type: number, count: number, valOff: number): any => {
    const bytes = typeSize[type] * count;
    const o = bytes <= 4 ? valOff : u32(valOff);
    if (type === 2) return new TextDecoder().decode(t.subarray(o, o + count)).replace(/\0+$/, "").trim();
    const nums: number[] = [];
    for (let i = 0; i < count; i++) {
      if (type === 3) nums.push(u16(o + i * 2));
      else if (type === 4 || type === 9) nums.push(u32(o + i * 4));
      else if (type === 5 || type === 10) { const d = u32(o + i * 8 + 4); nums.push(d ? u32(o + i * 8) / d : 0); }
      else nums.push(t[o + i]);
    }
    return count === 1 ? nums[0] : nums;
  };
  const readIfd = (o: number): Record<number, any> => {
    const out: Record<number, any> = {};
    if (o <= 0 || o + 2 > t.length) return out;
    const n = u16(o);
    for (let i = 0; i < n; i++) {
      const e = o + 2 + i * 12; if (e + 12 > t.length) break;
      try { out[u16(e)] = readVal(u16(e + 2), u32(e + 4), e + 8); } catch { /* skip tag */ }
    }
    return out;
  };
  const ifd0 = readIfd(u32(4));
  const exif = ifd0[0x8769] ? readIfd(ifd0[0x8769]) : {};
  const gpsIfd = ifd0[0x8825] ? readIfd(ifd0[0x8825]) : {};
  const dms = (v: any) => Array.isArray(v) && v.length >= 3 ? v[0] + v[1] / 60 + v[2] / 3600 : null;
  let gps = null;
  const lat = dms(gpsIfd[2]), lon = dms(gpsIfd[4]);
  if (lat !== null && lon !== null) gps = {
    lat: gpsIfd[1] === "S" ? -lat : lat, lon: gpsIfd[3] === "W" ? -lon : lon,
  };
  const out: any = {
    make: ifd0[0x010f] || undefined, model: ifd0[0x0110] || undefined,
    dateTime: exif[0x9003] || ifd0[0x0132] || undefined,
    iso: exif[0x8827] || undefined,
    fNumber: exif[0x829d] ? Math.round(exif[0x829d] * 10) / 10 : undefined,
    exposureTime: exif[0x829a] || undefined,
    focalLength: exif[0x920a] ? Math.round(exif[0x920a]) : undefined,
    lens: exif[0xa434] || undefined, gps,
  };
  return Object.values(out).some((v) => v !== undefined && v !== null) ? out : null;
}

/* -------- tiny PDF writer (JPEG pages) for Book / Print export -------- */
type PdfItem = { dataUrl: string; x: number; y: number; w: number; h: number; caption?: string };
const pdfCaptionEscape = (text: string) => [...text.slice(0, 90)].map((ch) => {
  const code = ch.codePointAt(0) || 63;
  if (ch === "\\" || ch === "(" || ch === ")") return `\\${ch}`;
  if (code >= 0x20 && code <= 0x7e) return ch;
  if (code >= 0xa0 && code <= 0xff) return `\\${code.toString(8).padStart(3, "0")}`;
  return "?";
}).join("");
async function buildPdf(pages: { w: number; h: number; items: PdfItem[] }[]): Promise<Blob> {
  if (!pages.length || pages.every((pg) => !pg.items.length))
    throw new Error("Add at least one photo to build a PDF.");
  if (pages.length > 500) throw new Error("Too many pages for one PDF (max 500). Split the book.");
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = []; let length = 0;
  const push = (b: Uint8Array | string) => { const u = typeof b === "string" ? enc.encode(b) : b; chunks.push(u); length += u.length; };
  const offsets: number[] = [];
  const objects: (string | Uint8Array)[][] = []; // per object: parts
  const addObj = (parts: (string | Uint8Array)[]) => { objects.push(parts); return objects.length; };
  const catalogId = 1, pagesId = 2;
  objects.push([], []); // placeholders
  const pageIds: number[] = [];
  const imageByDataUrl = new Map<string, number>();
  let pdfBytes = 0;
  for (const page of pages) {
    const xrefs: string[] = []; let content = "";
    for (const item of page.items) {
      if (!item.dataUrl.startsWith("data:image/jpeg;base64,"))
        throw new Error("PDF export needs JPEG renders.");
      const img = await loadImage(item.dataUrl);
      if (!img.naturalWidth || !img.naturalHeight)
        throw new Error("One PDF photo has no readable dimensions.");
      let imgId = imageByDataUrl.get(item.dataUrl);
      if (imgId === undefined) {
        const b64 = item.dataUrl.split(",")[1] || "";
        const bin = atob(b64); const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8)
          throw new Error("PDF export needs JPEG renders.");
        pdfBytes += bytes.length;
        if (pdfBytes > 200_000_000)
          throw new Error("That PDF would be too large. Use fewer or smaller photos.");
        imgId = addObj([
          `<< /Type /XObject /Subtype /Image /Width ${img.naturalWidth} /Height ${img.naturalHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`,
          bytes, "\nendstream",
        ]);
        imageByDataUrl.set(item.dataUrl, imgId);
      }
      const name = `Im${imgId}`;
      xrefs.push(`/${name} ${imgId} 0 R`);
      const y = page.h - item.y - item.h;
      content += `q ${item.w.toFixed(1)} 0 0 ${item.h.toFixed(1)} ${item.x.toFixed(1)} ${y.toFixed(1)} cm /${name} Do Q\n`;
      if (item.caption) {
        const safe = pdfCaptionEscape(item.caption);
        content += `BT /F1 10 Tf 0.25 0.22 0.19 rg ${item.x.toFixed(1)} ${(y - 14).toFixed(1)} Td (${safe}) Tj ET\n`;
      }
    }
    const contentId = addObj([`<< /Length ${enc.encode(content).length} >>\nstream\n${content}endstream`]);
    const pageId = addObj([`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${page.w} ${page.h}] /Contents ${contentId} 0 R /Resources << /XObject << ${xrefs.join(" ")} >> /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`]);
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = [`<< /Type /Catalog /Pages ${pagesId} 0 R >>`];
  objects[pagesId - 1] = [`<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`];
  push("%PDF-1.4\n");
  objects.forEach((parts, i) => {
    offsets[i] = length;
    push(`${i + 1} 0 obj\n`); parts.forEach(push); push("\nendobj\n");
  });
  const xrefAt = length;
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  offsets.forEach((o) => push(`${String(o).padStart(10, "0")} 00000 n \n`));
  push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF`);
  return new Blob(chunks as BlobPart[], { type: "application/pdf" });
}

const PAPER: Record<string, { w: number; h: number; label: string }> = {
  letter: { w: 612, h: 792, label: "US Letter (8.5×11 in)" },
  a4: { w: 595, h: 842, label: "A4 (210×297 mm)" },
  "4x6": { w: 288, h: 432, label: "4×6 in" },
  "5x7": { w: 360, h: 504, label: "5×7 in" },
  "8x10": { w: 576, h: 720, label: "8×10 in" },
  square: { w: 612, h: 612, label: "Square book (8.5×8.5 in)" },
};

type ExportFormat = "jpeg" | "png" | "webp";
type ExportSettings = {
  template: string; watermark: string; color: string; upscale: number;
  format: ExportFormat; quality: number; longEdge: number;
  sharpenTarget: OutputSharpenTarget; sharpenAmount: number;
};
type ExportPreset = { id: string; name: string; settings: ExportSettings };
type ExportQueueItem = {
  id: string; photoId: string; name: string;
  status: "queued" | "working" | "done" | "failed" | "cancelled";
};
const EXPORT_PRESETS_KEY = "lr-export-presets-v1";

type View = "all" | "pool" | "picks" | "rejects" | string;

export default function Page() {
  const [guestDemo, setGuestDemo] = useState(false);
  const [phase, setPhase] = useState<"loading" | "locked" | "setup" | "open" | "load-error">("loading");
  const [loadError, setLoadError] = useState("");
  const [localPreview, setLocalPreview] = useState(false);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  type AccountUser = { id: string; email: string; isOwner: boolean; legacy: boolean };
  const [user, setUser] = useState<AccountUser | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "signup" | "claim" | "legacy" | "forgot" | "reset">("login");
  const [email, setEmail] = useState("");
  const [legacyPw, setLegacyPw] = useState("");
  const [claimAvailable, setClaimAvailable] = useState(false);
  const [signupMode, setSignupMode] = useState<"open" | "allowlist" | "closed">("closed");
  const [passwordResetAvailable, setPasswordResetAvailable] = useState(false);
  const [authNotice, setAuthNotice] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountMsg, setAccountMsg] = useState("");
  const [accountBusy, setAccountBusy] = useState(false);
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [sessions, setSessions] = useState<{ id: string; createdAt: number; lastSeenAt: number; userAgent: string; current: boolean }[] | null>(null);
  const accountRef = useRef<HTMLDivElement>(null);
  const [lib, setLib] = useState<Library>(emptyLibrary());
  const [mode, setMode] = useState<"device" | "cloud">("device");
  const [saveState, setSaveState] = useState("");
  const [module, setModule] = useState<Module>("library");
  const [view, setView] = useState<View>("pool");
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [flagFilter, setFlagFilter] = useState<"all" | Flag>("all");
  const [minRating, setMinRating] = useState(0);
  const [sortMode, setSortMode] = useState<"manual" | "newest" | "name" | "rating">("manual");
  const [cullView, setCullView] = useState<"grid" | "single" | "compare" | "survey">("grid");
  const [labelFilter, setLabelFilter] = useState("");
  const [cameraFilter, setCameraFilter] = useState("");
  const [lensFilter, setLensFilter] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [keywordFilter, setKeywordFilter] = useState("");
  const [autoAdvance, setAutoAdvance] = useState(false);
  useEffect(() => { try { setAutoAdvance(localStorage.getItem("lr-auto-advance") === "1"); } catch {} }, []);
  const [expandedStacks, setExpandedStacks] = useState<Set<string>>(new Set());
  const [surveyHidden, setSurveyHidden] = useState<Set<string>>(new Set());
  const [gridScroll, setGridScroll] = useState({ top: 0, height: 900, width: 1200, offset: 0 });
  const gridScrollRaf = useRef(0);
  const [gridZoom, setGridZoom] = useState(210);
  const [cullOriginal, setCullOriginal] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<string[]>([]);
  const [toast, setToast] = useState<{ msg: string; id: number }>({ msg: "", id: 0 });
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const closeTour = useCallback(() => {
    setTourOpen(false);
    try { localStorage.setItem("lr-tour-v1", "done"); } catch {}
  }, []);
  useEffect(() => {
    if (phase !== "open" || guestDemo) return;
    try { if (localStorage.getItem("lr-tour-v1") !== "done") setTourOpen(true); } catch {}
  }, [phase, guestDemo]);
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [fileOver, setFileOver] = useState(false);
  /* A delete confirmation is bound to the exact photo/collection ids it
     was armed for and expires: changing the selection, or waiting,
     disarms it instead of deleting whatever is selected later. */
  const [confirmDelete, setConfirmDelete] =
    useState<{ key: string; ids: string[]; expires: number } | null>(null);
  const [busy, setBusy] = useState("");
  const [importPreview, setImportPreview] = useState<{ file: File; url: string; checked: boolean; dup: boolean }[] | null>(null);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null);
  const importCancel = useRef(false);
  const importGenRef = useRef(0);
  const importChainRef = useRef<Promise<void>>(Promise.resolve());
  const importQueuedRef = useRef(0);
  const importPreviewRef = useRef<typeof importPreview>(null);
  importPreviewRef.current = importPreview;
  const [importScroll, setImportScroll] = useState(0);
  const [settingsClipboard, setSettingsClipboard] = useState<Edits | null>(null);
  const [publishInfo, setPublishInfo] = useState<{ configured: boolean; sections: PortfolioSection[]; reason?: string; portfolio?: { total: number; pool: number; hidden: number } } | null>(null);
  const [isMobile, setIsMobile] = useState(false);
  const [winW, setWinW] = useState(1440);
  /* Until the first real measurement lands we show the loading card,
     never a desktop layout that then jumps to the phone layout. */
  const [viewportReady, setViewportReady] = useState(false);
  const [filmStart, setFilmStart] = useState(0);
  const filmRef = useRef<HTMLDivElement>(null);
  const gridMainRef = useRef<HTMLElement>(null);
  const [previewLimit, setPreviewLimit] = useState(12);
  const [mapLimit, setMapLimit] = useState(50);
  const [mapCursor, setMapCursor] = useState<{ lat: number; lon: number } | null>(null);
  const leftSheetRef = useRef<HTMLElement>(null);
  const rightSheetRef = useRef<HTMLElement>(null);
  const shortcutsRef = useRef<HTMLDivElement>(null);
  const importRef2 = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const filterBtnRef = useRef<HTMLButtonElement>(null);
  const filterWrapRef = useRef<HTMLSpanElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const [deliverTab, setDeliverTab] = useState<"export" | "print" | "book" | "slideshow">("export");
  const [pageFit, setPageFit] = useState<"fit" | "fill">("fit");
  const [leftOpen, setLeftOpen] = useState(false);
  const [layout, setLayout] = useState({ leftW: 240, rightW: 320, filmH: 48, leftHide: false, rightHide: false, barsHide: false, filmHide: false });
  const layoutReady = useRef(false);
  useEffect(() => {
    /* Saved layout is untrusted input: keep only known keys, clamp
       sizes to the ranges the resize handles allow, booleans only. */
    try {
      const raw = localStorage.getItem("lr-layout-v1");
      if (raw) {
        const s = JSON.parse(raw);
        const num = (v: any, lo: number, hi: number, dflt: number) =>
          Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : dflt;
        let filmH = num(s?.filmH, 28, 72, 48);
        if (filmH > 64) filmH = Math.max(28, Math.round(filmH / 2));
        setLayout({
          leftW: num(s?.leftW, 180, 400, 240), rightW: num(s?.rightW, 260, 480, 320),
          filmH, leftHide: s?.leftHide === true, rightHide: s?.rightHide === true,
          barsHide: s?.barsHide === true, filmHide: s?.filmHide === true,
        });
      }
    } catch { /* corrupted storage keeps defaults */ }
    layoutReady.current = true;
  }, []);
  useEffect(() => {
    if (!layoutReady.current) return; // never overwrite the saved layout with defaults
    try { localStorage.setItem("lr-layout-v1", JSON.stringify(layout)); } catch {}
  }, [layout]);
  const [themePref, setThemePref] = useState<ThemePref>("dark");
  const [themeReady, setThemeReady] = useState(false);
  useEffect(() => {
    try { const t = localStorage.getItem("lr-theme"); if (t === "dark" || t === "light" || t === "system") setThemePref(t); } catch {}
    setThemeReady(true);
  }, []);
  useEffect(() => {
    // Wait for the saved choice to load: applying the default first would
    // flash dark over a saved light theme and briefly overwrite storage.
    if (!themeReady) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = themePref === "dark" || (themePref === "system" && mq.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      document.documentElement.style.colorScheme = dark ? "dark" : "light";
      // Browser chrome follows the chosen app theme, not just the OS setting.
      document.querySelectorAll('meta[name="theme-color"]').forEach((m) =>
        m.setAttribute("content", dark ? "#181818" : "#FAF6EF"));
    };
    apply();
    try { localStorage.setItem("lr-theme", themePref); } catch {}
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [themePref, themeReady]);
  const themeToggle = (
    <div className="theme-toggle" role="group" aria-label="Theme" onKeyDown={groupKeys}>
      {([["light", icon.sun, "Light"], ["dark", icon.moon, "Dark"], ["system", icon.auto, "Auto"]] as const).map(([v, d, label]) => (
        <button type="button" key={v} className={themePref === v ? "on" : ""} aria-pressed={themePref === v}
          aria-label={`${label} theme`} title={`${label} theme`} onClick={() => setThemePref(v)}>
          <I d={d} size={15} /></button>
      ))}
    </div>
  );
  const dragLayout = (key: "leftW" | "rightW" | "filmH", min: number, max: number, invert = false) =>
    (ev: React.PointerEvent) => {
      ev.preventDefault(); const start = key === "filmH" ? ev.clientY : ev.clientX; const orig = layout[key];
      const move = (e: PointerEvent) => { const d = (key === "filmH" ? e.clientY : e.clientX) - start;
        setLayout((l) => ({ ...l, [key]: Math.round(Math.min(max, Math.max(min, orig + (invert ? -d : d)))) })); };
      const up = () => { window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up); };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    };
  /* Keyboard twin of the drag handles: arrows resize, Home/End jump. */
  const resizeKeys = (key: "leftW" | "rightW" | "filmH", min: number, max: number, invert = false) =>
    (ev: React.KeyboardEvent) => {
      const horiz = key !== "filmH";
      const dir = ev.key === (horiz ? "ArrowRight" : "ArrowDown") ? 1
        : ev.key === (horiz ? "ArrowLeft" : "ArrowUp") ? -1 : 0;
      if (!dir && ev.key !== "Home" && ev.key !== "End") return;
      ev.preventDefault(); ev.stopPropagation();
      setLayout((l) => ({ ...l, [key]: ev.key === "Home" ? min : ev.key === "End" ? max
        : Math.min(max, Math.max(min, l[key] + dir * (invert ? -1 : 1) * (ev.shiftKey ? 24 : 8))) }));
    };
  useEffect(() => {
    /* Tab is never hijacked: it always moves focus. F6 hides/shows the
       side panels (the old Tab behaviour); T toggles the bars. Neither
       fires while typing, in a dialog, or with a modifier held. */
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target) || modalOpen() || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "F6") {
        e.preventDefault();
        setLayout((l) => { const hide = !(l.leftHide && l.rightHide);
          return { ...l, leftHide: hide, rightHide: hide }; });
      } else if (e.key.toLowerCase() === "t" && !e.repeat) {
        setLayout((l) => ({ ...l, barsHide: !l.barsHide }));
      }
    };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [rightOpen, setRightOpen] = useState(false);
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: PointerEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setMoreOpen(false); moreBtnRef.current?.focus(); }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey); };
  }, [moreOpen]);
  const [online, setOnline] = useState(true);
  const [watchName, setWatchName] = useState("");
  const [keywordText, setKeywordText] = useState("");
  const [faceText, setFaceText] = useState("");
  const [commentText, setCommentText] = useState("");
  const [albumCommentText, setAlbumCommentText] = useState("");
  const [snapshotName, setSnapshotName] = useState("");
  const [gpsLat, setGpsLat] = useState(""); const [gpsLon, setGpsLon] = useState("");
  const [expWatermark, setExpWatermark] = useState("");
  const [expTemplate, setExpTemplate] = useState("{name}-{seq}");
  const [expColor, setExpColor] = useState("sRGB");
  const [expUpscale, setExpUpscale] = useState(1);
  const [expFormat, setExpFormat] = useState<ExportFormat>("jpeg");
  const [expQuality, setExpQuality] = useState(92);
  const [expLongEdge, setExpLongEdge] = useState(0); // 0 = original size
  const [expSharpen, setExpSharpen] = useState<OutputSharpenTarget>("none");
  const [expSharpenAmount, setExpSharpenAmount] = useState(50);
  const [webpOk, setWebpOk] = useState(false);
  useEffect(() => {
    try {
      const c = document.createElement("canvas"); c.width = 2; c.height = 2;
      setWebpOk(c.toDataURL("image/webp").startsWith("data:image/webp"));
    } catch { setWebpOk(false); }
  }, []);
  const [exportPresets, setExportPresets] = useState<ExportPreset[]>([]);
  const [exportPresetName, setExportPresetName] = useState("");
  const exportPresetsKey = () =>
    `${EXPORT_PRESETS_KEY}:${user ? user.id : "guest"}`;
  useEffect(() => {
    try {
      /* Presets are scoped per account, always. The old unscoped key is
       * migrated once for the owner (it was theirs pre-accounts) and
       * deleted, so it can never leak into another account. */
      let stored = localStorage.getItem(exportPresetsKey());
      if (!stored && user?.isOwner) {
        stored = localStorage.getItem(EXPORT_PRESETS_KEY);
        if (stored) {
          localStorage.setItem(exportPresetsKey(), stored);
          localStorage.removeItem(EXPORT_PRESETS_KEY);
        }
      }
      const raw = JSON.parse(stored || "[]");
      if (Array.isArray(raw)) setExportPresets(raw.filter((x: any) => x && x.settings)
        .map((x: any) => ({ id: String(x.id || uid()), name: String(x.name || "Preset").slice(0, 60),
          settings: { template: "{name}-{seq}", watermark: "", color: "sRGB", upscale: 1,
            format: "jpeg" as ExportFormat, quality: 92, longEdge: 0,
            sharpenTarget: "none" as OutputSharpenTarget, sharpenAmount: 50, ...x.settings } })));
    } catch { /* private mode */ }
  }, [user]);
  const persistExportPresets = (list: ExportPreset[]) => {
    setExportPresets(list);
    try { localStorage.setItem(exportPresetsKey(),
      JSON.stringify(list)); } catch { /* private mode */ }
  };
  const currentExportSettings = (): ExportSettings => ({
    template: expTemplate, watermark: expWatermark, color: expColor, upscale: expUpscale,
    format: expFormat, quality: expQuality, longEdge: expLongEdge,
    sharpenTarget: expSharpen, sharpenAmount: expSharpenAmount,
  });
  const applyExportSettings = (st: ExportSettings) => {
    setExpTemplate(st.template); setExpWatermark(st.watermark);
    setExpColor("sRGB"); // only honest output space; old presets coerce
    setExpUpscale(st.upscale); setExpFormat(st.format); setExpQuality(st.quality);
    setExpLongEdge(st.longEdge); setExpSharpen(st.sharpenTarget);
    setExpSharpenAmount(st.sharpenAmount);
  };
  /* Background export queue: runs without blocking navigation. */
  const [exportQueue, setExportQueue] = useState<ExportQueueItem[] | null>(null);
  const exportCancelRef = useRef(false);
  const exportAbortRef = useRef<AbortController | null>(null);
  const exportRunningRef = useRef(false);
  const [bookPerPage, setBookPerPage] = useState(2);
  const [bookPaper, setBookPaper] = useState("square");
  const [bookCaptions, setBookCaptions] = useState(true);
  const [bookTitle, setBookTitle] = useState("Sabrina — Photo Book");
  const [printPaper, setPrintPaper] = useState("letter");
  const [printTemplate, setPrintTemplate] = useState<"single" | "contact" | "two">("contact");
  const [printMargin, setPrintMargin] = useState(36);
  const [printCaptions, setPrintCaptions] = useState(false);
  const [showInterval, setShowInterval] = useState(4);
  const [showCaptions, setShowCaptions] = useState(true);
  const [showPlaying, setShowPlaying] = useState(false);
  const [showIndex, setShowIndex] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const catalogRef = useRef<HTMLInputElement>(null);
  const loadedRef = useRef(false);
  const toastTimer = useRef<any>(null);
  const watchHandle = useRef<any>(null);
  const watchSeen = useRef<Set<string>>(new Set());
  const stageRef = useRef<HTMLDivElement>(null);
  /* Exact edit-stack key to not record (the state undo/redo/history just
     restored). Keyed, not timed: a real edit a split second after an
     undo must still become its own step. */
  const historySuppress = useRef<{ id: string; key: string } | null>(null);
  const historySeen = useRef<Record<string, string>>({});
  /* The not-yet-committed history step for the active photo. It commits
     after a short pause, immediately when a different slider is touched,
     and before undo/redo -- so quick changes never merge into one step. */
  const pendingHistory = useRef<null | { id: string; prev: any; edits: any;
    paths: string[]; label: string | null; timer: any }>(null);

  const say = useCallback((msg: string) => {
    setToast((t) => ({ msg, id: t.id + 1 })); clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() =>
      setToast((t) => ({ msg: "", id: t.id })), 3800);
  }, []);

  /* ---------- library versioning + normalize warnings ---------- */
  const libRef = useRef<Library>(emptyLibrary());
  libRef.current = lib;
  const userRef = useRef<AccountUser | null>(null); userRef.current = user;
  const modeRef = useRef(mode); modeRef.current = mode;
  const phaseRef = useRef(phase); phaseRef.current = phase;
  const guestRef = useRef(guestDemo); guestRef.current = guestDemo;
  const pendingSaveRef = useRef(false);
  const serverVersionRef = useRef<number | null>(null);
  const serverBaseRef = useRef<Library | null>(null);
  const appliedLibRef = useRef<Library | null>(null);
  const saveLoopRef = useRef(false);
  const saveDirtyRef = useRef(false);
  const conflictStreakRef = useRef(0);
  /* Set by catalog restore: the next save must not delete originals the
   * restored catalog no longer references. */
  const preserveRemovedRef = useRef(false);
  const resetTokenRef = useRef("");
  /* Caps/clamps normalize* had to apply are never silent: toast them
     (and leave a status line) on load and catalog import. */
  const surfaceNormalizeWarnings = (warnings: string[] | undefined, context: string) => {
    const unique = [...new Set((warnings || []).filter(Boolean))];
    if (!unique.length) return;
    const shown = unique.slice(0, 3).join(" ");
    say(`${context}: ${shown}${unique.length > 3 ? ` (+${unique.length - 3} more adjustments)` : ""}`);
    setSaveState(`${context} with ${unique.length} adjustment${unique.length === 1 ? "" : "s"}`);
  };
  /* The server strips data-URL srcs/smart previews from stored rows;
     when applying a merged/reloaded library, keep this tab's local
     copies for photos the server row has no image for, instead of
     blanking them. */
  const preserveLocalMedia = (serverLib: Library, local?: Library | null): Library => {
    if (!local) return serverLib;
    const byId = new Map(local.photos.map((ph) => [ph.id, ph]));
    return { ...serverLib, photos: serverLib.photos.map((ph) => {
      const mine = byId.get(ph.id);
      if (!mine) return ph;
      return { ...ph,
        ...(!ph.src && mine.src ? { src: mine.src } : {}),
        ...(!(ph as any).smartPreview && (mine as any).smartPreview
          ? { smartPreview: (mine as any).smartPreview } : {}) };
    }) };
  };
  const applyServerLibrary = (raw: any, version: number,
      local?: Library | null, context = "Catalog loaded") => {
    const { library, warnings } = normalizeLibraryWithReport(raw);
    const preserved = preserveLocalMedia(library, local);
    appliedLibRef.current = preserved;
    serverBaseRef.current = preserved;
    serverVersionRef.current = Number.isFinite(version) ? version : null;
    setLib(preserved);
    surfaceNormalizeWarnings(warnings, context);
    return preserved;
  };
  const conflictSummary = (conflicts: string[]) => {
    const labels = [...new Set(conflicts.map((c) => c.split(":")[0]))];
    return `${conflicts.length} item${conflicts.length === 1 ? "" : "s"} (${labels.join(", ")}) changed in both places; the newest copy was kept.`;
  };
  /* Serialised cloud save with optimistic concurrency: every PUT sends
     baseVersion + the base library it was edited from, so a save from
     another tab merges per item instead of being overwritten. */
  const saveCloudLibrary = async (firstSnapshot?: Library) => {
    if (saveLoopRef.current) { saveDirtyRef.current = true; return; }
    saveLoopRef.current = true;
    try {
      let pending = firstSnapshot;
      do {
        saveDirtyRef.current = false;
        const snapshot = pending || libRef.current;
        pending = undefined;
        setSaveState("Saving to Darkroom\u2026 (saved on this device)");
        let r: Response, d: any;
        /* Per-item delta when we know the base version: a one-photo edit
         * sends one photo, not the whole catalog twice. A 409 (another
         * tab saved first) falls through to the full merge below. */
        const tryDelta = serverVersionRef.current !== null && serverBaseRef.current
          ? computeDelta(serverBaseRef.current, snapshot, serverVersionRef.current)
          : null;
        const useDelta = Boolean(tryDelta && !deltaIsEmpty(tryDelta)
          && deltaBytes(tryDelta) < 2_000_000);
        try {
          r = await fetch("/api/library", { method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(useDelta
              ? { delta: tryDelta, preserveRemovedBlobs: preserveRemovedRef.current }
              : serverVersionRef.current !== null
                ? { library: stripForWire(snapshot),
                    baseVersion: serverVersionRef.current,
                    base: stripForWire(serverBaseRef.current || snapshot),
                    preserveRemovedBlobs: preserveRemovedRef.current }
                : { library: stripForWire(snapshot),
                    preserveRemovedBlobs: preserveRemovedRef.current }) });
          d = await r.json().catch(() => ({}));
          if (useDelta && r.status === 409) {
            /* Version moved: full three-way merge PUT with the same
             * snapshot; the merge logic below handles its response. */
            r = await fetch("/api/library", { method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ library: stripForWire(snapshot),
                baseVersion: serverVersionRef.current,
                base: stripForWire(serverBaseRef.current || snapshot),
                preserveRemovedBlobs: preserveRemovedRef.current }) });
            d = await r.json().catch(() => ({}));
          }
        } catch {
          setSaveState("Saved on this device only \u2014 could not reach Darkroom");
          break;
        }
        const changedDuring = libRef.current !== snapshot;
        if (r.ok) {
          conflictStreakRef.current = 0;
          const conflicts: string[] = Array.isArray(d.conflicts) ? d.conflicts : [];
          if (d.merged && d.library && changedDuring) {
            /* Edits landed while saving: keep the old base/version so
               the next PUT three-way-merges them against the merged
               server copy instead of deleting the other tab's work. */
            saveDirtyRef.current = true;
            setSaveState("Merging changes from another tab\u2026");
          } else if (d.merged && d.library) {
            applyServerLibrary(d.library, Number(d.version) || 0, snapshot, "Merged catalog");
            setSaveState(conflicts.length
              ? "Saved to Darkroom \u2014 merged with conflicts" : "Saved to Darkroom (merged another tab)");
            say(conflicts.length
              ? `Merged changes from another tab. ${conflictSummary(conflicts)}`
              : "Merged changes from another tab into your catalog.");
          } else {
            if (Number.isFinite(Number(d.version))) serverVersionRef.current = Number(d.version);
            serverBaseRef.current = snapshot;
            preserveRemovedRef.current = false;
            void idbPutMeta(idbKeyFor(user),
              { savedAt: Date.now(), baseVersion: serverVersionRef.current, dirty: false });
            setSaveState(conflicts.length ? "Saved to Darkroom with conflicts" : "Saved to Darkroom");
            if (conflicts.length) say(conflictSummary(conflicts));
            if (changedDuring) saveDirtyRef.current = true;
          }
        } else if (r.status === 409) {
          conflictStreakRef.current += 1;
          let serverLib = d.library, version = d.version;
          if (!serverLib) {
            try {
              const g = await fetch("/api/library");
              const gd = await g.json().catch(() => ({}));
              if (g.ok && gd.library) { serverLib = gd.library; version = gd.version; }
            } catch { /* handled below */ }
          }
          if (serverLib && !changedDuring) {
            applyServerLibrary(serverLib, Number(version) || 0, snapshot, "Catalog reloaded");
            conflictStreakRef.current = 0;
            setSaveState("Reloaded newest catalog");
            say("Your catalog changed in another tab, so the newest copy was loaded here.");
          } else if (conflictStreakRef.current < 3) {
            saveDirtyRef.current = true;
            setSaveState("Catalog changed in another tab \u2014 merging\u2026");
          } else {
            setSaveState("Could not save \u2014 catalog changed in another tab");
            say(d.error || "Your catalog changed in another tab. Reload to get the newest copy.");
          }
        } else {
          setSaveState("Saved on this device only \u2014 Darkroom save failed");
          if (d.error) say(d.error);
          break;
        }
      } while (saveDirtyRef.current);
    } finally { saveLoopRef.current = false; }
  };
  /* Flush pending edits immediately (page hide, tab switch, logout):
   * write the on-device copy + dirty meta first, then a keepalive
   * delta PUT when it fits the browser keepalive budget (~64KB).
   * Anything larger is recovered from the dirty on-device copy on
   * next load instead of being lost with the debounce timer. */
  const flushPendingSave = async (keepalive: boolean) => {
    if (!loadedRef.current || phaseRef.current !== "open" || guestRef.current) return;
    const snapshot = libRef.current;
    const key = idbKeyFor(userRef.current);
    const ok = await idbPut(snapshot, key);
    if (modeRef.current === "cloud" && ok)
      await idbPutMeta(key, { savedAt: Date.now(),
        baseVersion: serverVersionRef.current, dirty: true });
    pendingSaveRef.current = false;
    if (modeRef.current !== "cloud") return;
    if (keepalive) {
      try {
        if (serverVersionRef.current !== null && serverBaseRef.current) {
          const delta = computeDelta(serverBaseRef.current, snapshot,
            serverVersionRef.current);
          if (!deltaIsEmpty(delta) && deltaBytes(delta) < 55_000) {
            await fetch("/api/library", { method: "PUT", keepalive: true,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ delta,
                preserveRemovedBlobs: preserveRemovedRef.current }) });
          }
        }
      } catch { /* dirty on-device copy recovers next load */ }
      return;
    }
    void saveCloudLibrary(snapshot);
    for (let i = 0; i < 100 && saveLoopRef.current; i++) await sleep(50);
  };
  useEffect(() => {
    const onHide = () => { if (pendingSaveRef.current) void flushPendingSave(true); };
    const onVis = () => {
      if (document.visibilityState === "hidden") onHide();
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVis);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const deleteArmed = (key: string, ids: string[]) =>
    Boolean(confirmDelete && confirmDelete.key === key
      && confirmDelete.expires > Date.now()
      && confirmDelete.ids.length === ids.length
      && confirmDelete.ids.every((id, i) => id === ids[i]));
  const armDelete = (key: string, ids: string[], msg: string) => {
    setConfirmDelete({ key, ids: [...ids], expires: Date.now() + 6000 });
    say(msg);
  };
  useEffect(() => {
    if (!confirmDelete) return;
    const t = setTimeout(() => setConfirmDelete(null),
      Math.max(0, confirmDelete.expires - Date.now()));
    return () => clearTimeout(t);
  }, [confirmDelete]);
  /* GPS fields belong to one photo: switching photos clears them so a
     previous photo's coordinates can never be saved onto the next. */
  useEffect(() => { setGpsLat(""); setGpsLon(""); setMapCursor(null); }, [activeId]);
  useEffect(() => { setPreviewLimit(12); }, [module, deliverTab, view]);
  useEffect(() => { setMapLimit(50); }, [view, module]);
  useFocusTrap(leftSheetRef, leftOpen && winW < 1200 && module !== "develop");
  useFocusTrap(rightSheetRef, rightOpen && winW < 1000 && module !== "develop");
  useFocusTrap(shortcutsRef, showShortcuts);
  useFocusTrap(accountRef, accountOpen);
  useFocusTrap(importRef2, Boolean(importPreview));
  useEffect(() => {
    const el = gridMainRef.current;
    if (!el) return;
    const grid = el.querySelector(".grid") as HTMLElement | null;
    setGridScroll((g) => ({ ...g, height: el.clientHeight, width: el.clientWidth,
      offset: grid ? grid.offsetTop : g.offset }));
  }, [winW, isMobile, module, layout.leftHide, layout.rightHide, cullView]);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 900px)");
    const apply = () => { setIsMobile(mq.matches); setWinW(window.innerWidth); setViewportReady(true); }; apply();
    mq.addEventListener("change", apply);
    window.addEventListener("resize", apply);
    const onNet = () => setOnline(navigator.onLine); onNet();
    window.addEventListener("online", onNet); window.addEventListener("offline", onNet);
    return () => { mq.removeEventListener("change", apply);
      window.removeEventListener("resize", apply);
      window.removeEventListener("online", onNet); window.removeEventListener("offline", onNet); };
  }, []);

  const openLibrary = useCallback(async (account: AccountUser | null,
      prefetched?: Promise<any>) => {
    const openDevice = async () => {
      setMode("device");
      serverVersionRef.current = null; serverBaseRef.current = null;
      const { library, warnings } =
        normalizeLibraryWithReport(await idbGet(idbKeyFor(account)));
      appliedLibRef.current = library;
      setLib(library);
      surfaceNormalizeWarnings(warnings, "Catalog loaded from this device");
    };
    let d: any;
    try {
      d = prefetched ? await prefetched
        : await (await fetch("/api/library")).json();
    } catch { d = null; }
    /* Fail closed: a cloud catalog that cannot be loaded must never
     * silently fork into the on-device copy (edits would diverge and
     * one side would lose). Only an explicit "not configured" answer
     * opens device mode; failures show a retry screen. */
    if (!d || (d.configured !== false && !d.library)) {
      setLoadError(d?.error
        || "Your catalog could not be loaded. Check your connection and try again. Nothing was changed.");
      setPhase("load-error");
      return;
    }
    try {
      if (d.configured && d.library) {
        setMode("cloud");
        const version = Number.isFinite(Number(d.version)) ? Number(d.version) : 0;
        /* Owner whose library only ever lived on this device: adopt the
           legacy on-device library into the account instead of showing
           an empty catalog. The adoption save is versioned against the
           (empty) server copy it replaces. */
        if (account?.isOwner && !account.legacy && !d.library.photos?.length) {
          const { library: deviceLib, warnings } =
            normalizeLibraryWithReport(await idbGet("library"));
          if (deviceLib.photos.length) {
            serverVersionRef.current = version;
            serverBaseRef.current = normalizeLibrary(d.library);
            appliedLibRef.current = deviceLib; // explicit save below; effect skips
            setLib(deviceLib);
            surfaceNormalizeWarnings(warnings, "Catalog adopted from this device");
            refreshPublishInfo(); loadedRef.current = true; setPhase("open");
            void saveCloudLibrary(deviceLib);
            return;
          }
        }
        /* Recover unsynced on-device edits: if the local copy is marked
         * dirty against exactly this server version, it holds edits the
         * cloud never confirmed (offline, failed save). Restore and
         * re-save them instead of discarding. A dirty copy based on an
         * older version is left untouched on device and reported. */
        const localKey = idbKeyFor(account);
        const meta = await idbGetMeta(localKey);
        if (meta?.dirty && meta.baseVersion === version) {
          const { library: localLib } =
            normalizeLibraryWithReport(await idbGet(localKey));
          if (JSON.stringify(stripForWire(localLib))
              !== JSON.stringify(stripForWire(normalizeLibrary(d.library)))) {
            serverVersionRef.current = version;
            serverBaseRef.current = normalizeLibrary(d.library);
            appliedLibRef.current = localLib;
            setMode("cloud");
            setLib(localLib);
            setSaveState("Recovered edits saved on this device \u2014 syncing\u2026");
            say("Recovered edits that were saved on this device but had not synced yet.");
            refreshPublishInfo(); loadedRef.current = true; setPhase("open");
            void saveCloudLibrary(localLib);
            return;
          }
        }
        if (meta?.dirty && meta.baseVersion !== null && meta.baseVersion !== version)
          say("This device holds unsynced edits from an older catalog version. They were kept on this device, not merged, to avoid overwriting newer work.");
        applyServerLibrary(d.library, version, null, "Catalog loaded");
      } else await openDevice();
    } catch {
      setLoadError("Your catalog could not be loaded. Check your connection and try again. Nothing was changed.");
      setPhase("load-error");
      return;
    }
    refreshPublishInfo();
    loadedRef.current = true; setPhase("open");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Publish status can change while the tab stays open (token added,
  // redeploy). Refetch on focus/visibility so "Setup needed" never goes stale.
  const refreshPublishInfo = useCallback(() => {
    fetch("/api/publish", { cache: "no-store" }).then((r) => r.json())
      .then((d) => setPublishInfo({ configured: Boolean(d.configured), sections: d.sections || [], reason: d.reason, portfolio: d.portfolio }))
      .catch(() => setPublishInfo({ configured: false, sections: [], reason: "unreachable" }));
  }, []);
  useEffect(() => {
    const onWake = () => { if (loadedRef.current && document.visibilityState === "visible") refreshPublishInfo(); };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => { window.removeEventListener("focus", onWake); document.removeEventListener("visibilitychange", onWake); };
  }, [refreshPublishInfo]);

  /* Email links land as /?verify=TOKEN or /?reset=TOKEN. Consume them
     once, strip the token from the URL/history immediately, and POST
     it to the matching endpoint (verify) or hold it in state for the
     new-password form (reset). */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const verify = params.get("verify"), reset = params.get("reset");
    if (!verify && !reset) return;
    params.delete("verify"); params.delete("reset");
    const clean = window.location.pathname
      + (params.toString() ? `?${params.toString()}` : "") + window.location.hash;
    window.history.replaceState(null, "", clean);
    if (reset) {
      resetTokenRef.current = reset;
      setResetToken(reset);
      setAuthMode("reset");
      setAuthNotice("Choose a new password for your Darkroom account.");
      setPhase("locked");
      return;
    }
    fetch("/api/verify-email", { method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: verify }) })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        const msg = r.ok ? (d.message || "Email verified. You can log in now.")
          : (d.error || "That verification link is no longer valid. Log in to get a new one.");
        if (!loadedRef.current) setAuthNotice(msg);
        say(msg);
      })
      .catch(() => { if (!loadedRef.current)
        setAuthNotice("That verification link could not be used. Try again."); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    /* Session, library and publish status in parallel instead of a
       waterfall: the library endpoint is auth-gated server-side, so
       speculatively fetching it only helps a signed-in load and a
       locked load simply discards the 401. */
    const libraryP = fetch("/api/library").then((r) => r.json()).catch(() => ({}));
    refreshPublishInfo();
    fetch("/api/session").then((r) => r.json()).then((d) => {
      setLocalPreview(Boolean(d.localPreview));
      setClaimAvailable(Boolean(d.claimAvailable));
      if (d.signupMode === "open" || d.signupMode === "allowlist" || d.signupMode === "closed")
        setSignupMode(d.signupMode);
      setPasswordResetAvailable(Boolean(d.passwordResetAvailable));
      if (d.setupNeeded && !resetTokenRef.current) setPhase("setup");
      else if (resetTokenRef.current) setPhase("locked"); // finish the reset first
      else if (d.authed && d.user) { setUser(d.user); openLibrary(d.user, libraryP); }
      else setPhase("locked");
    }).catch(() => setPhase("locked"));
  }, [openLibrary, refreshPublishInfo]);

  useEffect(() => {
    if (signupMode === "closed" && authMode === "signup") setAuthMode("login");
  }, [signupMode, authMode]);
  useEffect(() => {
    if (!loadedRef.current || phase !== "open" || guestDemo) return;
    // Debounced in both modes: a slider drag changes the library many times
    // a second, and writing the whole library each time causes lag.
    // The on-device copy is written in BOTH modes, before any cloud save,
    // so edits survive offline/failed saves and the save state can say
    // exactly where they are.
    pendingSaveRef.current = true;
    if (mode === "device") {
      const t = setTimeout(async () => {
        pendingSaveRef.current = false;
        const ok = await idbPut(lib, idbKeyFor(user));
        setSaveState(ok ? "Saved on this device"
          : "Could not save on this device (storage full or blocked)");
      }, 700);
      return () => clearTimeout(t);
    }
    if (lib === appliedLibRef.current) return; // just loaded/merged from server
    setSaveState("Saving\u2026");
    const t = setTimeout(async () => {
      pendingSaveRef.current = false;
      const key = idbKeyFor(user);
      const ok = await idbPut(lib, key);
      if (ok) await idbPutMeta(key, { savedAt: Date.now(),
        baseVersion: serverVersionRef.current, dirty: true });
      setSaveState(ok ? "Saved on this device \u2014 syncing to Darkroom\u2026"
        : "Syncing to Darkroom\u2026 (on-device save failed)");
      void saveCloudLibrary();
    }, 700);
    return () => clearTimeout(t);
  }, [lib, mode, phase, user, guestDemo]);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterPopPos, setFilterPopPos] = useState<{ left: number; bottom: number } | null>(null);
  /* The filter popover is fixed-positioned from its button: keep it
     glued to the button on resize/scroll, close on outside tap. */
  useEffect(() => {
    if (!filtersOpen) return;
    const place = () => {
      const r = filterBtnRef.current?.getBoundingClientRect();
      if (r) setFilterPopPos({
        left: Math.max(8, Math.min(r.left, window.innerWidth - 272)),
        bottom: Math.max(8, window.innerHeight - r.top + 6) });
    };
    place();
    const onDown = (e: PointerEvent) => {
      if (filterWrapRef.current && !filterWrapRef.current.contains(e.target as Node))
        setFiltersOpen(false);
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("pointerdown", onDown);
    return () => { window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("pointerdown", onDown); };
  }, [filtersOpen]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        /* Escape closes only the topmost menu/dialog. It never leaves
           Edit (or any module); the module tabs are how you move.
           Focus returns to the control that opened the popover. */
        if (accountOpen) setAccountOpen(false);
        else if (showShortcuts) setShowShortcuts(false);
        else if (moreOpen) { setMoreOpen(false); moreBtnRef.current?.focus(); }
        else if (filtersOpen) { setFiltersOpen(false); filterBtnRef.current?.focus(); }
        else if (leftOpen || rightOpen) { setLeftOpen(false); setRightOpen(false); }
        else if (importPreview) {
          importPreview.forEach((x) => x.url && URL.revokeObjectURL(x.url));
          setImportPreview(null);
        }
        return;
      }
      if (module === "slideshow" && !isEditableTarget(e.target) && !modalOpen()
        && !moreOpen && !filtersOpen) {
        const onControl = (e.target as HTMLElement)?.closest?.(
          "button,[role='tab'],[role='menuitem'],[role='slider'],input,select,textarea");
        if (e.key === "ArrowRight" && !onControl) setShowIndex((i) => i + 1);
        if (e.key === "ArrowLeft" && !onControl) setShowIndex((i) => i - 1);
        if (e.key === " " && !e.repeat && !onControl) {
          e.preventDefault(); setShowPlaying((p) => !p);
        }
      }
    };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, [module, showShortcuts, moreOpen, filtersOpen, importPreview, leftOpen, rightOpen, accountOpen]);

  const startGuestDemo = () => {
    const guest = { id: "guest-demo", email: "Guest demo", isOwner: false, legacy: false };
    setUser(guest); setGuestDemo(true); setMode("device");
    let base = 0;
    const samples = [
      samplePhoto("Sample — coast light", ["#E8D9B8", "#D99A6C", "#8C5A3C"], base += 10),
      samplePhoto("Sample — morning hills", ["#DCE8D8", "#93B48C", "#4C7A4F"], base += 10),
      samplePhoto("Sample — dusk water", ["#F3E2D6", "#C98A7A", "#5C4A5E"], base += 10),
      samplePhoto("Sample — harbor blue", ["#D7E6EE", "#7FA8BC", "#33566B"], base += 10),
      samplePhoto("Sample — orchard", ["#F2E3C9", "#C9A86A", "#6B7F4E"], base += 10),
      samplePhoto("Sample — evening ridge", ["#E9D8E4", "#A87FA0", "#4A3A5E"], base += 10),
    ];
    setLib({ ...emptyLibrary(), photos: samples,
      collections: [{ id: "demo-collection", name: "Demo picks", sort: 10 }] });
    setActiveId(samples[0].id); setSelected(new Set([samples[0].id]));
    setView("all"); setModule("library");
    loadedRef.current = true; setPhase("open");
    say("Demo mode: sample photos only. Nothing is saved to an account.");
  };
  const login = async (e: React.FormEvent) => {
    e.preventDefault(); setLoginError("");
    if (authMode === "forgot") {
      const r = await fetch("/api/password-reset", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }) }).catch(() => null);
      const d = r ? await r.json().catch(() => ({})) : {};
      if (!r?.ok) { setLoginError(d.error || "That did not work. Try again."); return; }
      setAuthNotice(d.message || "If an account uses that address, a password reset link is on its way.");
      setAuthMode("login");
      return;
    }
    if (authMode === "reset") {
      const r = await fetch("/api/password-reset/confirm", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: resetToken, password }) }).catch(() => null);
      const d = r ? await r.json().catch(() => ({})) : {};
      if (!r?.ok) { setLoginError(d.error || "That reset link is no longer valid. Ask for a new one."); return; }
      setPassword(""); setResetToken(""); resetTokenRef.current = "";
      setAuthNotice(d.message || "Password changed. Log in with your new password.");
      setAuthMode("login");
      return;
    }
    const endpoint = authMode === "signup" ? "/api/signup"
      : authMode === "claim" ? "/api/claim" : "/api/login";
    const payload = authMode === "legacy" ? { legacy: true, password }
      : authMode === "claim" ? { email, password, legacyPassword: legacyPw }
      : { email, password };
    const r = await fetch(endpoint, { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setLoginError(d.error || "That did not work. Try again."); return; }
    setPassword(""); setLegacyPw("");
    if (d.verificationRequired) {
      /* No session was issued: stay on the login screen with the
         check-your-email copy instead of opening an empty library. */
      setAuthNotice(d.message || "Check your email to verify your account, then log in.");
      setAuthMode("login");
      return;
    }
    setAuthNotice("");
    if (d.user) setUser(d.user);
    if (authMode === "claim") setClaimAvailable(false);
    openLibrary(d.user || null);
  };
  const lock = async () => {
    // Never drop debounced edits on logout: flush first, then sign out.
    if (pendingSaveRef.current || saveLoopRef.current)
      await flushPendingSave(false).catch(() => {});
    await fetch("/api/logout", { method: "POST" }).catch(() => {});
    loadedRef.current = false; setGuestDemo(false); setLib(emptyLibrary()); setUser(null);
    setSelected(new Set()); setActiveId(null); setClipboard([]);
    setSettingsClipboard(null); setExportQueue(null); setPhase("locked");
    setAccountOpen(false); setSessions(null);
    setPwCurrent(""); setPwNew(""); setPwConfirm(""); setAccountMsg("");
    serverVersionRef.current = null; serverBaseRef.current = null;
    appliedLibRef.current = null;
    fetch("/api/session").then((r) => r.json()).then((d) => {
      setClaimAvailable(Boolean(d.claimAvailable));
      if (d.signupMode === "open" || d.signupMode === "allowlist" || d.signupMode === "closed")
        setSignupMode(d.signupMode);
      setPasswordResetAvailable(Boolean(d.passwordResetAvailable));
    }).catch(() => {});
  };

  /* ---------- account dialog actions ---------- */
  const loadSessions = async () => {
    const r = await fetch("/api/sessions").catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    if (r?.ok && Array.isArray(d.sessions)) setSessions(d.sessions);
    else setAccountMsg(d.error || "Sessions could not be loaded.");
  };
  const openAccount = () => {
    setMoreOpen(false); setAccountMsg(""); setSessions(null);
    setPwCurrent(""); setPwNew(""); setPwConfirm("");
    setAccountOpen(true);
    void loadSessions();
  };
  const changeAccountPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pwNew !== pwConfirm) { setAccountMsg("The new passwords do not match."); return; }
    setAccountBusy(true); setAccountMsg("");
    const r = await fetch("/api/account/password", { method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: pwCurrent, newPassword: pwNew }) })
      .catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    setAccountBusy(false);
    if (!r?.ok) { setAccountMsg(d.error || "Changing your password failed. Try again."); return; }
    setPwCurrent(""); setPwNew(""); setPwConfirm("");
    setAccountMsg(d.message || "Password changed. Other sessions were signed out.");
    void loadSessions();
  };
  const revokeAccountSessions = async (action: "revoke-others" | "revoke-all") => {
    setAccountBusy(true); setAccountMsg("");
    const r = await fetch("/api/sessions", { method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }) }).catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    setAccountBusy(false);
    if (!r?.ok) { setAccountMsg(d.error || "Sessions could not be signed out. Try again."); return; }
    if (action === "revoke-all") {
      setAccountOpen(false);
      setAuthNotice("Signed out everywhere. Log in again to open Darkroom.");
      await lock();
      return;
    }
    setAccountMsg(`Signed out ${d.revoked ?? 0} other session${d.revoked === 1 ? "" : "s"}.`);
    void loadSessions();
  };

  useEffect(() => {
    if (phase !== "open") return;
    if (lib.collections.some((c) => c.name.trim().toLowerCase() === "asdf")) {
      setLib((l) => ({ ...l, collections: l.collections.map((c) =>
        c.name.trim().toLowerCase() === "asdf" ? { ...c, name: "Untitled collection" } : c) }));
    }
  }, [phase, lib.collections]);

  /* ---------- derived ---------- */
  const collections = useMemo(() => [...lib.collections].sort((a, b) => a.sort - b.sort), [lib.collections]);
  const activeCollection = collections.find((c) => c.id === view) || null;
  const folders = useMemo(() => {
    const map = new Map<string, number>();
    lib.photos.forEach((p) => { const f = px(p).folder; if (f) map.set(f, (map.get(f) || 0) + 1); });
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [lib.photos]);
  const countFor = (v: View) =>
    v === "all" ? lib.photos.length
    : v === "pool" ? lib.photos.filter((p) => !p.memberships.length).length
    : v === "picks" ? lib.photos.filter((p) => p.flag === "pick").length
    : v === "rejects" ? lib.photos.filter((p) => p.flag === "reject").length
    : lib.photos.filter((p) => p.memberships.some((m) => m.collectionId === v)).length;

  const visible = useMemo(() => {
    let list = lib.photos.filter((p) =>
      view === "all" ? true
      : view === "pool" ? !p.memberships.length
      : view === "picks" ? p.flag === "pick"
      : view === "rejects" ? p.flag === "reject"
      : p.memberships.some((m) => m.collectionId === view));
    if (folderFilter) list = list.filter((p) => px(p).folder === folderFilter);
    if (flagFilter !== "all") list = list.filter((p) => p.flag === flagFilter);
    if (minRating) list = list.filter((p) => p.rating >= minRating);
    if (labelFilter) list = list.filter((p) => labelOf(p) === labelFilter);
    if (cameraFilter) list = list.filter((p) => cameraOf(p) === cameraFilter);
    if (lensFilter) list = list.filter((p) => lensOf(p) === lensFilter);
    if (dateFilter) list = list.filter((p) => monthOf(p) === dateFilter);
    if (keywordFilter) list = list.filter((p) => keywordsOf(p).some((k) => k.toLowerCase() === keywordFilter.toLowerCase()));
    if (query.trim()) { const q = query.toLowerCase();
      list = list.filter((p) => (p.name + " " + p.caption + " " + keywordsOf(p).join(" ") + " " +
        facesOf(p).map((f: any) => f.name).join(" ")).toLowerCase().includes(q)); }
    const manual = (p: Photo) => activeCollection ? (p.memberships.find((m) => m.collectionId === activeCollection.id)?.sort ?? 0) : p.sort;
    return [...list].sort((a, b) =>
      sortMode === "newest" ? b.createdAt - a.createdAt
      : sortMode === "name" ? a.name.localeCompare(b.name)
      : sortMode === "rating" ? b.rating - a.rating || manual(a) - manual(b)
      : manual(a) - manual(b) || a.createdAt - b.createdAt);
  }, [lib.photos, view, folderFilter, flagFilter, minRating, labelFilter, cameraFilter, lensFilter, dateFilter, keywordFilter, query, sortMode, activeCollection]);

  const selectedIds = [...selected].filter((id) => lib.photos.some((p) => p.id === id));
  const activePhoto = lib.photos.find((p) => p.id === activeId)
    || lib.photos.find((p) => p.id === selectedIds[0]) || visible[0] || lib.photos[0] || null;
  const workingSet = selectedIds.length
    ? lib.photos.filter((p) => selectedIds.includes(p.id)) : visible;
  const stackCounts = useMemo(() => { const m = new Map<string, number>();
    lib.photos.forEach((p) => { const id = stackOf(p); if (id) m.set(id, (m.get(id) || 0) + 1); }); return m; }, [lib.photos]);
  /* Collapsed stacks show only their top photo in the grid; filmstrip and
     filters still see every photo. Top = stackTop flag, else first member. */
  const gridVisible = useMemo(() => { const seen = new Set<string>();
    return visible.filter((p) => { const id = stackOf(p);
      if (!id || expandedStacks.has(id) || (stackCounts.get(id) || 0) < 2) return true;
      const members = visible.filter((x) => stackOf(x) === id);
      const top = members.find((x) => px(x).stackTop) || members[0];
      if (seen.has(id)) return false; seen.add(id); return p.id === top?.id; }); },
    [visible, expandedStacks, stackCounts]);
  const filterOptions = useMemo(() => ({
    cameras: [...new Set(lib.photos.map(cameraOf).filter(Boolean))].sort(),
    lenses: [...new Set(lib.photos.map(lensOf).filter(Boolean))].sort(),
    months: [...new Set(lib.photos.map(monthOf))].sort().reverse(),
    keywords: [...new Set(lib.photos.flatMap(keywordsOf))].sort((a, b) => a.localeCompare(b)),
  }), [lib.photos]);
  const viewTitle = view === "all" ? "All Photographs" : view === "pool" ? "Unassigned" : view === "picks" ? "Picks" : view === "rejects" ? "Rejected" : activeCollection?.name || "Collection";
  const baseViewCount = folderFilter
    ? lib.photos.filter((p) => px(p).folder === folderFilter).length
    : countFor(view);
  const activeFilterCount = [flagFilter !== "all", minRating > 0, Boolean(labelFilter),
    Boolean(cameraFilter), Boolean(lensFilter), Boolean(dateFilter), Boolean(keywordFilter),
    Boolean(query.trim())].filter(Boolean).length;
  const clearPhotoFilters = () => {
    setFlagFilter("all"); setMinRating(0); setLabelFilter(""); setCameraFilter("");
    setLensFilter(""); setDateFilter(""); setKeywordFilter(""); setQuery("");
    setSortMode("manual"); setFiltersOpen(false);
  };
  const syncLabel = mode === "cloud"
    ? "Stored in Darkroom and synced to your devices. Sharing here is a local marker — no public link is created."
    : "Stored on this device only. Sharing and comments stay on this device until private cloud storage is connected.";

  /* History: one slider change = one named step. A pending step commits
     after 700ms, immediately when a different control is touched, and
     before undo/redo, so five quick sliders are five steps. */
  const flushHistory = useCallback(() => {
    const pend = pendingHistory.current;
    if (!pend) return;
    pendingHistory.current = null;
    clearTimeout(pend.timer);
    const label = pend.label || resetStepLabel(pend.prev, pend.edits)
      || historyLabel(pend.prev, pend.edits);
    const editsKey = JSON.stringify(pend.edits);
    setLib((l) => ({ ...l, photos: l.photos.map((p) => {
      if (p.id !== pend.id) return p;
      const hist: any[] = Array.isArray(px(p).history) ? px(p).history : [];
      const idx = Math.min(hist.length - 1, px(p).historyIndex ?? hist.length - 1);
      if (idx >= 0 && JSON.stringify(normalizeEdits(hist[idx].edits)) === editsKey) return p;
      let kept = hist.slice(0, idx + 1); // a new step drops the redo tail
      kept = [...kept, { id: uid(), label, at: Date.now(), time: Date.now(), edits: pend.edits }];
      /* Cap at 100, but never trim away a virtual copy's floor step. */
      if (kept.length > 100)
        kept = px(p).virtualCopyOf && kept[0]?.label === "Copied settings"
          ? [kept[0], ...kept.slice(-99)] : kept.slice(-100);
      return { ...p, history: kept, historyIndex: kept.length - 1 } as Photo;
    }) }));
  }, []);
  const activeEditsKey = activePhoto ? JSON.stringify(normalizeEdits(activePhoto.edits)) : "";
  useEffect(() => {
    if (!activePhoto || phase !== "open") return;
    const id = activePhoto.id;
    if (historySeen.current[id] === activeEditsKey) return;
    const first = historySeen.current[id] === undefined;
    const prevKey = historySeen.current[id];
    historySeen.current[id] = activeEditsKey;
    if (first) return;
    if (historySuppress.current?.id === id && historySuppress.current.key === activeEditsKey) {
      historySuppress.current = null; return;
    }
    const edits = JSON.parse(activeEditsKey);
    const prev = prevKey ? JSON.parse(prevKey) : null;
    const paths = changedPaths(prev, edits);
    const pend = pendingHistory.current;
    if (pend && pend.id !== id) flushHistory();
    const cur = pendingHistory.current;
    if (cur && paths.some((path) => !cur.paths.includes(path))) flushHistory();
    const open = pendingHistory.current;
    if (open) {
      open.edits = edits;
      clearTimeout(open.timer);
      open.timer = setTimeout(flushHistory, 700);
    } else {
      pendingHistory.current = { id, prev, edits, paths,
        label: nextHistoryLabel, timer: setTimeout(flushHistory, 700) };
      nextHistoryLabel = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePhoto?.id, activeEditsKey, phase]);

  /* slideshow playback */
  useEffect(() => {
    if (!showPlaying || module !== "slideshow" || workingSet.length < 2) return;
    const t = setInterval(() => setShowIndex((i) => (i + 1) % workingSet.length), Math.max(1, showInterval) * 1000);
    return () => clearInterval(t);
  }, [showPlaying, module, showInterval, workingSet.length]);

  /* ---------- mutations ---------- */
  const patchPhoto = (id: string, patch: Partial<Photo> & Record<string, any>) =>
    setLib((l) => ({ ...l, photos: l.photos.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
  const patchMany = (ids: string[], patch: Partial<Photo> & Record<string, any>) =>
    setLib((l) => ({ ...l, photos: l.photos.map((p) => (ids.includes(p.id) ? { ...p, ...patch } : p)) }));
  const advanceAfterCull = useCallback((fromId: string) => {
    if (!autoAdvance || cullView === "grid") return;
    const idx = visible.findIndex((p) => p.id === fromId);
    const next = visible[idx + 1];
    if (next) { setActiveId(next.id); setSelected(new Set([next.id])); }
  }, [autoAdvance, cullView, visible]);
  const cullPatch = (ids: string[], patch: Partial<Photo> & Record<string, any>) => {
    patchMany(ids, patch);
    if (("rating" in patch || "flag" in patch) && activePhoto) advanceAfterCull(activePhoto.id);
  };
  const stackSelected = () => {
    if (selectedIds.length < 2) { say("Select two or more photos to stack."); return; }
    const id = uid(); const topId = activePhoto && selectedIds.includes(activePhoto.id) ? activePhoto.id : selectedIds[0];
    setLib((l) => ({ ...l, photos: l.photos.map((p) => selectedIds.includes(p.id)
      ? { ...p, stackId: id, stackTop: p.id === topId } as Photo : p) }));
    setExpandedStacks((prev) => { const n = new Set(prev); n.delete(id); return n; });
    say(`${selectedIds.length} photos stacked.`);
  };
  const unstackSelected = () => {
    const ids = new Set(lib.photos.filter((p) => selectedIds.includes(p.id)).map(stackOf).filter(Boolean));
    if (!ids.size) { say("Selected photos are not in a stack."); return; }
    setLib((l) => ({ ...l, photos: l.photos.map((p) => ids.has(stackOf(p))
      ? { ...p, stackId: "", stackTop: false } as Photo : p) }));
    say("Stack removed.");
  };
  const patchCollection = (id: string, patch: Record<string, any>) =>
    setLib((l) => ({ ...l, collections: l.collections.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));

  useEffect(() => {
    /* Windowed filmstrip: shift the rendered window to the active
       photo and scroll it into the middle. */
    const idx = visible.findIndex((p) => p.id === activeId);
    if (idx < 0) return;
    setFilmStart(Math.max(0, idx - 10));
    const el = filmRef.current;
    if (el) {
      const itemW = winW <= 640 ? 66 : winW <= 900 ? 62
        : Math.round(Math.min(layout.filmH, 48) * 1.4);
      el.scrollTo({ left: Math.max(0, idx * (itemW + 6) - el.clientWidth / 2),
        behavior: "smooth" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      /* Scoped shortcuts: nothing fires while typing, while a dialog,
         sheet, menu or filter popover is open, or (for arrows) while
         focus is on a slider/tab/menu that owns arrow keys. Cull keys
         only work in Cull; rating/flag/arrows also work in Edit, where
         the toolbar advertises them. Holding a toggle key down does
         not flip it repeatedly. */
      if (isEditableTarget(ev.target) || modalOpen() || moreOpen || filtersOpen
        || tourOpen || importPreview) return;
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "z" && activePhoto
        && (module === "library" || module === "develop")) {
        ev.preventDefault();
        if (ev.shiftKey) redoStep(activePhoto); else undoStep(activePhoto);
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "y" && activePhoto
        && (module === "library" || module === "develop")) {
        ev.preventDefault(); redoStep(activePhoto); return;
      }
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (ev.key === "?" && !ev.repeat) { setShowShortcuts((v) => !v); return; }
      if (ev.repeat && ev.key.length === 1) return;
      if (ev.key.toLowerCase() === "i") { fileRef.current?.click(); return; }
      if (ev.key.toLowerCase() === "f" && (module === "library" || module === "develop")) {
        setLayout((l) => ({ ...l, filmHide: !l.filmHide })); return;
      }
      if (ev.key.toLowerCase() === "d" && module === "library" && activePhoto) {
        goModule("develop"); return;
      }
      if (ev.key.toLowerCase() === "g" && module === "develop") {
        setModule("library"); return;
      }
      if (module !== "library" && module !== "develop") return;
      if (!visible.length) return;
      const idx = Math.max(0, visible.findIndex((p) => p.id === activeId));
      const onArrowControl = (ev.target as HTMLElement)?.closest?.(
        "[role='slider'],[role='tab'],[role='menuitem'],[role='menuitemradio'],input,select,textarea");
      if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
        if (onArrowControl) return;
        ev.preventDefault();
        const next = visible[Math.min(visible.length - 1, Math.max(0, idx + (ev.key === "ArrowRight" ? 1 : -1)))];
        if (next) { setActiveId(next.id); setSelected(new Set([next.id]));
          /* Keep keyboard focus on the card the arrows moved to. */
          if ((document.activeElement as HTMLElement)?.classList?.contains("card"))
            requestAnimationFrame(() => document
              .querySelector<HTMLElement>(`[data-photo-id="${next.id}"]`)?.focus({ preventScroll: true }));
        }
      } else if (/^[0-5]$/.test(ev.key) && activePhoto) {
        patchPhoto(activePhoto.id, { rating: Number(ev.key) }); advanceAfterCull(activePhoto.id);
      } else if ((ev.key.toLowerCase() === "p") && activePhoto) {
        patchPhoto(activePhoto.id, { flag: activePhoto.flag === "pick" ? "none" : "pick" }); advanceAfterCull(activePhoto.id);
      } else if ((ev.key.toLowerCase() === "x") && activePhoto) {
        patchPhoto(activePhoto.id, { flag: activePhoto.flag === "reject" ? "none" : "reject" }); advanceAfterCull(activePhoto.id);
      } else if (module !== "library") return;
      else if (ev.key.toLowerCase() === "g") setCullView("grid");
      else if (ev.key.toLowerCase() === "e") setCullView("single");
      else if (ev.key.toLowerCase() === "c") setCullView("compare");
      else if (ev.key.toLowerCase() === "n") setCullView("survey");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, activeId, activePhoto, advanceAfterCull, module, moreOpen, filtersOpen, tourOpen, importPreview]);

  const addToCollection = (ids: string[], collectionId: string) => {
    setLib((l) => {
      let next = Math.max(0, ...l.photos.flatMap((p) => p.memberships.filter((m) => m.collectionId === collectionId).map((m) => m.sort))) + 10;
      return { ...l, photos: l.photos.map((p) => ids.includes(p.id) && !p.memberships.some((m) => m.collectionId === collectionId)
        ? { ...p, memberships: [...p.memberships, { collectionId, sort: next += 10 }] } : p) };
    });
    const c = collections.find((x) => x.id === collectionId);
    say(ids.length === 1 ? `Added to ${c?.name || "collection"}.` : `${ids.length} photos added to ${c?.name || "collection"}.`);
  };
  const removeFromCollection = (ids: string[], collectionId: string) =>
    setLib((l) => ({ ...l, photos: l.photos.map((p) => ids.includes(p.id)
      ? { ...p, memberships: p.memberships.filter((m) => m.collectionId !== collectionId) } : p) }));
  const unassign = (ids: string[]) => { patchMany(ids, { memberships: [] }); say("Moved back to Unassigned."); };

  const duplicateInto = (ids: string[], collectionId: string | null, virtual = false) => {
    const newIds: string[] = ids.map(() => uid());
    setLib((l) => {
      let sort = Math.max(0, ...l.photos.map((p) => p.sort)) + 10;
      let memberSort = collectionId
        ? Math.max(0, ...l.photos.flatMap((p) => p.memberships.filter((m) => m.collectionId === collectionId).map((m) => m.sort))) + 10 : 0;
      const copies: Photo[] = [];
      ids.forEach((id, i) => {
        const src = l.photos.find((p) => p.id === id); if (!src) return;
        const copyCount = l.photos.filter((p) => px(p).virtualCopyOf === src.id).length + 1;
        const copy: any = {
          ...src, id: newIds[i],
          name: virtual ? `${src.name.replace(/ Copy \d+$/, "")} Copy ${copyCount}`
            : src.name.replace(/ copy$/, "") + " copy",
          edits: JSON.parse(JSON.stringify(src.edits)), sort: sort += 10, createdAt: Date.now(),
          memberships: collectionId ? [{ collectionId, sort: memberSort += 10 }]
            : virtual ? src.memberships.map((m) => ({ ...m })) : [],
          /* A virtual copy's history starts at "Copied settings" and
             undo never goes past it. A plain duplicate starts fresh. */
          history: virtual ? [{ id: uid(), label: "Copied settings", at: Date.now(),
            time: Date.now(), edits: JSON.parse(JSON.stringify(normalizeEdits(src.edits))) }] : [],
          historyIndex: virtual ? 0 : -1,
          snapshots: [],
        };
        if (virtual) copy.virtualCopyOf = px(src).virtualCopyOf || src.id;
        copies.push(copy);
      });
      return { ...l, photos: [...l.photos, ...copies] };
    });
    say(virtual
      ? "Virtual copy created — same original file, its own edit stack."
      : ids.length === 1 ? "Copy made." : `${ids.length} copies made.`);
    if (newIds[0]) { setActiveId(newIds[0]); setSelected(new Set([newIds[0]])); }
  };

  /* Deletion is soft: photos move to Trash with their originals kept,
   * and can be restored until permanently deleted from Trash. */
  const deletePhotos = (ids: string[]) => {
    setLib((l) => {
      const moving = l.photos.filter((p) => ids.includes(p.id))
        .map((p) => ({ ...p, deletedAt: Date.now() }));
      const trashIds = new Set((l.trash || []).map((p) => p.id));
      return { ...l,
        photos: l.photos.filter((p) => !ids.includes(p.id)),
        trash: [...(l.trash || []), ...moving.filter((p) => !trashIds.has(p.id))],
        publishQueue: l.publishQueue.filter((q) => !ids.includes(q.photoId) || q.status === "published") };
    });
    setSelected(new Set()); if (activeId && ids.includes(activeId)) setActiveId(null);
    setConfirmDelete(null);
    say(ids.length === 1
      ? "Photo moved to Trash. Restore it from Trash in the sidebar."
      : `${ids.length} photos moved to Trash. Restore them from Trash in the sidebar.`);
  };
  const restoreFromTrash = (ids: string[]) => {
    setLib((l) => {
      const back = (l.trash || []).filter((p) => ids.includes(p.id))
        .map((p) => ({ ...p, deletedAt: undefined }));
      const existing = new Set(l.photos.map((p) => p.id));
      return { ...l, trash: (l.trash || []).filter((p) => !ids.includes(p.id)),
        photos: [...l.photos, ...back.filter((p) => !existing.has(p.id))] };
    });
    say(ids.length === 1 ? "Photo restored from Trash." : `${ids.length} photos restored from Trash.`);
  };
  const deleteFromTrashForever = (ids: string[]) => {
    setLib((l) => ({ ...l, trash: (l.trash || []).filter((p) => !ids.includes(p.id)) }));
    setConfirmDelete(null);
    say(ids.length === 1
      ? "Photo permanently deleted, including its stored original."
      : `${ids.length} photos permanently deleted, including stored originals.`);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      /* Cull/Edit only, never in a dialog/menu/field, and a held key
         cannot arm and confirm in one press-and-hold. The second
         press only deletes the exact ids the first press named. */
      if (e.repeat || isEditableTarget(e.target) || modalOpen() || moreOpen
        || filtersOpen || tourOpen || importPreview) return;
      if (module !== "library" && module !== "develop") return;
      const ids = selectedIds.length ? selectedIds : activePhoto ? [activePhoto.id] : [];
      if (!ids.length) return;
      e.preventDefault();
      if (deleteArmed("keyboard", ids)) deletePhotos(ids);
      else armDelete("keyboard", ids,
        `Press Delete again within a few seconds to move ${ids.length} photo${ids.length === 1 ? "" : "s"} to Trash.`);
    };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  });

  const createCollection = () => {
    const name = newName.trim(); if (!name) return;
    const c: Collection = { id: uid(), name, sort: Math.max(0, ...collections.map((x) => x.sort)) + 10 };
    setLib((l) => ({ ...l, collections: [...l.collections, c] }));
    setNewName(""); setView(c.id); say(`Collection “${name}” created.`);
  };
  const deleteCollection = (id: string) => {
    setLib((l) => ({ ...l,
      collections: l.collections.filter((c) => c.id !== id),
      photos: l.photos.map((p) => ({ ...p, memberships: p.memberships.filter((m) => m.collectionId !== id) })),
      coverCrops: l.coverCrops.filter((c) => !(c.targetType === "collection" && c.targetId === id)),
    }));
    if (view === id) setView("pool"); say("Collection deleted. Its photos are back in Unassigned unless they are in another collection.");
  };

  const reorder = (draggedId: string, targetId: string) => {
    if (draggedId === targetId) return;
    const ids = visible.map((p) => p.id);
    const from = ids.indexOf(draggedId), to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    setSortMode("manual");
    setLib((l) => ({ ...l, photos: l.photos.map((p) => {
      const idx = ids.indexOf(p.id); if (idx < 0) return p;
      if (activeCollection) return { ...p, memberships: p.memberships.map((m) => m.collectionId === activeCollection.id ? { ...m, sort: (idx + 1) * 10 } : m) };
      return { ...p, sort: (idx + 1) * 10 };
    }) }));
  };

  /* ---------- import (images + RAW, EXIF/GPS, folders) ---------- */
  /* Import is queued: overlapping drops/picks run one batch at a time,
   * two files in flight, and Cancel (generation token) stops queued
   * files and discards in-flight results — including deleting any
   * blob an in-flight file already uploaded. */
  const addFiles = (files: FileList | File[], folderName?: string, direct = false) => {
    const list = [...files];
    if (importQueuedRef.current + list.length > 500) {
      say("Import queue is full (500 files). Let the current import finish first.");
      return importChainRef.current;
    }
    importQueuedRef.current += list.length;
    importChainRef.current = importChainRef.current
      .then(() => addFilesInner(list, folderName, direct))
      .catch(() => {})
      .finally(() => { importQueuedRef.current -= list.length; });
    return importChainRef.current;
  };
  const addFilesInner = async (files: File[], folderName?: string, direct = false) => {
    const isPhotoFile = (f: File) => f.type.startsWith("image/") || isRaw(f.name)
      || /\.(heic|heif|tiff?|bmp)$/i.test(f.name);
    const incoming = files.filter(isPhotoFile);
    if (!incoming.length) { say("Choose image files to add."); return; }
    if (!direct && incoming.length > 3) {
      const existing = new Set(lib.photos.map((p: any) => `${p.fileName || p.name}`.toLowerCase()));
      const seen = new Set<string>();
      setImportScroll(0);
      // Replacing a preview revokes its object URLs instead of leaking.
      importPreviewRef.current?.forEach((x) => x.url && URL.revokeObjectURL(x.url));
      setImportPreview(incoming.map((file) => {
        const key = `${file.name}:${file.size}`.toLowerCase();
        const dup = existing.has(file.name.toLowerCase()) || seen.has(key); seen.add(key);
        return { file, url: file.type.startsWith("image/") ? URL.createObjectURL(file) : "", checked: !dup, dup };
      }));
      return;
    }
    const gen = ++importGenRef.current;
    importCancel.current = false;
    const cancelled = () => importCancel.current || gen !== importGenRef.current;
    setImportProgress({ done: 0, total: incoming.length });
    setBusy(`Importing ${incoming.length} photo${incoming.length === 1 ? "" : "s"}…`);
    const added: Photo[] = []; let rawNotes = 0; let rawDecoded = 0; let rawPreviewOnly = 0;
    let rawUploadFailed = 0; let firstRawWarning = "";
    let downscaledCount = 0; let originalsKept = 0; let originalsFailed = 0;
    const unsupported: string[] = [];
    let duplicatesSkipped = 0;
    const knownHashes = new Set([...lib.photos, ...(lib.trash || [])]
      .map((ph: any) => ph.contentHash).filter(Boolean));
    const batchHashes = new Set<string>();
    let lastOriginalError = "";
    let base = Math.max(0, ...lib.photos.map((p) => p.sort));
    let memberBase = activeCollection
      ? Math.max(0, ...lib.photos.flatMap((p) => p.memberships.filter((m) => m.collectionId === activeCollection.id).map((m) => m.sort))) : 0;
    let importDone = 0;

    const sha256Of = async (buf: ArrayBuffer): Promise<string | undefined> => {
      try {
        const digest = await crypto.subtle.digest("SHA-256", buf);
        return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      } catch { return undefined; }
    };
    /* Retain the original file client-direct in private storage.
     * Returns its pathname, or null (caller warns; never silent). */
    const uploadOriginal = async (file: File): Promise<string | null> => {
      if (mode !== "cloud") { lastOriginalError = "not in cloud mode"; return null; }
      if (file.size > 150_000_000) {
        lastOriginalError = "over the 150 MB retained-original limit";
        return null;
      }
      const prefix = !user || user.legacy
        ? "lightroom/originals" : `lightroom/users/${user.id}/originals`;
      // safeOriginalFilename collapses ".." runs etc. so camera names
      // like "IMG..CR2" are retained instead of server-rejected.
      const pathname = `${prefix}/${uid()}-${safeOriginalFilename(file.name)}`;
      const release = async () => {
        // Free the quota reservation now, not at the 24h sweep.
        try {
          await fetch("/api/upload-original", { method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pathname }) });
        } catch { /* sweep is the backstop */ }
      };
      try {
        const { upload } = await import("@vercel/blob/client");
        const blob = await upload(pathname, file, {
          access: "private",
          handleUploadUrl: "/api/upload-original",
          clientPayload: JSON.stringify({ size: file.size }),
          // Multipart (chunked) above 8 MB: bounded per-chunk memory
          // and resumable parts on phones instead of one huge PUT.
          multipart: file.size > 8_000_000,
        });
        /* The bytes bypassed our server, so retention only counts
         * once the server has range-read the head bytes, matched
         * magic bytes to the extension, and recorded the size. */
        const verifyOnce = async () => {
          const r = await fetch("/api/upload-original/verify", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pathname, size: file.size }),
          });
          return r.ok;
        };
        if (!(await verifyOnce())) {
          lastOriginalError = "server verification failed";
          await release();
          return null;
        }
        return pathname;
      } catch {
        // The upload may have landed (and the completion callback may
        // already have verified+claimed it) despite the client error:
        // one verify retry before releasing anything.
        try {
          const r = await fetch("/api/upload-original/verify", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pathname, size: file.size }),
          });
          if (r.ok) return pathname;
        } catch { /* fall through to release */ }
        lastOriginalError = "upload failed (storage or quota)";
        await release();
        return null;
      }
    };
    const deleteUploaded = async (pathname?: string) => {
      if (!pathname) return;
      try {
        await fetch("/api/upload", { method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pathname }) });
      } catch { /* orphan cleanup will collect it */ }
    };
    /* HEIC/TIFF/BMP (and anything this browser cannot decode): convert
     * to a JPEG working copy when the browser CAN decode it (Safari
     * HEIC, Chrome BMP), otherwise skip with a clear message instead
     * of importing a broken photo. */
    const needsConversion = (file: File) =>
      /\.(heic|heif|tiff?|bmp)$/i.test(file.name)
      || /image\/(heic|heif|tiff|bmp|x-ms-bmp)/.test(file.type);
    const convertToJpeg = async (file: File): Promise<File | null> => {
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImage(url);
        const c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const ctx = c.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0);
        const sample = ctx.getImageData(0, 0,
          Math.min(128, c.width), Math.min(128, c.height)).data;
        let hasAlpha = false;
        for (let i = 3; i < sample.length; i += 4)
          if (sample[i] < 250) { hasAlpha = true; break; }
        if (!hasAlpha) {
          ctx.globalCompositeOperation = "destination-over";
          ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
        }
        const mime = hasAlpha ? "image/png" : "image/jpeg";
        const blob = await new Promise<Blob | null>((res) => c.toBlob(res, mime, 0.92));
        return blob ? new File([blob],
          file.name.replace(/\.[^.]+$/, "") + (hasAlpha ? ".png" : ".jpg"),
          { type: mime }) : null;
      } catch { return null; } finally { URL.revokeObjectURL(url); }
    };
    const decodable = async (file: File): Promise<boolean> => {
      const url = URL.createObjectURL(file);
      try { await loadImage(url); return true; }
      catch { return false; } finally { URL.revokeObjectURL(url); }
    };

    const processOne = async (file: File, idx: number) => {
      let uploadedPathname: string | undefined;
      let originalPathname: string | undefined;
      try {
        if (cancelled()) return;
        const rel = (file as any).webkitRelativePath as string | undefined;
        const folder = folderName || (rel ? rel.split("/").slice(0, -1).join("/") : undefined);
        const constrained = constrainedDevice();
        // Whole-file buffer only when something needs it: RAW
        // decode/EXIF, or the dedupe hash. On a phone, hashing a
        // >30 MB file (buffer + digest copy) is skipped — dedupe is
        // best-effort there, memory is not.
        const skipHash = constrained && file.size > 30_000_000;
        const fileBuffer = (isRaw(file.name) || !skipHash)
          ? await file.arrayBuffer().catch(() => null) : null;
        const contentHash = fileBuffer && !skipHash
          ? await sha256Of(fileBuffer) : undefined;
        if (contentHash && (knownHashes.has(contentHash) || batchHashes.has(contentHash))) {
          duplicatesSkipped++;
          return;
        }
        if (contentHash) batchHashes.add(contentHash);
        const buffer = isRaw(file.name) ? fileBuffer : null;
        const auditExif = buffer ? await auditCall(["parseExif"], buffer) : undefined;
        const localExif = auditExif ? null : await readExif(file);
        const exifData: any = auditExif || localExif;
        const exifRecord = auditExif
          ? (await auditCall(["exifToRecord"], auditExif)) || { ...(auditExif.raw || {}) }
          : localExif ? Object.fromEntries(Object.entries(localExif)
              .filter(([k, v]) => k !== "gps" && v !== undefined && v !== null)) : undefined;
        const gps = exifData?.gps
          ? { lat: exifData.gps.lat, lng: exifData.gps.lng ?? exifData.gps.lon } : undefined;
        let src = "", pathname: string | undefined, rawPreview = false;
        let rawInfo: any = undefined;
        let importNote = "";
        if (isRaw(file.name)) {
          const format = (file.name.split(".").pop() || "RAW").toUpperCase();
          // Real decode first (LibRaw WASM, lazy-loaded in a worker);
          // embedded JPEG preview only when decode fails. The original
          // RAW is retained client-direct in private storage when
          // possible (see uploadOriginal); when that fails the photo
          // says so explicitly instead of pretending.
          // Retain the original BEFORE decoding: quota headroom goes
          // to the irreplaceable file, and a phone tab that dies
          // during LibRaw decode has still kept the RAW safely.
          let keptOriginal: string | null = null;
          let keptError = "";
          if (mode === "cloud" && !cancelled()) {
            keptOriginal = await uploadOriginal(file);
            keptError = lastOriginalError;
          }
          let decoded: any = null;
          const rawMod: any = await import("@/lib/rawdecode").catch(() => null);
          if (buffer && rawMod && !cancelled()) {
            try {
              setBusy(`Decoding ${file.name} with LibRaw…`);
              decoded = await rawMod.decodeRawToJpeg(buffer, { constrained });
            } catch { decoded = null; }
          }
          if (decoded) {
            src = decoded.dataUrl; rawDecoded++;
            rawInfo = { format, preview: false, decoded: true,
              workingWidth: decoded.width, workingHeight: decoded.height,
              fullWidth: decoded.fullWidth, fullHeight: decoded.fullHeight,
              placeholder: false,
              ...(decoded.orientation ? { orientation: decoded.orientation } : {}),
              ...(decoded.previewWidth ? { previewWidth: decoded.previewWidth,
                previewHeight: decoded.previewHeight } : {}),
              ...(decoded.bitDepth ? { bitDepth: decoded.bitDepth } : {}),
              originalRetained: false,
              ...(decoded.cacheKey ? { cacheKey: decoded.cacheKey } : {}),
              warnings: [...(decoded.warnings || [])],
              note: `Decoded from ${format} RAW with LibRaw in your browser` +
                `${decoded.halfSize ? " at half size" : ""}. Working copy ` +
                `${decoded.width} × ${decoded.height} of ${decoded.fullWidth} × ${decoded.fullHeight}.` };
          } else {
            const preview = buffer
              ? await auditCall(["extractEmbeddedJpegDataUrl"], buffer) : undefined;
            if (typeof preview === "string" && preview) {
              src = preview; rawPreview = true; rawPreviewOnly++;
              let pw = 0, ph = 0;
              try { const img = await loadImage(preview);
                pw = img.naturalWidth; ph = img.naturalHeight; } catch { /* dims unknown */ }
              const orientation = Number(exifData?.orientation) || undefined;
              const previewInfo = rawMod?.previewRawInfo?.(format, pw, ph, orientation);
              rawInfo = previewInfo
                ? { ...previewInfo, warnings: [...(previewInfo.warnings || [])] }
                : { format, preview: true, placeholder: false,
                    ...(pw ? { previewWidth: pw, previewHeight: ph } : {}),
                    ...(orientation ? { orientation } : {}),
                    originalRetained: false, warnings: [],
                    note: `Preview-based: LibRaw could not decode this ${format} here, so you are editing its embedded JPEG preview, not the RAW data.` };
            } else {
              src = rawPlaceholder(file.name); rawNotes++;
              const placeholderInfo = rawMod?.placeholderRawInfo?.(format);
              rawInfo = placeholderInfo
                ? { ...placeholderInfo, warnings: [...(placeholderInfo.warnings || [])] }
                : { format, preview: false, placeholder: true, originalRetained: false,
                    warnings: ["Placeholder frame: no image data was decoded from this RAW file."],
                    note: `No embedded JPEG preview found and LibRaw could not decode this ${format}, so this is a placeholder frame, not image data.` };
            }
          }
          if (mode === "cloud") {
            const kept = keptOriginal;
            if (kept) {
              originalPathname = kept; originalsKept++;
              rawInfo = { ...rawInfo, originalRetained: true, originalPathname: kept,
                warnings: (rawInfo.warnings || []).filter((w: string) =>
                  !/not stored|working copy/.test(w)),
                note: `${rawInfo.note} Original ${format} file retained in your private storage; export re-decodes it at native size.` };
            } else {
              originalsFailed++;
              rawInfo = { ...rawInfo, originalRetained: false,
                warnings: [...(rawInfo.warnings || []),
                  `Original RAW file could not be retained (${keptError || "storage unavailable"}); keep your own backup.`],
                note: `${rawInfo.note} The original ${format} file is not stored.` };
            }
          }
          // Placeholder working copies upload too, so the labelled
          // placeholder survives a cloud reload instead of blanking.
          if (mode === "cloud" && src.startsWith("data:") && !cancelled()) {
            try {
              const blob = await (await fetch(src)).blob();
              const prepared = await shrinkForUpload(new File([blob],
                file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" }));
              if (prepared.downscaled) downscaledCount++;
              const form = new FormData(); form.append("file", prepared.file);
              const r = await fetch("/api/upload", { method: "POST", body: form });
              const d = await r.json().catch(() => ({}));
              if (!r.ok || !d.src) throw new Error(d.error || "Upload failed.");
              src = d.src; pathname = d.pathname; uploadedPathname = d.pathname;
            } catch {
              rawUploadFailed++;
              rawInfo = { ...rawInfo, warnings: [...(rawInfo.warnings || []),
                "Working copy could not be uploaded, so it is kept on this device only and may not survive reload."] };
            }
          }
          if (rawInfo?.warnings?.length && !firstRawWarning)
            firstRawWarning = rawInfo.warnings[0];
        } else {
          let working = file;
          if (needsConversion(file)) {
            const converted = await convertToJpeg(file);
            if (!converted) {
              unsupported.push(file.name);
              return;
            }
            working = converted;
            importNote = `Converted from ${file.name.split(".").pop()?.toUpperCase()} to a JPEG working copy for this browser.`;
          } else if (!(await decodable(file))) {
            unsupported.push(file.name);
            return;
          }
          if (mode === "cloud") {
            if (cancelled()) return;
            const prepared = await shrinkForUpload(working);
            if (prepared.downscaled) downscaledCount++;
            /* Original first (quota headroom), whenever the working
             * copy is not byte-identical to it. */
            if ((prepared.reencoded || working !== file) && !cancelled()) {
              const kept = await uploadOriginal(file);
              if (kept) { originalPathname = kept; originalsKept++; }
              else originalsFailed++;
            }
            const form = new FormData(); form.append("file", prepared.file);
            const r = await fetch("/api/upload", { method: "POST", body: form });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.error || "Upload failed.");
            src = d.src; pathname = d.pathname; uploadedPathname = d.pathname;
          } else {
            src = await new Promise<string>((res, rej) => {
              const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = rej; fr.readAsDataURL(working);
            });
          }
        }
        if (cancelled()) {
          await deleteUploaded(uploadedPathname);
          await deleteUploaded(originalPathname);
          return;
        }
        let dims: any = {};
        if (incoming.length <= 20) { try { const img = await loadImage(src); dims = { width: img.naturalWidth, height: img.naturalHeight }; } catch { /* placeholder */ } }
        added.push({
          id: uid(), name: file.name.replace(/\.[^.]+$/, ""), caption: "", src, pathname,
          rating: 0, flag: "none", edits: defaultEdits(), sort: base + (idx + 1) * 10,
          createdAt: file.lastModified || Date.now(),
          memberships: activeCollection ? [{ collectionId: activeCollection.id, sort: memberBase + (idx + 1) * 10 }] : [],
          ...( { folder, exif: exifRecord, gps, raw: rawInfo,
            keywords: [], faceTags: [], comments: [], snapshots: [], history: [],
            fileName: file.name, contentHash,
            ...(originalPathname ? { originalPathname,
              originalName: file.name, originalBytes: file.size } : {}),
            ...(importNote ? { importNote } : {}),
            ...dims } as any),
        } as Photo);
      } catch (err: any) {
        await deleteUploaded(uploadedPathname);
        await deleteUploaded(originalPathname);
        if (!cancelled()) say(err?.message || "One photo could not be added.");
      } finally {
        importDone++; setImportProgress({ done: importDone, total: incoming.length });
      }
    };
    // Byte-bounded concurrency: two small files at once, but a large
    // or RAW file runs alone so two sensor buffers cannot OOM a phone.
    let nextIdx = 0;
    const active = new Map<number, Promise<void>>();
    let activeBytes = 0;
    while ((nextIdx < incoming.length || active.size) && !cancelled()) {
      while (nextIdx < incoming.length && active.size < 2) {
        const file = incoming[nextIdx];
        const heavy = isRaw(file.name) || file.size > 20_000_000;
        if (active.size && (heavy || activeBytes + file.size > 64_000_000)) break;
        const i = nextIdx++;
        activeBytes += file.size;
        const job = processOne(file, i).finally(() => {
          active.delete(i); activeBytes -= file.size;
        });
        active.set(i, job);
        if (heavy) break;
      }
      if (active.size) await Promise.race(active.values());
      else if (nextIdx < incoming.length) {
        const i = nextIdx++;
        await processOne(incoming[i], i);
      }
    }
    await Promise.all(active.values());
    const wasCancelled = cancelled();
    added.sort((a, b) => a.sort - b.sort);
    if (added.length) {
      setLib((l) => ({ ...l, photos: [...l.photos, ...added] }));
      setActiveId(added[0].id);
      say((wasCancelled ? `Import cancelled. ${added.length} photo${added.length === 1 ? "" : "s"} added before cancelling.`
        : rawNotes
        ? `Imported ${added.length}. ${rawNotes} RAW file${rawNotes === 1 ? "" : "s"} could not be decoded or previewed (placeholder frame).`
        : rawDecoded || rawPreviewOnly
          ? `Imported ${added.length}.` +
            (rawDecoded ? ` ${rawDecoded} RAW decoded with LibRaw.` : "") +
            (rawPreviewOnly ? ` ${rawPreviewOnly} RAW preview-based (decode failed).` : "")
          : activeCollection ? `Added to ${activeCollection.name}.` : "Added to your Unassigned pool.")
        + (originalsKept ? ` ${originalsKept} original file${originalsKept === 1 ? "" : "s"} retained in private storage.` : "")
        + (originalsFailed ? ` ${originalsFailed} original${originalsFailed === 1 ? "" : "s"} could not be retained (${lastOriginalError || "storage unavailable"}) — keep your own backup.` : "")
        + (duplicatesSkipped ? ` ${duplicatesSkipped} duplicate${duplicatesSkipped === 1 ? "" : "s"} skipped (already in your catalog).` : "")
        + (downscaledCount ? ` ${downscaledCount} working cop${downscaledCount === 1 ? "y was" : "ies were"} downscaled to fit the upload limit.` : "")
        + (unsupported.length ? ` Skipped ${unsupported.length} file${unsupported.length === 1 ? "" : "s"} this browser cannot decode (${unsupported.slice(0, 3).join(", ")}${unsupported.length > 3 ? ", …" : ""}). Convert HEIC/TIFF to JPEG and import again.` : "")
        + (rawUploadFailed ? ` ${rawUploadFailed} RAW working cop${rawUploadFailed === 1 ? "y" : "ies"} could not be uploaded and stay on this device only.` : "")
        + (firstRawWarning ? ` RAW note: ${firstRawWarning}` : ""));
    } else if (duplicatesSkipped) {
      say(`Nothing imported. ${duplicatesSkipped} duplicate${duplicatesSkipped === 1 ? "" : "s"} already in your catalog (matched by content).`);
    } else if (unsupported.length) {
      say(`Nothing imported. This browser cannot decode ${unsupported.slice(0, 3).join(", ")}${unsupported.length > 3 ? ` and ${unsupported.length - 3} more` : ""}. Convert HEIC/TIFF to JPEG and import again.`);
    } else if (wasCancelled) {
      say("Import cancelled. Nothing was added.");
    }
    setBusy(""); setImportProgress(null);
  };

  /* watched folder via File System Access (Chromium); polls for new files */
  const watchFolder = async () => {
    const picker = (window as any).showDirectoryPicker;
    if (!picker) { say("Watched folders need the File System Access API (Chrome/Edge on desktop). On this browser, use Add photos or camera capture instead."); return; }
    try {
      const handle = await picker();
      watchHandle.current = handle; watchSeen.current = new Set();
      setWatchName(handle.name);
      say(`Watching “${handle.name}”.`);
    } catch { /* user cancelled */ }
  };
  useEffect(() => {
    if (!watchName) return;
    let alive = true;
    const poll = async () => {
      const handle = watchHandle.current; if (!handle) return;
      try {
        const fresh: File[] = [];
        for await (const entry of handle.values()) {
          if (entry.kind !== "file") continue;
          if (!isRaw(entry.name) && !/\.(jpe?g|png|webp|gif|heic|heif|tiff?|bmp)$/i.test(entry.name)) continue;
          if (fresh.length >= 100) break; // cap each poll batch
          const file = await entry.getFile();
          const key = `${entry.name}:${file.size}:${file.lastModified}`;
          if (!watchSeen.current.has(key)) { watchSeen.current.add(key); fresh.push(file); }
        }
        if (alive && fresh.length) addFiles(fresh, watchName, true);
      } catch { if (alive) { setWatchName(""); say("Watched-folder access ended (permission or folder moved). Pick the folder again to resume."); } }
    };
    poll();
    const t = setInterval(poll, 6000);
    return () => { alive = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchName]);

  const addSamples = () => {
    let base = Math.max(0, ...lib.photos.map((p) => p.sort));
    const samples = [
      samplePhoto("Sample — coast light", ["#E8D9B8", "#D99A6C", "#8C5A3C"], base += 10),
      samplePhoto("Sample — morning hills", ["#DCE8D8", "#93B48C", "#4C7A4F"], base += 10),
      samplePhoto("Sample — dusk water", ["#F3E2D6", "#C98A7A", "#5C4A5E"], base += 10),
    ];
    setLib((l) => ({ ...l, photos: [...l.photos, ...samples] }));
    say("Three sample photos added so you can try rating, editing, and collections.");
  };

  /* ---------- export ---------- */
  const colorSpaceId = (color = expColor) => color === "Display P3" ? "display-p3" as const
    : color.startsWith("Adobe") ? "adobe-rgb" as const : "srgb" as const;
  const renderForExport = async (photo: Photo, st: ExportSettings,
    signal?: AbortSignal) => {
    // renderEdited bakes watermark / color-space matrix / upscale (incl.
    // native 4x, final-size-first) / size / output sharpening / format /
    // ICC itself; long edge caps the final delivered size.
    const format = st.format === "webp" && !webpOk ? "jpeg" : st.format;
    /* Retained RAW original: fetch it back through the locked photo
     * route and re-decode at native size, so export is not limited
     * to the 3000px working copy. Any failure falls back to the
     * working copy with a warning, never silently. */
    let source = photo, maxDim = 4000, nativeOriginal = false;
    const extraWarnings: string[] = [];
    const retainedPath = photo.originalPathname || photo.raw?.originalPathname;
    if (retainedPath && photo.raw && !photo.raw.placeholder) {
      try {
        setBusy(`Re-decoding original ${photo.raw.format} at native size…`);
        const res = await fetch(`/api/photo?path=${encodeURIComponent(retainedPath)}`,
          { signal });
        if (!res.ok) throw new Error("fetch");
        const buffer = await res.arrayBuffer();
        const rawMod: any = await import("@/lib/rawdecode");
        const constrained = constrainedDevice();
        const decoded = await rawMod.decodeRawNative(buffer, {
          longEdge: st.longEdge > 0 ? st.longEdge : 0, constrained,
        });
        if (constrained)
          extraWarnings.push(
            "On this device the retained RAW was re-decoded at half size " +
            "(4000px cap) to avoid running out of memory; export on a " +
            "computer for full native resolution.");
        source = { ...photo, src: decoded.dataUrl };
        maxDim = Math.max(decoded.width, decoded.height);
        nativeOriginal = true;
      } catch {
        extraWarnings.push(
          "The retained RAW original could not be re-decoded for this export, " +
          "so the working copy was exported instead.");
      }
    }
    const rendered = await renderEdited(source, maxDim, {
      watermarkText: st.watermark || undefined, colorSpace: colorSpaceId(st.color),
      upscale: st.upscale >= 4 ? 4 : st.upscale >= 2 ? 2 : 1,
      format, quality: st.quality / 100, longEdge: st.longEdge, signal,
      outputSharpen: st.sharpenTarget, outputSharpenAmount: st.sharpenAmount,
      nativeOriginal,
    });
    const { blob } = rendered;
    if (!blob || blob.size === 0)
      throw new Error("Export produced an empty file.");
    return { blob, warnings: [...extraWarnings, ...rendered.warnings] };
  };
  const exportWarningText = (warnings: string[]) => {
    const unique = [...new Set(warnings.filter(Boolean))];
    return unique.length
      ? ` Warning: ${unique[0]}${unique.length > 1 ? ` (+${unique.length - 1} more)` : ""}` : "";
  };
  const exportPhoto = async (photo: Photo) => {
    setBusy("Preparing your download\u2026");
    try {
      const { blob, warnings } = await renderForExport(photo, { ...currentExportSettings(),
        template: "{name}", watermark: "", upscale: 1, format: "jpeg", longEdge: 0 });
      downloadBlob(blob, (photo.name || "photo").replace(/[^\w-]+/g, "-") + "-edited.jpg");
      say("Edited photo downloaded. Your original is unchanged." + exportWarningText(warnings));
    } catch { say("That photo could not be exported. Try again."); }
    setBusy("");
  };
  /* Queue export in the background: settings are snapshotted, each photo
     downloads as it finishes, and Cancel stops the ones not yet started.
     Navigation stays usable the whole time. */
  const batchExport = () => {
    const set = workingSet; if (!set.length || exportRunningRef.current) return;
    const st = currentExportSettings();
    const collectionName = activeCollection?.name;
    const items: ExportQueueItem[] = set.map((photo) => ({
      id: uid(), photoId: photo.id, name: photo.name, status: "queued" as const }));
    exportCancelRef.current = false;
    const exportAbort = new AbortController();
    exportAbortRef.current = exportAbort;
    exportRunningRef.current = true;
    setExportQueue(items);
    const mark = (id: string, status: ExportQueueItem["status"]) =>
      setExportQueue((q) => q ? q.map((it) => it.id === id ? { ...it, status } : it) : q);
    void (async () => {
      let done = 0, failed = 0, cancelled = 0;
      const batchWarnings: string[] = [];
      const ext = st.format === "png" ? "png" : st.format === "webp" && webpOk ? "webp" : "jpg";
      /* More than one photo exports as a single ZIP download instead
       * of N browser downloads (which browsers throttle/block). */
      let zipEntries: { name: string; data: Uint8Array }[] = [];
      let zipBytes = 0, zipParts = 0;
      const useZip = set.length > 1;
      const zipBase = `${(collectionName || "darkroom-export").replace(/[^\w-]+/g, "-")}-${new Date().toISOString().slice(0, 10)}`;
      const flushZip = () => {
        if (!zipEntries.length) return;
        zipParts++;
        downloadBlob(buildZip(zipEntries),
          zipParts === 1 && set.length <= 200 ? `${zipBase}.zip`
            : `${zipBase}-part${zipParts}.zip`);
        zipEntries = []; zipBytes = 0;
      };
      for (let i = 0; i < set.length; i++) {
        const photo = set[i], item = items[i];
        if (exportCancelRef.current) { mark(item.id, "cancelled"); cancelled++; continue; }
        mark(item.id, "working");
        try {
          const { blob, warnings } = await renderForExport(photo, st,
            exportAbort.signal);
          batchWarnings.push(...warnings);
          const viaAudit = await auditCall(["formatExportName"], st.template || "{name}", {
            name: photo.name, date: photo.createdAt, seq: i + 1, rating: photo.rating,
            collection: collectionName, ext,
          });
          const name = typeof viaAudit === "string" && viaAudit ? viaAudit : (st.template || "{name}")
            .replaceAll("{name}", (photo.name || "photo").replace(/[^\w-]+/g, "-"))
            .replaceAll("{seq}", String(i + 1).padStart(3, "0"))
            .replaceAll("{date}", new Date(photo.createdAt).toISOString().slice(0, 10))
            .replaceAll("{rating}", String(photo.rating));
          const fileName = name.includes(".") ? name : `${name}.${ext}`;
          if (useZip) {
            const data = new Uint8Array(await blob.arrayBuffer());
            if (zipEntries.length >= 200 || zipBytes + data.length > 200_000_000)
              flushZip();
            zipEntries.push({ name: fileName, data });
            zipBytes += data.length;
          } else {
            downloadBlob(blob, fileName);
            await sleep(450);
          }
          mark(item.id, "done"); done++;
        } catch (err: any) {
          if (err?.name === "AbortError" || exportCancelRef.current) {
            mark(item.id, "cancelled"); cancelled++;
          } else { mark(item.id, "failed"); failed++; }
        }
      }
      if (useZip) flushZip();
      exportRunningRef.current = false;
      say((done === 0
        ? `Nothing exported. ${failed ? `${failed} failed` : "The export was cancelled"}; no download was created.`
        : cancelled
        ? `Export stopped. ${done} exported${zipParts ? ` in ${zipParts} ZIP download${zipParts === 1 ? "" : "s"}` : ""}, ${cancelled} cancelled${failed ? `, ${failed} failed` : ""}.`
        : `Exported ${done} of ${plural(set.length, "photo")}${zipParts ? ` in ${zipParts} ZIP download${zipParts === 1 ? "" : "s"}` : ""}${failed ? `, ${failed} failed` : ""}.`)
        + exportWarningText(batchWarnings));
    })();
  };
  useEffect(() => {
    if (!exportQueue?.length) return;
    if (exportQueue.some((it) => it.status === "queued" || it.status === "working")) return;
    const t = setTimeout(() => setExportQueue(null), 5000);
    return () => clearTimeout(t);
  }, [exportQueue]);
  const exportQueuePanel = exportQueue && (() => {
    const total = exportQueue.length;
    const finished = exportQueue.filter((it) => it.status === "done" || it.status === "failed" || it.status === "cancelled").length;
    const running = exportQueue.some((it) => it.status === "queued" || it.status === "working");
    return (
      <div className="export-queue" role="region" aria-label="Export queue">
        <div className="export-queue-head">
          <strong role="status">{running ? "Exporting" : "Export finished"}</strong>
          <span>{finished} / {total}</span>
          {running
            ? <button className="filter-btn" onClick={() => { exportCancelRef.current = true;
                exportAbortRef.current?.abort();
                say("Cancelling export, including the photo rendering now."); }}>Cancel export</button>
            : <button className="filter-btn" onClick={() => setExportQueue(null)}>Clear</button>}
        </div>
        <div className="export-queue-bar" role="progressbar" aria-valuenow={finished}
          aria-valuemin={0} aria-valuemax={total} aria-label="Export progress">
          <span style={{ width: (total ? finished / total * 100 : 0) + "%" }} />
        </div>
        <ul className="export-queue-list">
          {exportQueue.slice(Math.max(0, Math.min(finished - 5, total - 50)),
            Math.max(0, Math.min(finished - 5, total - 50)) + 50).map((it) => (
            <li key={it.id}><span className="grow">{it.name}</span>
              <span className={`export-status ${it.status}`}>{it.status}</span></li>
          ))}
        </ul>
        {total > 50 && <p className="hint-text">
          Showing 50 of {total} around the current photo.</p>}
      </div>
    );
  })();

  const toggleSelect = (id: string) =>
    setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const goModule = (m: Module) => {
    if (m === "develop" && !activePhoto) { say("Add a photo first, then open Edit."); return; }
    if (m === "print") setDeliverTab("export");
    if (m === "book") setDeliverTab("book");
    if (m === "slideshow") setDeliverTab("slideshow");
    setModule(m); setLeftOpen(false); setRightOpen(false); setMoreOpen(false);
  };
  const openDeliverExport = () => { setDeliverTab("export"); setModule("print");
    setLeftOpen(false); setRightOpen(false); setMoreOpen(false); };

  /* ---------- presets ---------- */
  const savePreset = (name: string, edits: Edits) => {
    const preset: Preset = { id: uid(), name: name.trim() || "Untitled preset", createdAt: Date.now(), settings: presetFromEdits(edits) };
    setLib((l) => ({ ...l, presets: [...l.presets, preset] }));
    say(`Preset “${preset.name}” saved.`);
  };
  const deletePreset = (id: string) => setLib((l) => ({ ...l, presets: l.presets.filter((x) => x.id !== id) }));
  const importPresets = (raw: any) => {
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.presets) ? raw.presets : [raw];
    const incoming = list.map((r: any, i: number) => normalizePreset(r, i)).filter(Boolean) as Preset[];
    if (!incoming.length) { say("That file did not contain any presets I could read."); return; }
    setLib((l) => ({ ...l, presets: [...l.presets, ...incoming.map((x) => ({ ...x, id: uid() }))] }));
    say(`${incoming.length} preset${incoming.length === 1 ? "" : "s"} imported.`);
  };
  const applyPresetTo = (ids: string[], preset: Preset) => {
    setLib((l) => ({ ...l, photos: l.photos.map((ph) => ids.includes(ph.id)
      ? { ...ph, edits: applyPreset(ph.edits, preset) } : ph) }));
    say(`Preset “${preset.name}” applied to ${ids.length} photo${ids.length === 1 ? "" : "s"}.`);
  };

  /* ---------- smart previews / catalog backup ---------- */
  const makeSmartPreviews = async (photos: Photo[]) => {
    if (!photos.length) return;
    setBusy("Building smart previews…"); let done = 0;
    for (const photo of photos) {
      try {
        const viaAudit = await auditCall(["createSmartPreview"], photo.src, 512, 0.8);
        let dataUrl = typeof viaAudit === "string" ? viaAudit : "";
        if (!dataUrl) {
          const img = await loadImage(photo.src);
          const scale = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
          const c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(img.naturalWidth * scale));
          c.height = Math.max(1, Math.round(img.naturalHeight * scale));
          c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
          dataUrl = c.toDataURL("image/jpeg", 0.8);
        }
        patchPhoto(photo.id, { smartPreview: dataUrl });
        done++;
      } catch { /* skip unreadable */ }
    }
    setBusy("");
    say(`Smart previews built for ${done} photo${done === 1 ? "" : "s"}.`);
  };
  const exportCatalog = async () => {
    const serialized = await auditCall(["serializeCatalog"], lib);
    const text = typeof serialized === "string" ? serialized : JSON.stringify(
      { app: "sabrina-lightroom", kind: "catalog-backup", version: 2,
        exportedAt: new Date().toISOString(), library: lib }, null, 2);
    const downloaded = downloadBlob(new Blob([text], { type: "application/json" }),
      `catalog-backup-${new Date().toISOString().slice(0, 10)}.json`);
    if (!downloaded) {
      say("The catalog backup could not be downloaded.");
      return false;
    }
    const meta = await auditCall(["makeBackupMeta"], lib, "Catalog backup", text.length);
    if (meta) setLib((l) => ({ ...l, backups: [...((l as any).backups || []), meta] }));
    say("Catalog backup downloaded (versioned JSON: collections, edits, presets, keywords, snapshots, history). Cloud-stored photo files are referenced, not embedded.");
    return true;
  };
  /* Catalog restore is destructive, so it is two-step: parse first and
   * show exactly what will replace what; only the explicit confirm
   * applies it, after downloading a backup of the current catalog and
   * keeping an on-device undo snapshot. Originals the backup does not
   * reference are preserved server-side, never silently deleted. */
  const [pendingRestore, setPendingRestore] = useState<null | {
    library: Library; warnings: string[]; version: string;
  }>(null);
  const [restoreUndo, setRestoreUndo] = useState<Library | null>(null);
  const restoreUndoCheckedRef = useRef("");
  useEffect(() => {
    if (phase !== "open" || guestDemo || !user) return;
    const key = idbKeyFor(user);
    if (restoreUndoCheckedRef.current === key) return;
    restoreUndoCheckedRef.current = key;
    void idbGet(`${key}:pre-restore`).then((saved) => {
      if (saved && (saved.photos?.length || saved.collections?.length))
        setRestoreUndo(normalizeLibrary(saved));
    });
  }, [phase, guestDemo, user]);
  const importCatalog = async (file: File) => {
    if (file.size > 32_000_000) {
      say("That catalog backup is too large to restore here (32 MB max). Nothing was changed.");
      return;
    }
    try {
      const text = await file.text();
      const parsed = await auditCall(["parseCatalog"], text);
      let library: Library, warnings: string[], version = "";
      if (parsed?.library) {
        const norm = normalizeLibraryWithReport(parsed.library);
        library = norm.library;
        warnings = [...new Set([...(parsed.warnings || []), ...norm.warnings])];
        version = String(parsed.version ?? "");
      } else {
        const raw = JSON.parse(text);
        const incoming = raw?.library || raw;
        if (!incoming || !Array.isArray(incoming.photos)) throw new Error("shape");
        const norm = normalizeLibraryWithReport(incoming);
        library = norm.library; warnings = norm.warnings;
      }
      // Strip foreign blob references client-side too: a backup from
      // another account must not point this catalog at their photos.
      const ownPrefix = !user || user.legacy ? null : `lightroom/users/${user.id}/`;
      const ownPath = (path: unknown): string | undefined => {
        if (typeof path !== "string" || !path.startsWith("lightroom/")) return undefined;
        if (ownPrefix) return path.startsWith(ownPrefix) ? path : undefined;
        return path.startsWith("lightroom/users/") ? undefined : path;
      };
      const sanitize = (ph: any) => ({
        ...ph,
        pathname: ownPath(ph.pathname),
        originalPathname: ownPath(ph.originalPathname),
        src: typeof ph.src === "string" && ph.src.startsWith("/api/photo?")
          ? (ownPath(decodeURIComponent(ph.src.split("path=")[1]?.split("&")[0] || ""))
              ? ph.src : "")
          : ph.src,
        raw: ph.raw && typeof ph.raw === "object"
          ? { ...ph.raw, originalPathname: ownPath(ph.raw.originalPathname) } : ph.raw,
      });
      library = { ...library,
        photos: library.photos.map(sanitize),
        trash: (library.trash || []).map(sanitize) };
      setPendingRestore({ library, warnings, version });
      say(`Backup read: ${library.photos.length} photos, ${library.collections.length} collections. `
        + `It would replace your current ${lib.photos.length} photos. Confirm in the sidebar to restore, or cancel. Nothing changed yet.`);
    } catch (err: any) {
      say(err?.message && err.message !== "shape" ? err.message
        : "That file could not be read as a catalog backup. Nothing was changed.");
    }
  };
  const confirmRestoreCatalog = async () => {
    if (!pendingRestore) return;
    const { library, warnings, version } = pendingRestore;
    setPendingRestore(null);
    const backedUp = await exportCatalog(); // backup of current catalog first
    if (!backedUp) {
      say("Restore stopped: the backup of your current catalog did not download, so nothing was replaced.");
      return;
    }
    const undo = lib;
    setRestoreUndo(undo);
    const undoSaved = await idbPut(undo, `${idbKeyFor(user)}:pre-restore`);
    preserveRemovedRef.current = true;
    setLib(library); setSelected(new Set()); setActiveId(null); setView("all");
    say(`Catalog restored${version ? ` (version ${version})` : ""}. `
      + "A backup of your previous catalog was downloaded, originals not in this backup were kept, "
      + (undoSaved ? "and Undo restore is in the sidebar."
          : "Undo restore is available until you reload (on-device snapshot failed).")
      + (warnings.length ? ` Adjustments: ${warnings.slice(0, 3).join(" ")}${warnings.length > 3 ? ` (+${warnings.length - 3} more)` : ""}` : ""));
    if (warnings.length)
      setSaveState(`Catalog imported with ${warnings.length} adjustment${warnings.length === 1 ? "" : "s"}`);
  };
  const undoRestoreCatalog = () => {
    if (!restoreUndo) return;
    preserveRemovedRef.current = true;
    setLib(restoreUndo); setRestoreUndo(null);
    void idbDelete(`${idbKeyFor(user)}:pre-restore`);
    setSelected(new Set()); setActiveId(null); setView("all");
    say("Restore undone. Your previous catalog is back; no originals were deleted.");
  };

  /* ---------- publish queue + cover crops (existing behaviour) ---------- */
  const coverFor = (targetType: "collection" | "section", targetId: string, targetName: string) =>
    lib.coverCrops.find((c) => c.targetType === targetType &&
      (targetId ? c.targetId === targetId : c.targetName.toLowerCase() === targetName.toLowerCase())) || null;
  const saveCoverCrop = (crop: CoverCrop) =>
    setLib((l) => ({ ...l, coverCrops: [...l.coverCrops.filter((c) =>
      !(c.targetType === crop.targetType && (crop.targetId ? c.targetId === crop.targetId
        : c.targetName.toLowerCase() === crop.targetName.toLowerCase()))), crop] }));
  const queuePhotos = (photos: Photo[], sectionId: string, sectionTitle: string) => {
    if (!photos.length || !sectionTitle.trim()) return;
    const ready = Boolean(publishInfo?.configured && sectionId);
    const items: QueueItem[] = photos.map((ph) => ({
      id: uid(), photoId: ph.id, photoName: ph.name, sectionId, sectionTitle: sectionTitle.trim(),
      status: ready ? "queued" : "waiting-setup",
      message: ready ? "Ready. Tap Process queue to publish."
        : "Waiting. It will publish once your portfolio is reachable.",
      createdAt: Date.now(), updatedAt: Date.now(),
    }));
    setLib((l) => ({ ...l, publishQueue: [...l.publishQueue, ...items] }));
    say(ready ? `${items.length} photo${items.length === 1 ? "" : "s"} queued for ${sectionTitle}.`
      : `${items.length} photo${items.length === 1 ? "" : "s"} queued for ${sectionTitle}. They will wait here until publishing works — nothing goes public yet.`);
  };
  const setQueueItem = (id: string, patch: Partial<QueueItem>) =>
    setLib((l) => ({ ...l, publishQueue: l.publishQueue.map((q) => q.id === id ? { ...q, ...patch, updatedAt: Date.now() } : q) }));
  const processQueue = async () => {
    if (!publishInfo?.configured) { say("Could not reach your portfolio. Your queue is stored here and nothing has gone public."); return; }
    const pending = lib.publishQueue.filter((q) => q.status === "queued" || q.status === "waiting-setup" || q.status === "failed");
    if (!pending.length) { say("Nothing waiting in the publish queue."); return; }
    setBusy("Publishing queue…");
    let done = 0, failed = 0;
    for (const item of pending) {
      const photo = lib.photos.find((ph) => ph.id === item.photoId);
      const section = item.sectionId === "pool" ? { id: "pool", title: "Pool (private)" }
        : publishInfo.sections.find((sec) => sec.id === item.sectionId)
        || publishInfo.sections.find((sec) => sec.title.toLowerCase() === item.sectionTitle.toLowerCase());
      if (!photo) { setQueueItem(item.id, { status: "failed", message: "This photo is no longer in Darkroom." }); failed++; continue; }
      if (!section) { setQueueItem(item.id, { status: "waiting-setup", message: `No portfolio section called “${item.sectionTitle}” yet.` }); failed++; continue; }
      setQueueItem(item.id, { status: "publishing", sectionId: section.id, sectionTitle: section.title, message: "Publishing…" });
      try {
        const { dataUrl, warnings: publishWarnings } = await renderEdited(photo, 2400);
        const cover = coverFor("section", section.id, section.title);
        const r = await fetch("/api/publish", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sectionId: section.id,
            /* Stable per queue item: retries replay, never duplicate. */
            idempotencyKey: `queue:${item.id}`,
            photos: [{ name: photo.name, caption: photo.caption || photo.name, dataUrl }],
            coverCrop: cover ? { focalX: cover.focalX, focalY: cover.focalY, zoom: cover.zoom } : undefined }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "Publishing failed.");
        setQueueItem(item.id, { status: "published", sectionId: section.id, sectionTitle: section.title,
          message: (cover ? (d.coverSynced ? "Published, and the section cover crop synced." : "Published. The cover crop could not sync this time.")
            : "Published to your portfolio.") + exportWarningText(publishWarnings) });
        if (cover && d.coverSynced) saveCoverCrop({ ...cover, targetId: section.id, targetName: section.title, syncState: "synced", updatedAt: Date.now() });
        done++;
      } catch (err: any) {
        setQueueItem(item.id, { status: "failed", message: err?.message || "Publishing failed. Tap Process queue to retry." }); failed++;
      }
    }
    setBusy("");
    say(done ? `${done} published${failed ? `, ${failed} still waiting or failed — see the queue` : ""}. Your private originals stay here.`
      : "Nothing published. See the queue for what each photo is waiting on.");
  };
  const syncSectionCover = async (cover: CoverCrop) => {
    const section = publishInfo?.sections.find((sec) => sec.id === cover.targetId)
      || publishInfo?.sections.find((sec) => sec.title.toLowerCase() === cover.targetName.toLowerCase());
    if (!publishInfo?.configured || !section) {
      saveCoverCrop({ ...cover, syncState: "waiting-setup", updatedAt: Date.now() });
      say("Cover crop stored here. It will sync when your portfolio is reachable.");
      return;
    }
    try {
      const r = await fetch("/api/publish", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sectionId: section.id, photos: [], coverCrop: { focalX: cover.focalX, focalY: cover.focalY, zoom: cover.zoom } }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.coverSynced) throw new Error(d.error || "Cover crop did not sync.");
      saveCoverCrop({ ...cover, targetId: section.id, targetName: section.title, syncState: "synced", updatedAt: Date.now() });
      say(`Cover crop synced to ${section.title} on your portfolio.`);
    } catch (err: any) { say(err?.message || "Cover crop did not sync. It is still stored here."); }
  };
  const publishPanelFor = (candidates: Photo[], label: string, compact = false) =>
    user && !user.isOwner ? (
      <p className="hint-text">Publishing to the portfolio is only available on the owner account.
        Your photos stay in your own library.</p>
    ) : (
    <PublishQueuePanel candidates={candidates} candidateLabel={label}
      queue={compact && candidates[0] ? lib.publishQueue.filter((q) => q.photoId === candidates[0].id) : lib.publishQueue}
      publishInfo={publishInfo} mode={mode} busy={busy} photos={lib.photos}
      coverFor={coverFor} onSaveCover={saveCoverCrop} onQueue={queuePhotos}
      onProcess={processQueue} onSyncCover={syncSectionCover}
      onRemove={(id) => setLib((l) => ({ ...l, publishQueue: l.publishQueue.filter((q) => q.id !== id) }))}
      onClearPublished={() => setLib((l) => ({ ...l, publishQueue: l.publishQueue.filter((q) => q.status !== "published") }))}
      say={say} compact={compact} />
  );

  /* ---------- snapshots / history / enhance (shared by panels) ---------- */
  const restoreEdits = (photo: Photo, edits: any, label: string, historyIndex?: number) => {
    if (pendingHistory.current?.id === photo.id) {
      clearTimeout(pendingHistory.current.timer); pendingHistory.current = null;
    }
    historySuppress.current = { id: photo.id, key: JSON.stringify(normalizeEdits(edits)) };
    historySeen.current[photo.id] = JSON.stringify(normalizeEdits(edits));
    patchPhoto(photo.id, { edits: normalizeEdits(JSON.parse(JSON.stringify(edits))),
      ...(historyIndex !== undefined ? { historyIndex } : {}) });
    say(label);
  };
  /* Undo/redo walk the history entries. The floor is the "Copied
     settings" entry on a virtual copy (index 0); on other photos undo
     can step back past the first entry to the unedited original (-1). */
  const historyFloor = (photo: Photo) => (px(photo).virtualCopyOf ? 0 : -1);
  const undoStep = (photo: Photo) => {
    flushHistory();
    const hist: any[] = Array.isArray(px(photo).history) ? px(photo).history : [];
    const idx = Math.min(hist.length - 1, px(photo).historyIndex ?? hist.length - 1);
    if (idx <= historyFloor(photo)) {
      say(px(photo).virtualCopyOf
        ? "Copied settings is where this virtual copy starts — undo stops there."
        : "Nothing to undo.");
      return;
    }
    const target = idx - 1;
    if (target < 0) restoreEdits(photo, defaultEdits(), "Back to the unedited original.", -1);
    else restoreEdits(photo, hist[target].edits, `Undid to: ${hist[target].label || "Edit"}`, target);
  };
  const redoStep = (photo: Photo) => {
    flushHistory();
    const hist: any[] = Array.isArray(px(photo).history) ? px(photo).history : [];
    const idx = Math.min(hist.length - 1, px(photo).historyIndex ?? hist.length - 1);
    if (idx >= hist.length - 1) { say("Nothing to redo."); return; }
    const target = idx + 1;
    restoreEdits(photo, hist[target].edits, `Redid: ${hist[target].label || "Edit"}`, target);
  };
  const snapshotsHistory = (photo: Photo) => {
    const snaps: any[] = Array.isArray(px(photo).snapshots) ? px(photo).snapshots : [];
    const hist: any[] = Array.isArray(px(photo).history) ? px(photo).history : [];
    return (
      <>
        <div className="side-label"><span>Snapshots</span></div>
        <div className="new-collection">
          <input value={snapshotName} onChange={(e) => setSnapshotName(e.target.value)}
            placeholder="Snapshot name" aria-label="Snapshot name"
            onKeyDown={(e) => e.key === "Enter" && createSnapshot(photo)} />
          <button className="btn small" onClick={() => createSnapshot(photo)}><I d={icon.plus} size={14} /> Save</button>
        </div>
        {snaps.length === 0
          ? <p className="side-note">No snapshots yet. Save the current edit stack under a name, then restore it any time.</p>
          : [...snaps].reverse().map((s) => (
            <div key={s.id} className="side-item" style={{ cursor: "default" }}>
              <I d={icon.camera} size={15} />
              <span className="grow" title={fmtDate(s.createdAt || s.time)}>{s.name}</span>
              <button className="mini-link" onClick={() => { nextHistoryLabel = `Snapshot “${s.name}” restored`;
                historySuppress.current = null;
                historySeen.current[photo.id] = JSON.stringify(normalizeEdits(photo.edits));
                patchPhoto(photo.id, { edits: normalizeEdits(JSON.parse(JSON.stringify(s.edits))) });
                say(`Snapshot “${s.name}” restored.`); }}>Restore</button>
              <button className="mini-btn" aria-label={`Delete snapshot ${s.name}`}
                onClick={() => patchPhoto(photo.id, { snapshots: snaps.filter((x) => x.id !== s.id) })}>
                <I d={icon.trash} size={13} /></button>
            </div>
          ))}
        <div className="side-label"><span>History</span></div>
        {hist.length === 0
          ? <p className="side-note">Edit steps appear here as you work. Tap a step to go back to it.</p>
          : [...hist].map((h, i) => ({ h, i })).reverse().slice(0, 30).map(({ h, i }) => {
            const curIdx = Math.min(hist.length - 1, px(photo).historyIndex ?? hist.length - 1);
            return (
            <button key={h.id} className={`side-item ${i === curIdx ? "active" : ""}`}
              aria-current={i === curIdx ? "true" : undefined}
              style={i > curIdx ? { opacity: 0.55 } : undefined}
              onClick={() => restoreEdits(photo, h.edits,
                i === 0 && px(photo).virtualCopyOf ? "Back to the copied settings."
                : `Back to: ${h.label || "Edit"}`, i)}>
              <I d={icon.history} size={15} />
              <span className="grow">{h.label || "Edit"}</span>
              <span className="count">{new Date(h.at || h.time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
            </button> );
          })}
        {hist.length > 0 && (() => {
          const curIdx = Math.min(hist.length - 1, px(photo).historyIndex ?? hist.length - 1);
          const canUndo = curIdx > historyFloor(photo);
          const canRedo = curIdx < hist.length - 1;
          return (
            <div className="row" style={{ gap: 8 }}>
              <button className="side-item grow" disabled={!canUndo} onClick={() => undoStep(photo)}
                title="Undo one step (Ctrl+Z)">
                <I d={icon.undo} size={15} /><span className="grow">Undo</span></button>
              <button className="side-item grow" disabled={!canRedo} onClick={() => redoStep(photo)}
                title="Redo one step (Ctrl+Shift+Z)">
                <I d={icon.undo} size={15} /><span className="grow">Redo</span></button>
            </div> );
        })()}
      </>
    );
  };
  const createSnapshot = (photo: Photo) => {
    const snaps: any[] = Array.isArray(px(photo).snapshots) ? px(photo).snapshots : [];
    const name = snapshotName.trim() || `Snapshot ${snaps.length + 1}`;
    patchPhoto(photo.id, { snapshots: [...snaps,
      { id: uid(), name, createdAt: Date.now(), time: Date.now(), edits: JSON.parse(JSON.stringify(normalizeEdits(photo.edits))) }] });
    setSnapshotName(""); say(`Snapshot “${name}” saved with this photo.`);
  };

  /* Enhance + profile selects, shown in Edit's right panel. Smart masks
     live in the single Masking section in the Editor.
     Values are stored on the photo (defensively) and mirrored into the real
     edit stack (detail/masks/heal) so preview and export actually change. */
  const enhancePanel = (photo: Photo) => {
    const e = normalizeEdits(photo.edits);
    const enh = e.enhance;
    const setEnh = (patch: Partial<typeof enh>) =>
      patchPhoto(photo.id, { edits: { ...e, enhance: { ...enh, ...patch } } });
    const enhChanged = JSON.stringify(enh) !== JSON.stringify(defaultEdits().enhance);
    return (
      <>
        <Section title="Enhance" defaultOpen={false} changed={enhChanged}
          onReset={() => setEnh({ ...defaultEdits().enhance })}>
          <Range label="Denoise" value={enh.denoise} min={0} max={100} fmt={(v) => String(v)}
            onChange={(v) => setEnh({ denoise: v })} />
          <Range label="Sharpen" value={enh.enhanceSharpen} min={0} max={100} fmt={(v) => String(v)}
            onChange={(v) => setEnh({ enhanceSharpen: v })} />
          <div className="chip-row" style={{ margin: "8px 0" }}>
            {([1, 2] as const).map((f) => (
              <button key={f} className={`aspect-btn ${enh.upscale === f ? "on" : ""}`}
                aria-pressed={enh.upscale === f}
                onClick={() => { setEnh({ upscale: f }); setExpUpscale(f); }}>Upscale {f}×</button>
            ))}
            <button className="aspect-btn" onClick={() => openDeliverExport()}>
              <I d={icon.download} size={13} /> Batch export…</button>
          </div>
          <button className={`check-row ${enh.contentAware ? "on" : ""}`} aria-pressed={enh.contentAware}
            onClick={() => setEnh({ contentAware: !enh.contentAware })}>
            <span className="box">{enh.contentAware && <I d={icon.check} size={13} />}</span>
            Content-aware heal
            <span className="hint">{enh.contentAware ? "On" : "Off"}</span>
          </button>
          {enh.contentAware && <Range label="Fill strength" value={enh.contentAwareStrength} min={0} max={100}
            fmt={(v) => String(v)} onChange={(v) => setEnh({ contentAwareStrength: v })} />}
        </Section>
        <Section title="Profiles" defaultOpen={false}>
          <div className="field"><label htmlFor="lens-profile">Lens profile</label>
            <select id="lens-profile" value={px(photo).lensProfileId || "none"}
              onChange={(ev) => {
                const prof = LENS_PROFILES.find((x) => x.id === ev.target.value);
                patchPhoto(photo.id, { lensProfileId: ev.target.value,
                  edits: applyLensProfile(e, ev.target.value) });
                say(prof ? `${prof.name}: ${prof.note}` : "Lens profile applied.");
              }}>
              {LENS_PROFILES.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select></div>
          <div className="field"><label htmlFor="camera-profile-apply">Camera profile</label>
            <select id="camera-profile-apply" defaultValue=""
              onChange={(ev) => {
                const prof = CAMERA_PROFILES.find((x) => x.id === ev.target.value);
                if (!prof) return;
                patchPhoto(photo.id, { cameraProfileId: prof.id,
                  edits: applyCameraProfile(e, prof.id) });
                say(`${prof.name}: ${prof.note} Masks, healing and crop stayed with this photo.`);
                ev.target.value = "";
              }}>
              <option value="">Apply camera profile…</option>
              {CAMERA_PROFILES.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select></div>
          <div className="field"><label htmlFor="calibration-preset">Calibration preset</label>
            <select id="calibration-preset" defaultValue=""
              onChange={(ev) => {
                const prof = CALIBRATION_PRESETS.find((x) => x.id === ev.target.value);
                if (!prof) return;
                patchPhoto(photo.id, { calibrationPresetId: prof.id,
                  edits: applyCalibrationPreset(e, prof.id) });
                say(`${prof.name}: ${prof.note}`);
                ev.target.value = "";
              }}>
              <option value="">Apply calibration preset…</option>
              {CALIBRATION_PRESETS.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select></div>
        </Section>
      </>
    );
  };

  /* ---------- login / setup screens ---------- */
  if (!viewportReady || phase === "loading") return (
    <div className="login-wrap"><div className="login-card">
      <div className="login-mark"><LogoMark size={52} /></div><h1>Darkroom</h1>
      <p role="status">Opening…</p></div></div>);
  if (phase === "load-error") return (
    <div className="login-wrap"><div className="login-card">
      <div className="login-mark"><LogoMark size={52} /></div><h1>Darkroom</h1>
      <div className="setup-note" role="alert">{loadError
        || "Your catalog could not be loaded. Nothing was changed."}</div>
      <p className="hint-text">Darkroom will not open a separate on-device copy while your cloud catalog is unreachable, so your edits cannot split into two catalogs.</p>
      <button type="button" className="btn block" style={{ marginTop: 12 }}
        onClick={() => { setPhase("loading"); if (user) void openLibrary(user); else window.location.reload(); }}>
        Try again</button>
    </div></div>
  );
  if (phase === "setup") return (
    <div className="login-wrap"><div className="login-card">
      <div className="login-mark"><LogoMark size={52} /></div><h1>Darkroom</h1>
      <p>Your private darkroom.</p>
      <div className="login-theme">{themeToggle}</div>
      {authNotice && <div className="setup-note" role="status">{authNotice}</div>}
      <div className="setup-note">Not set up yet. Connect the Darkroom database in site settings, then redeploy.</div>
      <button type="button" className="btn ghost block" onClick={startGuestDemo} style={{ marginTop: 12 }}>
        <I d={icon.image} /> Try with sample photos</button>
    </div></div>
  );
  if (phase === "locked") return (<>
    <div className="login-wrap"><form className="login-card" onSubmit={login}>
      <div className="login-mark"><LogoMark size={52} /></div><h1>Darkroom</h1>
      <p>{authMode === "signup"
          ? signupMode === "allowlist"
            ? "New accounts are invite-only. Create yours with the email address you were invited with; your library is yours alone."
            : "Create your own Darkroom account. Your library is yours alone."
        : authMode === "claim" ? "Claim your existing library as the owner account."
        : authMode === "legacy" ? "Open Darkroom with its current password."
        : authMode === "forgot" ? "Email yourself a password reset link."
        : authMode === "reset" ? "Choose a new password for your Darkroom account."
        : signupMode === "closed"
          ? "Log in to your Darkroom account. New accounts are closed right now."
          : "Log in to your Darkroom account."}</p>
      <div className="login-theme">{themeToggle}</div>
      <div className="auth-tabs" role="tablist" aria-label="Account" onKeyDown={tabListKeys}>
        {([["login", "Log in"],
          ...(signupMode !== "closed" ? [["signup", "Create account"]] as const : [])] as const).map(([m, label]) => (
          <button key={m} id={`auth-tab-${m}`} type="button" role="tab"
            aria-selected={authMode === m} aria-controls="auth-panel"
            tabIndex={authMode === m ? 0 : -1}
            className={authMode === m ? "on" : ""}
            onClick={() => { setAuthMode(m); setLoginError(""); }}>{label}</button>
        ))}
        {claimAvailable && (
          <button id="auth-tab-claim" type="button" role="tab"
            aria-selected={authMode === "claim"} aria-controls="auth-panel"
            tabIndex={authMode === "claim" ? 0 : -1}
            className={authMode === "claim" ? "on" : ""}
            onClick={() => { setAuthMode("claim"); setLoginError(""); }}>Claim owner library</button>
        )}
      </div>
      <div id="auth-panel" role="tabpanel"
        aria-labelledby={`auth-tab-${authMode === "claim" || authMode === "signup" ? authMode : "login"}`}>
      {localPreview && authMode === "legacy" &&
        <div className="setup-note">Local preview — no password set on this computer.</div>}
      {authNotice && <div className="setup-note" role="status">{authNotice}</div>}
      {loginError && <div className="error-note" role="alert">{loginError}</div>}
      {authMode === "claim" && (
        <p className="hint-text" style={{ marginTop: 0 }}>
          Your existing photos and edits move to this account. After claiming,
          the old shared password stops working and you log in with your email.</p>
      )}
      {authMode !== "legacy" && authMode !== "reset" && (
        <div className="field"><label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="email" required value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoFocus /></div>
      )}
      {!(localPreview && authMode === "legacy") && authMode !== "forgot" && (
        <div className="field"><label htmlFor="pw">
          {authMode === "signup" || authMode === "reset" ? "New password (8+ characters)"
            : authMode === "claim" ? "New account password (8+ characters)" : "Password"}</label>
          <input id="pw" type="password"
            autoComplete={authMode === "login" || authMode === "legacy" ? "current-password" : "new-password"}
            required value={password} onChange={(e) => setPassword(e.target.value)}
            placeholder="Password" autoFocus={authMode === "legacy" || authMode === "reset"} /></div>
      )}
      {authMode === "claim" && (
        <div className="field"><label htmlFor="legacy-pw">Current Darkroom password</label>
          <input id="legacy-pw" type="password" autoComplete="current-password" required
            value={legacyPw} onChange={(e) => setLegacyPw(e.target.value)}
            placeholder="The password you use today" /></div>
      )}
      <button className="btn block" type="submit"><I d={icon.lock} />
        {authMode === "signup" ? "Create account"
          : authMode === "claim" ? "Claim my library"
          : authMode === "forgot" ? "Email me a reset link"
          : authMode === "reset" ? "Set new password"
          : localPreview && authMode === "legacy" ? "Open local preview" : "Open Darkroom"}</button>
      {authMode === "login" && (passwordResetAvailable ? (
        <button type="button" className="mini-link auth-alt"
          onClick={() => { setAuthMode("forgot"); setLoginError(""); setAuthNotice(""); }}>
          Forgot your password?</button>
      ) : (
        <p className="hint-text" style={{ textAlign: "center", marginTop: 8 }}>
          Password reset by email is not set up on this Darkroom yet.</p>
      ))}
      {(authMode === "forgot" || authMode === "reset") && (
        <button type="button" className="mini-link auth-alt"
          onClick={() => { setAuthMode("login"); setLoginError("");
            if (authMode === "reset") { setResetToken(""); resetTokenRef.current = ""; } }}>
          Back to log in</button>
      )}
      <button type="button" className="btn ghost block" onClick={startGuestDemo} style={{ marginTop: 10 }}>
        <I d={icon.image} /> Try with sample photos</button>
      <p className="hint-text" style={{ textAlign: "center", marginTop: 8 }}>Demo only — no account, nothing saved.</p>
      <button type="button" className="mini-link auth-alt" onClick={() => setTourOpen(true)}>
        See how Darkroom works</button>
      {(claimAvailable || localPreview) && authMode !== "legacy"
        && authMode !== "forgot" && authMode !== "reset" && (
        <button type="button" className="mini-link auth-alt"
          onClick={() => { setAuthMode("legacy"); setLoginError(""); }}>
          Use the current Darkroom password instead</button>
      )}
      {authMode === "legacy" && (
        <button type="button" className="mini-link auth-alt"
          onClick={() => { setAuthMode("login"); setLoginError(""); }}>
          Log in with an account instead</button>
      )}
      </div>
    </form></div>
    {tourOpen && <Walkthrough onClose={closeTour} onTrySample={startGuestDemo} />}
  </>);

  const sideItem = (v: View, label: string, ic: string) => (
    <button key={v} aria-current={view === v && !folderFilter ? "true" : undefined}
      className={`side-item ${view === v && !folderFilter ? "active" : ""} ${dropTarget === v ? "drop-over" : ""}`}
      onClick={() => { setView(v); setFolderFilter(null); setSelected(new Set()); clearPhotoFilters(); }}
      onDragOver={(e) => { if (dragId) { e.preventDefault(); setDropTarget(v); } }}
      onDragLeave={() => setDropTarget(null)}
      onDrop={(e) => {
        e.preventDefault(); setDropTarget(null); if (!dragId) return;
        const ids = selected.has(dragId) && selected.size > 1 ? selectedIds : [dragId];
        if (v === "pool") unassign(ids);
        else if (v !== "all" && v !== "picks" && v !== "rejects") addToCollection(ids, v);
        setDragId(null);
      }}>
      <I d={ic} size={16} /><span className="grow">{label}</span><span className="count">{countFor(v)}</span>
    </button>
  );

  const collectionsBlock = (withManage: boolean) => (
    <>
      <div className="side-label"><span>Collections</span>
        {activeCollection && <span className="count">{countFor(activeCollection.id)}</span>}</div>
      {collections.length === 0 && <p className="side-note">No collections yet. Make one below, then drag photos onto it.</p>}
      {collections.map((c) => renaming === c.id && withManage ? (
        <div key={c.id} className="side-item active">
          <input className="rename-input" value={renameText} autoFocus aria-label="Collection name"
            onChange={(e) => setRenameText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && renameText.trim()) {
                patchCollection(c.id, { name: renameText.trim() }); setRenaming(null);
              } if (e.key === "Escape") setRenaming(null);
            }} />
          <button className="mini-btn" aria-label="Save name" onClick={() => {
            if (renameText.trim()) patchCollection(c.id, { name: renameText.trim() });
            setRenaming(null);
          }}><I d={icon.check} size={15} /></button>
        </div>
      ) : (
        <div key={c.id} className={`side-item-row ${dropTarget === c.id ? "drop-over" : ""}`}
          onDragOver={(e) => { if (dragId) { e.preventDefault(); setDropTarget(c.id); } }}
          onDragLeave={() => setDropTarget(null)}
          onDrop={(e) => {
            e.preventDefault(); setDropTarget(null); if (!dragId) return;
            addToCollection(selected.has(dragId) && selected.size > 1 ? selectedIds : [dragId], c.id);
            setDragId(null);
          }}>
          <button className={`side-item ${view === c.id && !folderFilter ? "active" : ""}`}
            aria-current={view === c.id && !folderFilter ? "true" : undefined}
            onClick={() => { setView(c.id); setFolderFilter(null); setSelected(new Set()); clearPhotoFilters(); }}>
            <I d={icon.layers} size={16} /><span className="grow" title={c.name}>{c.name}</span>
            
            <span className="count">{countFor(c.id)}</span>
          </button>
          {withManage && <>
            <button className="mini-btn" aria-label={`Rename ${c.name}`} title="Rename"
              onClick={() => { setRenaming(c.id); setRenameText(c.name); }}><I d={icon.pencil} size={13} /></button>
            <button className="mini-btn" title="Delete collection"
              aria-label={deleteArmed(`collection:${c.id}`, [c.id])
                ? `Confirm delete collection ${c.name}` : `Delete ${c.name}`}
              onClick={() => { if (deleteArmed(`collection:${c.id}`, [c.id])) deleteCollection(c.id);
                else armDelete(`collection:${c.id}`, [c.id],
                  `Tap the bin again to delete “${c.name}”. Photos are not deleted.`); }}>
              <I d={icon.trash} size={13} /></button>
          </>}
        </div>
      ))}
      {withManage && (
        <div className="new-collection">
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New collection"
            aria-label="New collection name" onKeyDown={(e) => e.key === "Enter" && createCollection()} />
          <button className="btn small" onClick={createCollection} disabled={!newName.trim()}><I d={icon.plus} size={14} /> Add</button>
        </div>
      )}
    </>
  );

  const importBlock = (
    <>
      <div className="side-label"><span>Import</span></div>
      <button className="side-item" onClick={() => fileRef.current?.click()} disabled={Boolean(busy)}>
        <I d={icon.upload} size={15} /><span className="grow">{busy || "Import photos"}</span></button>
      <button className="side-item" onClick={() => cameraRef.current?.click()}>
        <I d={icon.camera} size={15} /><span className="grow">Camera capture</span></button>
      <button className="side-item" onClick={watchFolder}>
        <I d={icon.folder} size={15} /><span className="grow">{watchName ? `Watching: ${watchName}` : "Watch a folder…"}</span></button>
      {watchName && <button className="side-item" onClick={() => { watchHandle.current = null; setWatchName(""); say("Stopped watching that folder."); }}>
        <I d={icon.x} size={15} /><span className="grow">Stop watching</span></button>}
      <div className="side-label"><span>Backup</span></div>
      <button className="side-item" onClick={exportCatalog}>
        <I d={icon.download} size={15} /><span className="grow">Back up catalog (JSON)</span></button>
      <button className="side-item" onClick={() => catalogRef.current?.click()}>
        <I d={icon.upload} size={15} /><span className="grow">Restore catalog…</span></button>
      {pendingRestore && (
        <div className="side-note" role="alert" style={{ border: "1px solid var(--copper)", borderRadius: 10, padding: 10 }}>
          <strong>Replace your catalog?</strong>
          <p style={{ margin: "6px 0" }}>
            Backup: {pendingRestore.library.photos.length} photos, {pendingRestore.library.collections.length} collections.
            Current: {lib.photos.length} photos, {lib.collections.length} collections.
            Your current catalog is backed up (download) first, originals not in the backup are kept, and you can undo.
          </p>
          <div className="row">
            <button className="btn small" onClick={confirmRestoreCatalog}>Restore and replace</button>
            <button className="btn ghost small" onClick={() => { setPendingRestore(null); say("Restore cancelled. Nothing changed."); }}>Cancel</button>
          </div>
        </div>)}
      {restoreUndo && (<>
        <button className="side-item" onClick={undoRestoreCatalog}>
          <I d={icon.check} size={15} /><span className="grow">Undo catalog restore</span></button>
        <button className="side-item" onClick={() => {
          setRestoreUndo(null);
          void idbDelete(`${idbKeyFor(user)}:pre-restore`);
          say("Pre-restore undo snapshot discarded.");
        }}>
          <I d={icon.x} size={15} /><span className="grow">Discard undo snapshot</span></button>
      </>)}
      <div className="side-label"><span>Trash{(lib.trash || []).length ? ` (${(lib.trash || []).length})` : ""}</span></div>
      {(lib.trash || []).length === 0
        ? <p className="side-note">Deleted photos wait here with their originals until you delete them forever.</p>
        : <>
            {(lib.trash || []).slice(-20).reverse().map((ph) => (
              <div key={ph.id} className="side-item" style={{ cursor: "default" }}>
                <span className="grow" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ph.name}</span>
                <button className="mini-link" onClick={() => restoreFromTrash([ph.id])}>Restore</button>
                <button className="mini-link" aria-label={`Permanently delete ${ph.name}`}
                  onClick={() => deleteArmed(`trash:${ph.id}`, [ph.id])
                    ? deleteFromTrashForever([ph.id])
                    : armDelete(`trash:${ph.id}`, [ph.id],
                      `Tap Delete forever again to permanently delete "${ph.name}" and its stored original.`)}>
                  {deleteArmed(`trash:${ph.id}`, [ph.id]) ? "Tap again" : "Delete forever"}</button>
              </div>))}
            {(lib.trash || []).length > 1 && (
              <div className="row" style={{ padding: "4px 8px" }}>
                <button className="btn ghost small" onClick={() => restoreFromTrash((lib.trash || []).map((ph) => ph.id))}>Restore all</button>
                <button className="btn ghost small"
                  onClick={() => {
                    const ids = (lib.trash || []).map((ph) => ph.id);
                    if (deleteArmed("trash:all", ids)) deleteFromTrashForever(ids);
                    else armDelete("trash:all", ids,
                      `Tap Empty trash again to permanently delete ${ids.length} photos and their stored originals.`);
                  }}>{deleteArmed("trash:all", (lib.trash || []).map((ph) => ph.id)) ? "Tap again to empty" : "Empty trash"}</button>
              </div>)}
          </>}
      <button className="side-item" onClick={() => makeSmartPreviews(workingSet)}>
        <I d={icon.sparkle} size={15} /><span className="grow">Build smart previews{selectedIds.length ? ` (${selectedIds.length})` : ""}</span></button>
      <p className="side-note">{online
        ? "Smart previews are small copies stored with the catalog so the grid still works offline."
        : "You are offline — showing smart previews where they exist. Edits keep saving locally and sync when you reconnect."}</p>
    </>
  );

  const leftPanel = () => {
    if (module === "library") return (
      <>
        <div className="side-label"><span>Catalog</span></div>
        {sideItem("all", "All Photographs", icon.image)}
        {sideItem("pool", "Unassigned", icon.inbox)}
        {sideItem("picks", "Picks", icon.flag)}
        {sideItem("rejects", "Rejected", icon.x)}
        <div className="side-label"><span>Folders</span></div>
        {folders.length === 0
          ? <p className="side-note">Folders appear when you import from a watched folder or a folder upload.</p>
          : folders.map(([name, count]) => (
            <button key={name} className={`side-item ${folderFilter === name ? "active" : ""}`}
              onClick={() => { setFolderFilter(folderFilter === name ? null : name); setView("all"); clearPhotoFilters(); }}>
              <I d={icon.folder} size={15} /><span className="grow">{name}</span>
              <span className="count">{count}</span></button>
          ))}
        {collectionsBlock(true)}
        {importBlock}
        {mode === "device" && <p className="side-note" style={{ marginTop: 14 }}>
          On this device only.</p>}
      </>
    );
    if (module === "map") {
      const withGps = lib.photos.filter((p) => gpsOf(p)).length;
      return (
        <>
          <div className="side-label"><span>Map</span></div>
          <div className="side-item" style={{ cursor: "default" }}><I d={icon.pin} size={15} />
            <span className="grow">With GPS</span><span className="count">{withGps}</span></div>
          <div className="side-item" style={{ cursor: "default" }}><I d={icon.image} size={15} />
            <span className="grow">No location yet</span><span className="count">{lib.photos.length - withGps}</span></div>
          {collectionsBlock(false)}
        </>
      );
    }
    if (module === "book") return (
      <>
        <div className="side-label"><span>Book Settings</span></div>
        <div className="field"><label htmlFor="book-title">Book title</label>
          <input id="book-title" value={bookTitle} onChange={(e) => setBookTitle(e.target.value)} /></div>
        <div className="field"><label htmlFor="book-size">Size</label>
          <select id="book-size" value={bookPaper} onChange={(e) => setBookPaper(e.target.value)}>
            {Object.entries(PAPER).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select></div>
        <div className="side-label"><span>Layout</span></div>
        {[1, 2, 4].map((n) => (
          <button key={n} aria-pressed={bookPerPage === n} className={`side-item ${bookPerPage === n ? "active" : ""}`} onClick={() => setBookPerPage(n)}>
            <I d={icon.book} size={15} /><span className="grow">{n} photo{n === 1 ? "" : "s"} per page</span></button>
        ))}
        <button aria-pressed={bookCaptions} className={`side-item ${bookCaptions ? "active" : ""}`} onClick={() => setBookCaptions(!bookCaptions)}>
          <I d={icon.comment} size={15} /><span className="grow">Captions {bookCaptions ? "on" : "off"}</span></button>
        {collectionsBlock(false)}
      </>
    );
    if (module === "slideshow") return (
      <>
        <div className="side-label"><span>Playback</span></div>
        <button className="side-item" onClick={() => setShowPlaying(!showPlaying)}>
          <I d={showPlaying ? icon.pause : icon.play} size={15} />
          <span className="grow">{showPlaying ? "Pause" : "Play"} slideshow</span></button>
        <button className="side-item" onClick={() => stageRef.current?.requestFullscreen?.().catch(() => say("Fullscreen was blocked by the browser."))}>
          <I d={icon.expand} size={15} /><span className="grow">Fullscreen</span></button>
        {collectionsBlock(false)}
      </>
    );
    if (module === "print" && deliverTab === "export") return (
      <>
        <div className="side-label"><span>Deliver</span></div>
        <div className="side-item" style={{ cursor: "default" }}><I d={icon.download} size={15} />
          <span className="grow">Ready to export</span><span className="count">{workingSet.length}</span></div>
        {collectionsBlock(false)}
      </>
    );
    if (module === "print") return (
      <>
        <div className="side-label"><span>Layout Style</span></div>
        {([["single", "Single image"], ["two", "Two per page"], ["contact", "Contact sheet"]] as const).map(([id, label]) => (
          <button key={id} aria-pressed={printTemplate === id} className={`side-item ${printTemplate === id ? "active" : ""}`} onClick={() => setPrintTemplate(id)}>
            <I d={icon.printer} size={15} /><span className="grow">{label}</span></button>
        ))}
        <div className="side-label"><span>Paper</span></div>
        {Object.entries(PAPER).map(([k, v]) => (
          <button key={k} aria-pressed={printPaper === k} className={`side-item ${printPaper === k ? "active" : ""}`} onClick={() => setPrintPaper(k)}>
            <I d={icon.book} size={15} /><span className="grow">{v.label}</span></button>
        ))}
        {collectionsBlock(false)}
      </>
    );
    return null; // develop has its own left panel inside Editor
  };

  /* right panel for Cull: Quick Edit / Keywording / Metadata */
  const libraryRight = () => {
    if (!activePhoto) return <p className="side-note">Add a photo to see Quick Edit, keywords and metadata here.</p>;
    const photo = activePhoto;
    const e = normalizeEdits(photo.edits);
    const targets = selectedIds.length ? selectedIds : [photo.id];
    const setQuick = (patch: Partial<Edits>) =>
      setLib((l) => ({ ...l, photos: l.photos.map((p) => targets.includes(p.id)
        ? { ...p, edits: { ...normalizeEdits(p.edits), ...patch } } : p) }));
    const exif = px(photo).exif || {};
    const gps = gpsOf(photo);
    const comments: any[] = Array.isArray(px(photo).comments) ? px(photo).comments : [];
    const metaRow = (label: string, value: any) => value === undefined || value === null || value === "" ? null : (
      <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "5px 0", borderBottom: "1px solid var(--line)", fontSize: 13 }}>
        <span style={{ color: "var(--muted)" }}>{label}</span>
        <span className="meta-value">{String(value)}</span>
      </div>
    );
    return (
      <>
        {photo.src && <EditedPreview photo={photo} alt={photo.name} fit="contain"
          style={{ width: "100%", aspectRatio: "4/3", background: "var(--canvas)", border: "1px solid var(--divider)" }} />}
        <Section title="Quick Edit" defaultOpen={true} changed={edited(e)} onReset={() => setQuick(defaultEdits())}>
          <p className="hint-text" style={{ marginTop: 0 }}>
            {targets.length > 1 ? `Applies to ${targets.length} selected photos.` : "Applies to the active photo."}</p>
          <div className="chip-row" style={{ marginBottom: 10 }}>
            {([["As shot", 0, 0], ["Daylight", 8, 0], ["Cloudy", 22, 4], ["Shade", 34, 8], ["Tungsten", -38, -6]] as const).map(([label, temp, tint]) => (
              <button key={label} className="aspect-btn"
                onClick={() => setQuick({ basic: { ...e.basic, temp, tint } })}>{label}</button>
            ))}
          </div>
          <Range label="Exposure" value={e.exposure} min={-100} max={100}
            fmt={(v) => `${v > 0 ? "+" : ""}${(v / 100).toFixed(2)}`}
            editText={(v) => (v / 100).toFixed(2)}
            parseText={(t) => { const n = parseFloat(t); return Number.isFinite(n) ? n * 100 : null; }}
            onChange={(v) => setQuick({ exposure: v })} />
          <Range label="Contrast" value={e.contrast} min={-100} max={100} fmt={(v) => (v > 0 ? "+" : "") + v}
            onChange={(v) => setQuick({ contrast: v })} />
          <Range label="Saturation" value={e.saturation} min={-100} max={100} fmt={(v) => (v > 0 ? "+" : "") + v}
            onChange={(v) => setQuick({ saturation: v })} />
          <Range label="Clarity" value={e.basic.clarity} min={-100} max={100} fmt={(v) => (v > 0 ? "+" : "") + v}
            onChange={(v) => setQuick({ basic: { ...e.basic, clarity: v } })} />
          {lib.presets.length > 0 && (
            <div className="field"><label htmlFor="quick-preset">Saved preset</label>
              <select id="quick-preset" defaultValue=""
                onChange={(ev) => { const preset = lib.presets.find((x) => x.id === ev.target.value);
                  ev.target.value = ""; if (preset) applyPresetTo(targets, preset); }}>
                <option value="">Apply preset…</option>
                {lib.presets.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select></div>
          )}
          <div className="chip-row">
            <button className="aspect-btn" onClick={() => goModule("develop")}><I d={icon.sliders} size={13} /> Open in Edit</button>
            <button className="aspect-btn" onClick={() => duplicateInto(targets, activeCollection?.id || null, true)}>
              <I d={icon.copy} size={13} /> Virtual copy</button>
          </div>
        </Section>
        <Section title="Keywording" defaultOpen={true}>
          <div className="chip-row" style={{ marginBottom: 10 }}>
            {keywordsOf(photo).length === 0 && <span className="hint-text">No keywords yet.</span>}
            {keywordsOf(photo).map((k) => (
              <span key={k} className="aspect-btn" style={{ cursor: "default" }}>
                <I d={icon.tag} size={12} /> {k}
                <button className="mini-btn" aria-label={`Remove keyword ${k}`}
                  onClick={() => setLib((l) => ({ ...l, photos: l.photos.map((p) =>
                    targets.includes(p.id) ? { ...p, keywords: keywordsOf(p).filter((x) => x !== k) } as Photo : p) }))}>
                  <I d={icon.x} size={12} /></button>
              </span>
            ))}
          </div>
          <div className="new-collection">
            <input value={keywordText} onChange={(ev) => setKeywordText(ev.target.value)}
              placeholder="Add keyword (comma separated)" aria-label="Add keyword"
              onKeyDown={(ev) => ev.key === "Enter" && addKeywords(targets)} />
            <button className="btn small" onClick={() => addKeywords(targets)}>Add</button>
          </div>
          {(() => {
            const counts = new Map<string, number>();
            lib.photos.forEach((p) => keywordsOf(p).forEach((k) => counts.set(k, (counts.get(k) || 0) + 1)));
            const suggestions = [...counts.entries()]
              .filter(([k]) => !keywordsOf(photo).includes(k))
              .sort((a, b) => b[1] - a[1]).slice(0, 8);
            return suggestions.length ? (
              <div className="chip-row" style={{ marginTop: 10 }}>
                <span className="hint-text" style={{ width: "100%" }}>Suggested from your catalog:</span>
                {suggestions.map(([k, n]) => (
                  <button key={k} className="aspect-btn" onClick={() => {
                    setLib((l) => ({ ...l, photos: l.photos.map((p) => targets.includes(p.id)
                      ? { ...p, keywords: [...new Set([...keywordsOf(p), k])] } as Photo : p) }));
                  }}><I d={icon.plus} size={12} /> {k} ({n})</button>
                ))}
              </div>) : null;
          })()}
        </Section>
        <Section title="Faces (manual)" defaultOpen={false}>
          {facesOf(photo).map((f: any) => (
            <div key={f.id} className="preset-row">
              <I d={icon.face} size={15} /><span className="grow">{f.name}</span>
              <button className="mini-btn" aria-label={`Remove face tag ${f.name}`}
                onClick={() => patchPhoto(photo.id, { faceTags: facesOf(photo).filter((x: any) => x.id !== f.id) })}>
                <I d={icon.trash} size={14} /></button>
            </div>
          ))}
          <div className="new-collection">
            <input value={faceText} onChange={(ev) => setFaceText(ev.target.value)}
              placeholder="Person's name" aria-label="Face tag name"
              onKeyDown={(ev) => ev.key === "Enter" && addFace(photo)} />
            <button className="btn small" onClick={() => addFace(photo)}>Tag</button>
          </div>
        </Section>
        <Section title="Metadata" defaultOpen={true}>
          <div className="field"><label htmlFor="meta-name">Name</label>
            <input id="meta-name" value={photo.name} onChange={(ev) => patchPhoto(photo.id, { name: ev.target.value })} /></div>
          <div className="field"><label htmlFor="meta-caption">Caption</label>
            <input id="meta-caption" value={photo.caption} placeholder="A short caption"
              onChange={(ev) => patchPhoto(photo.id, { caption: ev.target.value })} /></div>
          {metaRow("File", px(photo).fileName)}
          {metaRow("Folder", px(photo).folder)}
          {metaRow("Dimensions", px(photo).width ? `${px(photo).width} × ${px(photo).height}` : undefined)}
          {metaRow("Imported", fmtDate(photo.createdAt))}
          {metaRow("Camera", cameraName(exif.make, exif.model) || undefined)}
          {metaRow("Lens", exif.lensModel || exif.lens)}
          {metaRow("Taken", fmtDate(exif.dateTimeOriginal || exif.dateTime) || undefined)}
          {metaRow("Exposure", exif.exposureTime ? `1/${Math.max(1, Math.round(1 / exif.exposureTime))}s` : undefined)}
          {metaRow("Aperture", exif.fNumber ? `f/${exif.fNumber}` : undefined)}
          {metaRow("ISO", exif.iso)}
          {metaRow("Focal length", exif.focalLength ? `${exif.focalLength}mm` : undefined)}
          {metaRow("GPS", gps ? `${gps.lat.toFixed(5)}, ${gps.lon.toFixed(5)}` : "Not set — add it in Map")}
          {metaRow("Virtual copy of", px(photo).virtualCopyOf
            ? (lib.photos.find((p) => p.id === px(photo).virtualCopyOf)?.name || "another photo") : undefined)}
          {metaRow("Smart preview", px(photo).smartPreview ? "Built (offline-ready)" : "Not built")}
          {metaRow("RAW", px(photo).raw
            ? `${px(photo).raw.format} — ${px(photo).raw.decoded ? "LibRaw decode" : px(photo).raw.preview ? "embedded preview" : "no preview"}`
            : undefined)}
          {px(photo).raw?.note && <p className="hint-text" style={{ marginTop: 4 }}>{px(photo).raw.note}</p>}
          {!exif.make && !exif.dateTime && <p className="hint-text" style={{ marginTop: 8 }}>No EXIF in this file.</p>}
          <div className="chip-row" style={{ marginTop: 10 }}>
            <button className="aspect-btn" onClick={() => makeSmartPreviews([photo])}>
              <I d={icon.sparkle} size={13} /> Smart preview</button>
          </div>
        </Section>
        <Section title="Comments" defaultOpen={false}>
          {comments.length === 0
            ? <p className="hint-text" style={{ marginTop: 0 }}>No comments on this photo yet.</p>
            : comments.map((c: any) => (
              <div key={c.id} style={{ marginBottom: 10 }}>
                <div style={{ fontSize: 13.5 }}>{c.text}</div>
                <div className="hint-text">{c.author || "You"} · {fmtDate(c.at || c.time)}</div>
              </div>
            ))}
          <div className="new-collection">
            <input value={commentText} onChange={(ev) => setCommentText(ev.target.value)}
              placeholder="Add a comment" aria-label="Add a comment"
              onKeyDown={(ev) => ev.key === "Enter" && addComment(photo)} />
            <button className="btn small" onClick={() => addComment(photo)}>Post</button>
          </div>
          <p className="hint-text" style={{ marginTop: 8 }}>{syncLabel}</p>
        </Section>
        {activeCollection && albumSharing(activeCollection)}
      </>
    );
  };
  const addKeywords = (targets: string[]) => {
    const words = keywordText.split(",").map((w) => w.trim()).filter(Boolean);
    if (!words.length) return;
    setLib((l) => ({ ...l, photos: l.photos.map((p) => targets.includes(p.id)
      ? { ...p, keywords: [...new Set([...keywordsOf(p), ...words])] } as Photo : p) }));
    setKeywordText("");
    say(`Keyword${words.length === 1 ? "" : "s"} added to ${targets.length} photo${targets.length === 1 ? "" : "s"}.`);
  };
  const addFace = (photo: Photo) => {
    const name = faceText.trim(); if (!name) return;
    patchPhoto(photo.id, { faceTags: [...facesOf(photo), { id: uid(), name, x: 50, y: 40, r: 8 }] });
    setFaceText(""); say(`${name} tagged.`);
  };
  const commentAuthor = user?.email ? user.email.split("@")[0] : "You";
  const addComment = (photo: Photo) => {
    const text = commentText.trim(); if (!text) return;
    const comments: any[] = Array.isArray(px(photo).comments) ? px(photo).comments : [];
    patchPhoto(photo.id, { comments: [...comments, { id: uid(), author: commentAuthor, text, at: Date.now(), time: Date.now() }] });
    setCommentText("");
  };
  const albumFor = (collection: Collection): any =>
    ((lib as any).sharedAlbums || []).find((a: any) => a.collectionId === collection.id) || null;
  const albumSharing = (collection: Collection) => {
    const album = albumFor(collection);
    const shared = Boolean(album);
    const comments: any[] = Array.isArray(album?.comments) ? album.comments : [];
    return (
      <Section title="Album Notes (private)" defaultOpen={false}>
        <p className="hint-text" style={{ marginTop: 0 }}>
          Notes on this album are private to your account. Darkroom does
          not share albums with anyone yet, so nobody else can see this
          collection or these comments. {syncLabel}</p>
        {comments.map((c: any) => (
          <div key={c.id} style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 13.5 }}>{c.text}</div>
            <div className="hint-text">{c.author || "You"} · {fmtDate(c.at || c.time)}</div>
          </div>
        ))}
        <div className="new-collection">
          <input value={albumCommentText} onChange={(ev) => setAlbumCommentText(ev.target.value)}
            placeholder="Add a private note on this album" aria-label="Comment on this album"
            onKeyDown={(ev) => ev.key === "Enter" && addAlbumComment(collection)} />
          <button className="btn small" onClick={() => addAlbumComment(collection)}>Post</button>
        </div>
      </Section>
    );
  };
  const addAlbumComment = (collection: Collection) => {
    const text = albumCommentText.trim(); if (!text) return;
    setLib((l) => {
      const albums: any[] = [...((l as any).sharedAlbums || [])];
      const idx = albums.findIndex((a) => a.collectionId === collection.id);
      const comment = { id: uid(), author: commentAuthor, text, at: Date.now(), time: Date.now() };
      if (idx >= 0) albums[idx] = { ...albums[idx], updatedAt: Date.now(),
        comments: [...(albums[idx].comments || []), comment] };
      else albums.push({ id: uid(), name: collection.name, collectionId: collection.id,
        createdAt: Date.now(), updatedAt: Date.now(), comments: [comment] });
      return { ...l, sharedAlbums: albums } as Library;
    });
    setAlbumCommentText("");
  };

  /* ---------- Book / Print PDF ---------- */
  const layoutPages = async (photos: Photo[], paper: { w: number; h: number },
    perPage: number, margin: number, captions: boolean, title?: string) => {
    const pages: { w: number; h: number; items: PdfItem[] }[] = [];
    const cols = perPage === 1 ? 1 : perPage === 2 ? 1 : perPage <= 4 ? 2 : 3;
    const rows = Math.ceil(perPage / cols);
    const gap = 14;
    const cellW = (paper.w - margin * 2 - gap * (cols - 1)) / cols;
    const cellH = (paper.h - margin * 2 - gap * (rows - 1)) / rows;
    const fitted = async (photo: Photo, cellX: number, cellY: number, cellW2: number, cellH2: number) => {
      const { dataUrl } = await renderEdited(photo, 1800);
      const img = await loadImage(dataUrl);
      const cellAspect = cellW2 / cellH2, imgAspect = img.naturalWidth / img.naturalHeight;
      if (pageFit === "fill") {
        // Centre-crop the rendered photo to the cell shape, then fill the cell.
        let sw = img.naturalWidth, sh = img.naturalHeight;
        if (imgAspect > cellAspect) sw = sh * cellAspect; else sh = sw / cellAspect;
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(sw)); c.height = Math.max(1, Math.round(sh));
        c.getContext("2d")!.drawImage(img, (img.naturalWidth - sw) / 2,
          (img.naturalHeight - sh) / 2, sw, sh, 0, 0, c.width, c.height);
        return { dataUrl: c.toDataURL("image/jpeg", 0.92), x: cellX, y: cellY, w: cellW2, h: cellH2 };
      }
      const k = Math.min(cellW2 / img.naturalWidth, cellH2 / img.naturalHeight);
      const w = img.naturalWidth * k, h = img.naturalHeight * k;
      return { dataUrl, x: cellX + (cellW2 - w) / 2, y: cellY + (cellH2 - h) / 2, w, h };
    };
    if (title && photos[0]) {
      const cover = await fitted(photos[0], margin, margin + 40,
        paper.w - margin * 2, paper.h - margin * 2 - 90);
      pages.push({ w: paper.w, h: paper.h, items: [{ ...cover, caption: title }] });
    }
    for (let i = 0; i < photos.length; i += perPage) {
      const items: PdfItem[] = [];
      for (let j = 0; j < perPage && i + j < photos.length; j++) {
        const photo = photos[i + j];
        const col = j % cols, row = Math.floor(j / cols);
        const cellX = margin + col * (cellW + gap), cellY = margin + row * (cellH + gap);
        const item = await fitted(photo, cellX, cellY, cellW, cellH - (captions ? 18 : 0));
        items.push({ ...item,
          caption: captions ? (photo.caption || photo.name) : undefined });
      }
      pages.push({ w: paper.w, h: paper.h, items });
    }
    return pages;
  };
  const exportBookPdf = async () => {
    if (!workingSet.length) { say("No photos to put in the book yet."); return; }
    setBusy("Building book PDF…");
    try {
      const blob = await buildPdf(await layoutPages(workingSet, PAPER[bookPaper], bookPerPage, 42, bookCaptions, bookTitle));
      downloadBlob(blob, `${bookTitle.replace(/[^\w-]+/g, "-") || "photo-book"}.pdf`);
      say("Book PDF downloaded with your edits and captions.");
    } catch { say("The book PDF could not be built. Try fewer photos."); }
    setBusy("");
  };
  const exportPrintPdf = async (openForPrint: boolean) => {
    if (!workingSet.length) { say("No photos to print yet."); return; }
    setBusy("Building print PDF…");
    try {
      const perPage = printTemplate === "single" ? 1 : printTemplate === "two" ? 2 : 12;
      const blob = await buildPdf(await layoutPages(workingSet, PAPER[printPaper], perPage, printMargin, printCaptions));
      if (openForPrint) {
        const url = URL.createObjectURL(blob);
        const win = window.open(url, "_blank");
        if (!win) { downloadBlob(blob, "print.pdf"); say("Pop-up blocked, so the print PDF downloaded instead — open it and print from there."); }
        else say("Print PDF opened in a new tab — use its print button for paper size and printer choices.");
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } else {
        downloadBlob(blob, "print.pdf");
        say(`Print PDF downloaded — ${PAPER[printPaper].label}, ${printTemplate === "contact" ? "contact sheet" : printTemplate}.`);
      }
    } catch { say("The print PDF could not be built. Try fewer photos."); }
    setBusy("");
  };

  /* Deliver: file export first; Print / Book / Slideshow live inside it. */
  const deliverTabs = (
    <nav className="deliver-tabs" aria-label="Deliver" onKeyDown={groupKeys}>
      {([["export", "Export"], ["print", "Print"], ["book", "Book"], ["slideshow", "Slideshow"]] as const).map(([tab, label]) => {
        const active = (tab === "export" || tab === "print")
          ? module === "print" && deliverTab === tab
          : module === tab;
        return (
          <button key={tab} aria-current={active ? "page" : undefined} className={active ? "on" : ""}
            onClick={() => {
              if (tab === "book") goModule("book");
              else if (tab === "slideshow") goModule("slideshow");
              else { setModule("print"); setDeliverTab(tab); }
            }}>{label}</button>
        );
      })}
    </nav>
  );
  const exportFields = (
    <div className="export-fields">
      <p className="hint-text" style={{ marginTop: 0 }}>
        {selectedIds.length ? `${plural(selectedIds.length, "selected photo")}` : `${plural(workingSet.length, "photo")} shown in the filmstrip`}.
        Edits are baked in exactly as previewed.</p>
      <button className="btn block" onClick={batchExport}
        disabled={!workingSet.length || Boolean(exportQueue?.some((it) => it.status === "queued" || it.status === "working"))}>
        <I d={icon.download} size={15} /> Export {plural(workingSet.length, "photo")}{workingSet.length > 1 ? " as ZIP" : ""}</button>
      <div className="field"><span className="field-label" id="export-presets-label">Export presets</span>
        {exportPresets.length === 0
          ? <p className="hint-text" style={{ marginTop: 0 }}>No export presets yet. Set the options below, name them, and save.</p>
          : exportPresets.map((preset) => (
            <div key={preset.id} className="preset-row">
              <button className="grow export-preset-load" title={`Load preset ${preset.name}`}
                onClick={() => { applyExportSettings(preset.settings); say(`Export preset \u201c${preset.name}\u201d loaded.`); }}>
                {preset.name}
                <span className="hint">{preset.settings.format.toUpperCase()}
                  {preset.settings.longEdge ? ` \u00b7 ${preset.settings.longEdge}px` : " \u00b7 original size"}</span>
              </button>
              <button className="mini-btn" aria-label={`Delete export preset ${preset.name}`}
                title="Delete preset"
                onClick={() => { persistExportPresets(exportPresets.filter((x) => x.id !== preset.id));
                  say(`Export preset \u201c${preset.name}\u201d deleted.`); }}>
                <I d={icon.trash} size={14} /></button>
            </div>
          ))}
        <div className="row" style={{ marginTop: 8 }}>
          <input className="text-input grow" value={exportPresetName}
            onChange={(e) => setExportPresetName(e.target.value)}
            placeholder="Preset name, e.g. Web 2048" aria-label="Export preset name"
            onKeyDown={(e) => { if (e.key === "Enter") (e.currentTarget.nextElementSibling as HTMLButtonElement)?.click(); }} />
          <button className="btn ghost small" onClick={() => {
            const name = exportPresetName.trim() || "Untitled export preset";
            persistExportPresets([...exportPresets,
              { id: uid(), name, settings: currentExportSettings() }]);
            setExportPresetName(""); say(`Export preset \u201c${name}\u201d saved on this device.`);
          }}>Save preset</button>
        </div>
      </div>
      <div className="field"><label htmlFor="exp-template">File naming template</label>
        <input id="exp-template" value={expTemplate} onChange={(e) => setExpTemplate(e.target.value)} placeholder="{name}-{seq}" />
        <p className="hint-text" style={{ marginTop: 6 }}>Tokens: {"{name}"} {"{seq}"} {"{date}"} {"{rating}"}</p></div>
      <div className="field"><label htmlFor="exp-watermark">Watermark (optional)</label>
        <input id="exp-watermark" value={expWatermark} onChange={(e) => setExpWatermark(e.target.value)} placeholder="e.g. Sabrina Do" /></div>
      <div className="field"><label htmlFor="exp-color">Color space</label>
        <select id="exp-color" value="sRGB" onChange={() => setExpColor("sRGB")}>
          <option>sRGB</option>
        </select>
        <p className="hint-text" style={{ marginTop: 6 }}>
          Exports are sRGB with an embedded sRGB ICC profile. Display P3 and
          Adobe RGB are not offered because this renderer cannot tag them
          honestly. EXIF and GPS metadata are not embedded in exports.</p></div>
      <div className="field"><span className="field-label" id="exp-format-label">Format</span>
        <div className="chip-row" role="group" aria-labelledby="exp-format-label">
          {([["jpeg", "JPEG"], ["png", "PNG"], ["webp", "WebP"]] as const).map(([f, label]) => (
            <button key={f} aria-pressed={expFormat === f} className={`aspect-btn ${expFormat === f ? "on" : ""}`}
              disabled={f === "webp" && !webpOk}
              title={f === "webp" && !webpOk ? "This browser cannot encode WebP" : label}
              onClick={() => setExpFormat(f)}>{label}</button>
          ))}
        </div>
        {!webpOk && <p className="hint-text" style={{ marginTop: 6 }}>WebP is not available in this browser.</p>}
      </div>
      {expFormat !== "png"
        ? <Range label="Quality" value={expQuality} min={10} max={100}
            fmt={(v) => v + "%"} onChange={setExpQuality} />
        : <p className="hint-text">PNG is lossless, so quality does not apply.</p>}
      <div className="field"><span className="field-label" id="exp-size-label">Size (long edge)</span>
        <div className="chip-row" role="group" aria-labelledby="exp-size-label">
          {([[0, "Original"], [1024, "1024 px"], [2048, "2048 px"], [3000, "3000 px"], [4000, "4000 px"]] as const).map(([v, label]) => (
            <button key={v} className={`aspect-btn ${expLongEdge === v ? "on" : ""}`}
              aria-pressed={expLongEdge === v}
              onClick={() => setExpLongEdge(v)}>{label}</button>
          ))}
        </div>
        <p className="hint-text" style={{ marginTop: 6 }}>Smaller sizes shrink the photo; nothing is enlarged past the upscale setting.</p>
      </div>
      <div className="field"><span className="field-label" id="exp-upscale-label">Upscale</span>
        <div className="chip-row" role="group" aria-labelledby="exp-upscale-label">
          {[1, 2, 4].map((f) => (
            <button key={f} aria-pressed={expUpscale === f} className={`aspect-btn ${expUpscale === f ? "on" : ""}`}
              onClick={() => setExpUpscale(f)}>{f}x</button>
          ))}
        </div></div>
      <div className="field"><span className="field-label" id="exp-sharpen-label">Output sharpening</span>
        <div className="chip-row" role="group" aria-labelledby="exp-sharpen-label">
          {([["none", "None"], ["screen", "Screen"], ["print", "Print"]] as const).map(([v, label]) => (
            <button key={v} className={`aspect-btn ${expSharpen === v ? "on" : ""}`}
              aria-pressed={expSharpen === v}
              onClick={() => setExpSharpen(v)}>{label}</button>
          ))}
        </div>
      </div>
      {expSharpen !== "none" && (
        <Range label="Sharpening amount" value={expSharpenAmount} min={0} max={100}
          fmt={(v) => v + "%"} onChange={setExpSharpenAmount} />
      )}
      <p className="hint-text">Exports run in the background. You can keep browsing; progress stays in the corner and Cancel stops the photos not yet started.</p>
      {publishPanelFor(workingSet, plural(workingSet.length, "photo"))}
    </div>
  );

  /* ---------- centres ---------- */
  const libraryCenter = (
    <main ref={gridMainRef} className="main cull-main" style={{ overflow: "auto", minWidth: 0, paddingBottom: 0 }}
      onScroll={(e) => { const el = e.currentTarget;
        if (gridScrollRaf.current) return;
        gridScrollRaf.current = requestAnimationFrame(() => { gridScrollRaf.current = 0;
          const grid = el.querySelector(".grid") as HTMLElement | null;
          setGridScroll({ top: el.scrollTop, height: el.clientHeight, width: el.clientWidth,
            offset: grid ? grid.offsetTop : 0 }); }); }}>
      <div className="main-head"><h2>{viewTitle}</h2>
        <span className="sub">{folderFilter ? `Folder: ${folderFilter} · ` : ""}{visible.length === baseViewCount
            ? `${visible.length} photo${visible.length === 1 ? "" : "s"}`
            : `${visible.length} of ${baseViewCount} photos shown`}
          </span></div>
      <div className={`dropzone ${fileOver ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setFileOver(true); }}
        onDragLeave={() => setFileOver(false)}
        onDrop={(e) => { e.preventDefault(); setFileOver(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); }}>
        <strong>Drop photos here</strong> or use Import.{activeCollection ? ` They land in ${activeCollection.name}.` : ""}
      </div>
      {activeCollection && (
        <CollectionCoverPanel collection={activeCollection}
          photos={lib.photos.filter((ph) => ph.memberships.some((m) => m.collectionId === activeCollection.id))}
          cover={coverFor("collection", activeCollection.id, activeCollection.name)}
          mode={mode} onSave={saveCoverCrop}
          onOpenPhoto={(id) => { setActiveId(id); goModule("develop"); }} />
      )}
      {visible.length === 0 ? (
        <div className="empty">
          <I d={icon.image} size={34} />
          <h3>{lib.photos.length === 0 ? "Your private pool is empty"
            : baseViewCount > 0 && activeFilterCount > 0 ? "Hidden by search or filters"
            : "Nothing here yet"}</h3>
          <p>{lib.photos.length === 0
            ? "Import photos to get started."
            : baseViewCount > 0 && activeFilterCount > 0
              ? `${baseViewCount} photo${baseViewCount === 1 ? " is" : "s are"} in ${viewTitle}, but the current search or filters hide ${baseViewCount === 1 ? "it" : "them"}.`
            : activeCollection ? "Drag photos onto this collection, or add them from a photo."
            : "Try a different search or filter, or import more photos."}</p>
          <div className="row">
            {baseViewCount > 0 && activeFilterCount > 0 && (
              <button className="btn" onClick={clearPhotoFilters}>Clear search and filters</button>)}
            <button className="btn" onClick={() => fileRef.current?.click()}><I d={icon.upload} size={15} /> Import photos</button>
            {lib.photos.length === 0 && <button className="btn ghost" onClick={addSamples}>Try sample photos</button>}
            {clipboard.length > 0 && <button className="btn soft" onClick={() => duplicateInto(clipboard, activeCollection?.id || null)}>
              <I d={icon.paste} size={15} /> Paste {clipboard.length} copied here</button>}
          </div>
        </div>
      ) : cullView !== "grid" ? null : (<>
        {(() => {
          /* Windowed grid: only rows near the viewport mount, so a
             2,000-photo catalog keeps a small DOM. Row height is fixed by
             the 4/3 thumb + meta block. */
          /* Columns must match globals.css exactly or the windowing
             math (rows, spacers) drifts from the rendered grid:
             2 on phones, 3 on small tablets, zoom-sized on desktop. */
          const gap = winW <= 640 ? 10 : winW <= 900 ? 6 : 18;
          const measured = Math.min(gridScroll.width, winW || gridScroll.width);
          const avail = Math.max(280, measured - (isMobile ? 24 : 36));
          const cols = winW <= 640 ? 2 : winW <= 900 ? 3
            : Math.max(1, Math.floor((avail + gap) / (gridZoom + gap)));
          const colW = (avail - gap * (cols - 1)) / cols;
          const rowH = Math.max(60, colW - 12) * 0.75 + (winW <= 900 ? 38 : 66) + gap;
          const rows = Math.ceil(gridVisible.length / cols);
          const startRow = Math.max(0, Math.floor((gridScroll.top - gridScroll.offset) / rowH) - 2);
          const endRow = Math.min(rows, Math.ceil((gridScroll.top - gridScroll.offset + gridScroll.height) / rowH) + 2);
          const slice = cullView === "grid" ? gridVisible.slice(startRow * cols, endRow * cols) : [];
          return (
        <div className="grid" data-total={gridVisible.length} data-rendered={slice.length}
          style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, gap }}>
          {startRow > 0 && <div aria-hidden="true" style={{ gridColumn: "1 / -1", height: startRow * rowH - gap }} />}
          {slice.map((p) => (
            <article key={p.id} data-photo-id={p.id} tabIndex={0}
              aria-label={`${p.name}${p.flag !== "none" ? `, ${p.flag}` : ""}${p.rating ? `, ${p.rating} of 5 stars` : ""}${selected.has(p.id) ? ", selected" : ""}. Enter selects, Space toggles selection.`}
              aria-current={activePhoto?.id === p.id ? "true" : undefined}
              className={`card ${selected.has(p.id) ? "selected" : ""} ${dropTarget === "card-" + p.id ? "drag-over" : ""}`}
              style={activePhoto?.id === p.id ? { outline: "2px solid var(--copper)", outlineOffset: 1 } : undefined}
              draggable
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter") { e.preventDefault(); setActiveId(p.id); setSelected(new Set([p.id])); }
                else if (e.key === " ") { e.preventDefault(); setActiveId(p.id); toggleSelect(p.id); }
              }}
              onDragStart={(e) => { setDragId(p.id); e.dataTransfer.effectAllowed = "move"; }}
              onDragEnd={() => { setDragId(null); setDropTarget(null); }}
              onDragOver={(e) => { if (dragId && dragId !== p.id) { e.preventDefault(); setDropTarget("card-" + p.id); } }}
              onDrop={(e) => { e.preventDefault(); if (dragId) reorder(dragId, p.id); setDragId(null); setDropTarget(null); }}
              onClick={(e) => {
                if (isMobile && activePhoto?.id === p.id && selected.has(p.id)) { goModule("develop"); return; }
                setActiveId(p.id);
                if (e.metaKey || e.ctrlKey) toggleSelect(p.id);
                else setSelected(new Set([p.id]));
              }}
              onDoubleClick={() => { setActiveId(p.id); goModule("develop"); }}>
              <div className="thumb">
                <EditedPreview photo={p} alt={p.name} fit="contain" maxDim={480}
                  srcOverride={!online && px(p).smartPreview ? px(p).smartPreview : undefined} />
                <span className="card-badges">
                  {p.flag !== "none" && <span className={`pick-badge ${p.flag}`}><I d={icon.flag} size={11} />{p.flag === "pick" ? "Pick" : "Reject"}</span>}
                  {Boolean(px(p).virtualCopyOf) && <span className="edited-badge virtual-badge">VIRTUAL COPY</span>}
                </span>
                {labelOf(p) && <span className="label-dot" style={{ background: LABELS.find(([n]) => n === labelOf(p))?.[1] }} title={`${labelOf(p)} label`} />}
                {stackOf(p) && (stackCounts.get(stackOf(p)) || 0) > 1 && (
                  <button className="stack-badge" title={expandedStacks.has(stackOf(p)) ? "Collapse stack" : "Expand stack"}
                    aria-expanded={expandedStacks.has(stackOf(p))}
                    aria-label={`${expandedStacks.has(stackOf(p)) ? "Collapse" : "Expand"} stack of ${stackCounts.get(stackOf(p))} photos`}
                    onClick={(e) => { e.stopPropagation();
                      setExpandedStacks((prev) => { const n = new Set(prev);
                        if (n.has(stackOf(p))) n.delete(stackOf(p)); else n.add(stackOf(p)); return n; }); }}>
                    <I d={icon.layers} size={12} /> {stackCounts.get(stackOf(p))}
                  </button>)}
                <span className="card-quick">
                  <button aria-label={`Edit ${p.name}`} title="Edit"
                    onClick={(e) => { e.stopPropagation(); setActiveId(p.id); goModule("develop"); }}>
                    <I d={icon.sliders} size={14} /></button>
                  <button aria-pressed={p.flag === "pick"} aria-label={`${p.flag === "pick" ? "Unpick" : "Pick"} ${p.name}`} title="Pick (P)"
                    onClick={(e) => { e.stopPropagation(); patchPhoto(p.id, { flag: p.flag === "pick" ? "none" : "pick" }); }}>
                    <I d={icon.flag} size={14} /></button>
                  <button title={deleteArmed(`photo:${p.id}`, [p.id]) ? "Click again to delete" : "Delete"}
                    aria-label={deleteArmed(`photo:${p.id}`, [p.id]) ? `Confirm delete ${p.name}` : `Delete ${p.name}`}
                    className={deleteArmed(`photo:${p.id}`, [p.id]) ? "confirm-delete" : ""}
                    onClick={(e) => { e.stopPropagation();
                      if (deleteArmed(`photo:${p.id}`, [p.id])) deletePhotos([p.id]);
                      else armDelete(`photo:${p.id}`, [p.id],
                        `Click the bin again to delete “${p.name}”.`); }}>
                    <I d={icon.trash} size={14} /></button>
                </span>
                <button aria-pressed={selected.has(p.id)} className={`select-dot ${selected.has(p.id) ? "on" : ""}`}
                  aria-label={`${selected.has(p.id) ? "Deselect" : "Select"} ${p.name}`}
                  onClick={(e) => { e.stopPropagation(); setActiveId(p.id); toggleSelect(p.id); }}>
                  {selected.has(p.id) && <I d={icon.check} size={13} />}</button>
              </div>
              <div className="card-meta">
                <div className="card-name">{p.name}{p.sample ? " · sample" : ""}</div>
                <div className="card-sub">
                  {edited(p.edits) && <span className="edited-badge meta-badge">EDITED</span>}
                  <span className="stars readonly" role="img"
                    aria-label={p.rating ? `Rated ${p.rating} of 5 stars` : "Not rated"}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <span key={n} className={p.rating >= n ? "filled" : ""} aria-hidden="true">
                        <I d={icon.star} size={13} fill={p.rating >= n} /></span>))}
                  </span>
                  <span>{keywordsOf(p).length ? keywordsOf(p).slice(0, 2).join(", ") :
                    p.memberships.length ? `${p.memberships.length} collection${p.memberships.length === 1 ? "" : "s"}` : "Unassigned"}</span>
                  {gpsOf(p) && <I d={icon.pin} size={12} />}
                </div>
              </div>
            </article>
          ))}
          {endRow < rows && <div aria-hidden="true" style={{ gridColumn: "1 / -1", height: (rows - endRow) * rowH - gap }} />}
        </div>
          );
        })()}
      </>)}
      {cullView === "compare" && activePhoto && (() => {
        const others = (selectedIds.length > 1 ? visible.filter((x) => selectedIds.includes(x.id) && x.id !== activePhoto.id)
          : visible.filter((x) => x.id !== activePhoto.id));
        const candidate = others[0] || null;
        const pane = (photo: Photo, role: string) => (
          <figure key={photo.id} className={`compare-pane ${photo.id === activePhoto.id ? "active" : ""}`}>
            <button className="compare-img" onClick={() => { setActiveId(photo.id); setSelected(new Set([photo.id])); }}
              aria-label={`Make ${photo.name} active`}>
              <EditedPreview photo={photo} alt={photo.name} fit="contain" maxDim={1400} />
            </button>
            <figcaption>
              <span className="compare-role">{role}</span>
              <span className="compare-name">{photo.name}</span>
              <span className="compare-actions">
                <button aria-pressed={photo.flag === "pick"} aria-label={`Pick ${photo.name}`}
                  className={photo.flag === "pick" ? "on" : ""} title="Pick (P)"
                  onClick={() => { setActiveId(photo.id); cullPatch([photo.id], { flag: photo.flag === "pick" ? "none" : "pick" }); }}>
                  <I d={icon.flag} size={14} /></button>
                <button aria-pressed={photo.flag === "reject"} aria-label={`Reject ${photo.name}`}
                  className={photo.flag === "reject" ? "on" : ""} title="Reject (X)"
                  onClick={() => { setActiveId(photo.id); cullPatch([photo.id], { flag: photo.flag === "reject" ? "none" : "reject" }); }}>
                  <I d={icon.x} size={14} /></button>
                {[1,2,3,4,5].map((n) => (
                  <button key={n} aria-pressed={photo.rating === n}
                    className={photo.rating >= n ? "on" : ""} aria-label={`Rate ${photo.name} ${n} star${n === 1 ? "" : "s"}`}
                    onClick={() => { setActiveId(photo.id); cullPatch([photo.id], { rating: photo.rating === n ? 0 : n }); }}>
                    <I d={icon.star} size={13} fill={photo.rating >= n} /></button>))}
              </span>
            </figcaption>
          </figure>
        );
        return <div className="cull-compare">
          {pane(activePhoto, "Active")}
          {candidate ? pane(candidate, "Candidate")
            : <p className="hint-text">Select a second photo to compare.</p>}
        </div>;
      })()}
      {cullView === "survey" && (() => {
        const pool = (selectedIds.length > 1 ? visible.filter((x) => selectedIds.includes(x.id)) : visible)
          .filter((x) => !surveyHidden.has(x.id)).slice(0, 24);
        return <div className="cull-survey">
          {pool.length === 0 && <p className="hint-text">Survey is empty. <button className="filter-btn"
            onClick={() => setSurveyHidden(new Set())}>Show all again</button></p>}
          {pool.map((photo) => (
            <figure key={photo.id} className={`survey-cell ${photo.id === activePhoto?.id ? "active" : ""}`}>
              <button className="compare-img" onClick={() => { setActiveId(photo.id); setSelected(new Set([photo.id])); }}
                aria-label={`Make ${photo.name} active`}>
                <EditedPreview photo={photo} alt={photo.name} fit="contain" maxDim={800} />
              </button>
              <figcaption>
                <span className="compare-name">{photo.name}</span>
                <span className="compare-actions">
                  <button title="Pick" aria-pressed={photo.flag === "pick"}
                    aria-label={`Pick ${photo.name}`} className={photo.flag === "pick" ? "on" : ""}
                    onClick={() => cullPatch([photo.id], { flag: photo.flag === "pick" ? "none" : "pick" })}><I d={icon.flag} size={13} /></button>
                  <button title="Remove from survey" aria-label={`Remove ${photo.name} from survey`}
                    onClick={() => setSurveyHidden((prev) => new Set(prev).add(photo.id))}><I d={icon.x} size={13} /></button>
                </span>
              </figcaption>
            </figure>))}
        </div>;
      })()}
      {cullView === "single" && activePhoto && (
        <div className="cull-single">
          {cullOriginal
            ? <img src={activePhoto.src} alt={activePhoto.name} />
            : <EditedPreview photo={activePhoto} alt={activePhoto.name} fit="contain" maxDim={1600} />}
          <span className="cull-single-name">{activePhoto.name}{cullOriginal ? " · Original" : ""}</span>
        </div>
      )}
      <div className="center-toolbar" role="toolbar" aria-label="Cull tools">
        <span className="ct-group" role="group" aria-label="View mode">
          <button className={cullView === "grid" ? "on" : ""} aria-pressed={cullView === "grid"} aria-label="Grid view" title="Grid view (G)" onClick={() => setCullView("grid")}><I d={icon.grid} size={15} /></button>
          <button className={cullView === "single" ? "on" : ""} aria-pressed={cullView === "single"} aria-label="Single photo" title="Single photo (E)" onClick={() => setCullView("single")}><I d={icon.image} size={15} /></button>
          <button className={cullView === "compare" ? "on" : ""} aria-pressed={cullView === "compare"} aria-label="Compare two photos" title="Compare two photos (C)" onClick={() => setCullView("compare")}><I d={icon.compare} size={15} /></button>
          <button className={cullView === "survey" ? "on" : ""} aria-pressed={cullView === "survey"} aria-label="Survey" title="Survey (N)" onClick={() => { setSurveyHidden(new Set()); setCullView("survey"); }}><I d={icon.layers} size={15} /></button>
        </span>
        <span className="ct-sep" />
        <span className="ct-group" role="group" aria-label="Flag">
          <button aria-pressed={activePhoto?.flag === "pick"} className={activePhoto?.flag === "pick" ? "on" : ""} disabled={!activePhoto} aria-label="Pick" title="Pick (P)"
            onClick={() => activePhoto && cullPatch(selectedIds.length ? selectedIds : [activePhoto.id], { flag: activePhoto.flag === "pick" ? "none" : "pick" })}><I d={icon.flag} size={15} /></button>
          <button aria-pressed={activePhoto?.flag === "reject"} className={activePhoto?.flag === "reject" ? "on" : ""} disabled={!activePhoto} aria-label="Reject" title="Reject (X)"
            onClick={() => activePhoto && cullPatch(selectedIds.length ? selectedIds : [activePhoto.id], { flag: activePhoto.flag === "reject" ? "none" : "reject" })}><I d={icon.x} size={15} /></button>
        </span>
        <span className="ct-group" role="group" aria-label="Rating">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} aria-pressed={Boolean(activePhoto && activePhoto.rating === n)}
              className={activePhoto && activePhoto.rating >= n ? "on" : ""} disabled={!activePhoto}
              aria-label={`${n} star${n === 1 ? "" : "s"}`} title={`${n} star${n === 1 ? "" : "s"} (${n})`}
              onClick={() => activePhoto && cullPatch(selectedIds.length ? selectedIds : [activePhoto.id], { rating: activePhoto.rating === n ? 0 : n })}>
              <I d={icon.star} size={14} fill={Boolean(activePhoto && activePhoto.rating >= n)} /></button>
          ))}
        </span>
        <span className="ct-group" role="group" aria-label="Color label">
          {LABELS.map(([name, color]) => (
            <button key={name} className={`label-btn ${activePhoto && labelOf(activePhoto) === name ? "on" : ""}`} disabled={!activePhoto}
              aria-label={`${name} label`} aria-pressed={Boolean(activePhoto && labelOf(activePhoto) === name)} title={`${name} label`}
              onClick={() => activePhoto && patchMany(selectedIds.length ? selectedIds : [activePhoto.id],
                { colorLabel: labelOf(activePhoto) === name ? "" : name } as any)}>
              <span className="label-swatch" style={{ background: color }} /></button>
          ))}
        </span>
        <span className="ct-sep" />
        <button className={cullOriginal ? "on" : ""} disabled={!activePhoto} aria-pressed={cullOriginal}
          aria-label="Before / after" title="Before / after — show original in single view"
          onClick={() => { setCullView("single"); setCullOriginal(!cullOriginal); }}>
          <I d={icon.compare} size={15} /><span className="ct-label">Before/after</span></button>
        <button className={autoAdvance ? "on" : ""} aria-pressed={autoAdvance}
          aria-label="Auto-advance" title="Auto-advance after rating or flagging"
          onClick={() => { const v = !autoAdvance; setAutoAdvance(v);
            try { localStorage.setItem("lr-auto-advance", v ? "1" : "0"); } catch {} }}>
          <span className="ct-label">Auto-advance</span></button>
        <span className="ct-zoom" title="Thumbnail size">
          <I d={icon.search} size={13} />
          <input type="range" min={130} max={340} step={10} value={gridZoom} aria-label="Thumbnail size"
            aria-valuetext={`${gridZoom} pixels`}
            onChange={(e) => setGridZoom(Number(e.target.value))} />
        </span>
      </div>
    </main>
  );

  const mapCenter = () => {
    const located = visible.filter((p) => gpsOf(p));
    const unlocated = visible.filter((p) => !gpsOf(p));
    /* Cap pin/list DOM on huge catalogs; the active pin always shows. */
    const pinPhotos = located.slice(0, 240);
    if (activePhoto && gpsOf(activePhoto) && !pinPhotos.some((p) => p.id === activePhoto.id)
      && located.some((p) => p.id === activePhoto.id)) pinPhotos.push(activePhoto);
    return (
      <main className="main" style={{ overflow: "auto", minWidth: 0 }}>
        <div className="main-head"><h2>Map</h2>
          <span className="sub">{located.length} located · {unlocated.length} without GPS (of {visible.length} shown)</span></div>
        <p className="hint-text" style={{ margin: "0 0 10px" }}>
          {activePhoto ? `Click the map to place ${activePhoto.name} there, or focus the map and use arrow keys plus Enter. Click a pin to select that photo.`
            : "Click a pin to select that photo."}
          {located.length > pinPhotos.length
            ? ` Showing ${pinPhotos.length} of ${located.length} pins; filter to see the rest.` : ""}</p>
        <div className="map-plot-box">
          <svg viewBox="0 0 720 360" tabIndex={0} className="map-svg"
            style={{ width: "100%", height: "auto", display: "block", cursor: activePhoto ? "crosshair" : "default" }}
            role="group"
            aria-label={activePhoto
              ? `World map. Arrow keys move the placement cursor, Enter places ${activePhoto.name} there. Pins are buttons.`
              : "World map. Pins are buttons."}
            onKeyDown={(ev) => {
              if (!activePhoto) return;
              const step = ev.shiftKey ? 1 : 5;
              const cur = mapCursor || (gpsOf(activePhoto)
                ? { lat: gpsOf(activePhoto)!.lat, lon: gpsOf(activePhoto)!.lon }
                : { lat: 20, lon: 0 });
              if (ev.key.startsWith("Arrow")) {
                ev.preventDefault(); ev.stopPropagation();
                setMapCursor({
                  lat: Math.min(90, Math.max(-90, cur.lat + (ev.key === "ArrowUp" ? step : ev.key === "ArrowDown" ? -step : 0))),
                  lon: Math.min(180, Math.max(-180, cur.lon + (ev.key === "ArrowRight" ? step : ev.key === "ArrowLeft" ? -step : 0))),
                });
              } else if (ev.key === "Enter" && mapCursor) {
                ev.preventDefault();
                patchPhoto(activePhoto.id, { gps: { lat: mapCursor.lat, lng: mapCursor.lon } });
                setGpsLat(String(mapCursor.lat)); setGpsLon(String(mapCursor.lon));
                say(`Location set for “${activePhoto.name}”: ${mapCursor.lat.toFixed(4)}, ${mapCursor.lon.toFixed(4)}.`);
              }
            }}
            onClick={(ev) => {
              if (!activePhoto) return;
              const r = (ev.currentTarget as SVGSVGElement).getBoundingClientRect();
              const lon = Math.round((((ev.clientX - r.left) / r.width) * 360 - 180) * 10000) / 10000;
              const lat = Math.round((90 - ((ev.clientY - r.top) / r.height) * 180) * 10000) / 10000;
              patchPhoto(activePhoto.id, { gps: { lat, lng: lon } });
              setGpsLat(String(lat)); setGpsLon(String(lon));
              say(`Location set for “${activePhoto.name}”: ${lat.toFixed(4)}, ${lon.toFixed(4)}.`);
            }}>
            {[-150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150].map((lon) => (
              <g key={lon}><line x1={(lon + 180) * 2} y1="0" x2={(lon + 180) * 2} y2="360" stroke="#33402F" strokeWidth="1" />
                <text x={(lon + 180) * 2 + 3} y="14" fill="#8FA383" fontSize="10">{lon}°</text></g>
            ))}
            {[-60, -30, 0, 30, 60].map((lat) => (
              <g key={lat}><line x1="0" y1={(90 - lat) * 2} x2="720" y2={(90 - lat) * 2} stroke="#33402F" strokeWidth="1" />
                <text x="4" y={(90 - lat) * 2 - 4} fill="#8FA383" fontSize="10">{lat}°</text></g>
            ))}
            {mapCursor && <g aria-hidden="true" stroke="#F1E8D8" strokeWidth="1.5">
              <line x1={(mapCursor.lon + 180) * 2 - 12} y1={(90 - mapCursor.lat) * 2}
                x2={(mapCursor.lon + 180) * 2 + 12} y2={(90 - mapCursor.lat) * 2} />
              <line x1={(mapCursor.lon + 180) * 2} y1={(90 - mapCursor.lat) * 2 - 12}
                x2={(mapCursor.lon + 180) * 2} y2={(90 - mapCursor.lat) * 2 + 12} />
            </g>}
            {pinPhotos.map((p) => { const g = gpsOf(p)!; return (
              <g key={p.id} className="map-pin" tabIndex={0} role="button"
                aria-label={`${p.name}, latitude ${g.lat.toFixed(4)}, longitude ${g.lon.toFixed(4)}`}
                aria-current={activePhoto?.id === p.id ? "true" : undefined}
                onClick={(ev) => { ev.stopPropagation(); setActiveId(p.id); }}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault(); ev.stopPropagation(); setActiveId(p.id);
                  }
                }} style={{ cursor: "pointer" }}>
                <circle cx={(g.lon + 180) * 2} cy={(90 - g.lat) * 2}
                  r={activePhoto?.id === p.id ? 9 : 6}
                  fill={activePhoto?.id === p.id ? "#F1E8D8" : "#D9A05B"} stroke="#1B1B1B" strokeWidth="1.5" />
                <title>{p.name} — {g.lat.toFixed(4)}, {g.lon.toFixed(4)}</title>
              </g> ); })}
          </svg>
          {located.length === 0 && <p className="hint-text" style={{ margin: "8px 4px 2px" }}>No GPS in the photos shown.</p>}
        </div>
        <div className="side-label"><span>Located photos</span></div>
        {located.slice(0, mapLimit).map((p) => { const g = gpsOf(p)!; return (
          <button key={p.id} aria-current={activePhoto?.id === p.id ? "true" : undefined}
            className={`side-item ${activePhoto?.id === p.id ? "active" : ""}`}
            onClick={() => setActiveId(p.id)} onDoubleClick={() => { setActiveId(p.id); goModule("develop"); }}>
            <EditedPreview photo={p} maxDim={240} fit="contain" style={{ width: 52, height: 38, flex: "none", background: "var(--canvas)" }} />
            <span className="grow">{p.name}</span>
            <span className="count">{g.lat.toFixed(4)}, {g.lon.toFixed(4)}</span>
          </button> ); })}
        {(located.length > mapLimit || unlocated.length > mapLimit) && (
          <button className="filter-btn" onClick={() => setMapLimit((n) => n + 50)}>
            Show more photos ({Math.min(mapLimit, located.length)} of {located.length} located,{" "}
            {Math.min(mapLimit, unlocated.length)} of {unlocated.length} without GPS)
          </button>)}
        {unlocated.length > 0 && <>
          <div className="side-label"><span>No location yet</span></div>
          {unlocated.slice(0, mapLimit).map((p) => (
            <button key={p.id} aria-current={activePhoto?.id === p.id ? "true" : undefined}
              className={`side-item ${activePhoto?.id === p.id ? "active" : ""}`}
              onClick={() => { setActiveId(p.id); setGpsLat(""); setGpsLon(""); }}>
              <EditedPreview photo={p} maxDim={240} fit="contain" style={{ width: 52, height: 38, flex: "none", background: "var(--canvas)" }} />
              <span className="grow">{p.name}</span><span className="count">set GPS →</span>
            </button>
          ))}
        </>}
      </main>
    );
  };

  const pagePreview = (photos: Photo[], perPage: number, paper: { w: number; h: number },
    captions: boolean, dark: boolean) => {
    const cols = perPage === 1 ? 1 : perPage === 2 ? 1 : perPage <= 4 ? 2 : 3;
    const pages: Photo[][] = [];
    for (let i = 0; i < photos.length; i += perPage) pages.push(photos.slice(i, i + perPage));
    if (!pages.length) return <div className="empty"><I d={icon.image} size={32} />
      <h3>No photos yet</h3><p>Select photos in Cull, or widen the filmstrip filter.</p></div>;
    return (
      <div className="page-preview-wrap">
        <div className="fit-fill" role="group" aria-label="Photo fit">
          {(["fit", "fill"] as const).map((f) => (
            <button key={f} className={pageFit === f ? "on" : ""} aria-pressed={pageFit === f}
              onClick={() => setPageFit(f)}>{f === "fit" ? "Fit" : "Fill"}</button>
          ))}
          <span className="hint-text">{pageFit === "fit" ? "Whole photo, letterboxed" : "Fills the frame, cropped"}</span>
        </div>
        <div className="page-preview-grid">
          {pages.slice(0, previewLimit).map((page, pi) => (
            <div key={pi} className="page-sheet"
              style={{ background: dark ? "#2B2B2B" : "#FFFDF8", aspectRatio: `${paper.w}/${paper.h}` }}>
              <div className="page-sheet-inner" style={{ gridTemplateColumns: `repeat(${cols},1fr)` }}>
                {page.map((p) => (
                  <figure key={p.id} className="page-figure" tabIndex={0} role="button"
                    aria-label={`Select ${p.name}`}
                    aria-current={activePhoto?.id === p.id ? "true" : undefined}
                    onClick={() => setActiveId(p.id)}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter" || ev.key === " ") {
                        ev.preventDefault(); setActiveId(p.id);
                      }
                    }}>
                    <EditedPreview photo={p} alt={p.name} fit={pageFit === "fit" ? "contain" : "cover"}
                      style={{ width: "100%", aspectRatio: perPage === 1 ? "4/3" : "1/1",
                        background: dark ? "#1B1B1B" : "#EFE7D8",
                        outline: activePhoto?.id === p.id ? "2px solid var(--copper)" : "none" }} />
                    {captions && <figcaption style={{ color: dark ? "var(--text-2)" : "#574E42" }}>
                      {p.caption || p.name}</figcaption>}
                  </figure>
                ))}
              </div>
            </div>
          ))}
        </div>
        {pages.length > previewLimit && (
          <p className="hint-text" style={{ textAlign: "center" }}>
            Showing {previewLimit} of {pages.length} pages to keep previews fast.{" "}
            <button className="filter-btn" onClick={() => setPreviewLimit((n) => n + 12)}>
              Show more pages</button>
          </p>)}
      </div>
    );
  };

  const bookCenter = (
    <main className="main" style={{ overflow: "auto", minWidth: 0 }}>
      <div className="main-head"><h2>Book</h2>
        <span className="sub">{bookTitle} · {plural(workingSet.length, "photo")} · {PAPER[bookPaper].label}</span></div>
      {deliverTabs}
      <div style={{ maxWidth: 340, margin: "0 auto 20px", textAlign: "center" }}>
        <div style={{ background: "#FFFDF8", border: "1px solid var(--divider)",
          aspectRatio: `${PAPER[bookPaper].w}/${PAPER[bookPaper].h}`, padding: "8%", color: "#2B2620",
          display: "flex", flexDirection: "column" }}>
          {workingSet[0] && <EditedPreview photo={workingSet[0]} alt={workingSet[0].name}
            fit={pageFit === "fit" ? "contain" : "cover"}
            style={{ width: "100%", flex: 1, minHeight: 0, background: "#EFE7D8" }} />}
          <div style={{ fontFamily: "Georgia, serif", fontSize: 20, marginTop: 12 }}>{bookTitle}</div>
          <div style={{ fontSize: 11, letterSpacing: ".14em", textTransform: "uppercase", color: "#7A6F61" }}>Cover</div>
        </div>
      </div>
      {pagePreview(workingSet, bookPerPage, PAPER[bookPaper], bookCaptions, false)}
    </main>
  );

  const slideshowCenter = () => {
    const set = workingSet;
    const idx = set.length ? ((showIndex % set.length) + set.length) % set.length : 0;
    const photo = set[idx];
    return (
      <main className="main" style={{ overflow: "auto", minWidth: 0 }}>
        <div className="main-head"><h2>Slideshow</h2>
          <span className="sub">{set.length ? plural(set.length, "photo") : "No photos"} · {showInterval}s interval</span></div>
        {deliverTabs}
        <div className="fit-fill" role="group" aria-label="Slideshow photo fit">
          {(["fit", "fill"] as const).map((f) => (
            <button key={f} className={pageFit === f ? "on" : ""} aria-pressed={pageFit === f}
              onClick={() => setPageFit(f)}>{f === "fit" ? "Fit" : "Fill"}</button>
          ))}
          <span className="hint-text">{pageFit === "fit" ? "Whole photo, letterboxed" : "Fills the stage, cropped"}</span>
        </div>
        <div ref={stageRef} style={{ background: "#0E0E0E", border: "1px solid var(--line)", borderRadius: 0,
          minHeight: "min(62dvh, 640px)", display: "flex", flexDirection: "column", alignItems: "center",
          justifyContent: "center", padding: 18, position: "relative" }}>
          {photo ? <>
            <EditedPreview key={photo.id} photo={photo} alt={photo.name}
              fit={pageFit === "fit" ? "contain" : "cover"} maxDim={1600}
              style={pageFit === "fit"
                ? { maxWidth: "100%", maxHeight: "54dvh" }
                : { width: "100%", height: "54dvh" }} />
            {showCaptions && (photo.caption || photo.name) && (
              <div style={{ marginTop: 14, fontFamily: "Georgia, serif", fontSize: 19, color: "#F1E8D8", textAlign: "center" }}>
                {photo.caption || photo.name}</div>
            )}
          </> : <p className="hint-text">Select photos in Cull to build a slideshow.</p>}
        </div>
        <div className="row wrap" style={{ justifyContent: "center", marginTop: 14 }}>
          <button className="icon-btn" aria-label="Previous" onClick={() => setShowIndex(idx - 1)}><I d={icon.prev} size={15} /></button>
          <button className="btn small" onClick={() => setShowPlaying(!showPlaying)}>
            <I d={showPlaying ? icon.pause : icon.play} size={15} /> {showPlaying ? "Pause" : "Play"}</button>
          <button className="icon-btn" aria-label="Next" onClick={() => setShowIndex(idx + 1)}><I d={icon.next} size={15} /></button>
          <button className="icon-btn" onClick={() => stageRef.current?.requestFullscreen?.().catch(() => say("Fullscreen was blocked by the browser."))}>
            <I d={icon.expand} size={15} /> Fullscreen</button>
        </div>
        {set.length > 1 && (
          <div style={{ height: 4, background: "var(--line)", borderRadius: 99, marginTop: 14, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${((idx + 1) / set.length) * 100}%`, background: "var(--accent)" }} />
          </div>
        )}
      </main>
    );
  };

  const printCenter = (
    <main className="main" style={{ overflow: "auto", minWidth: 0 }}>
      <div className="main-head"><h2>{deliverTab === "export" ? "Export" : "Print"}</h2>
        <span className="sub">{deliverTab === "export"
          ? plural(workingSet.length, "photo")
          : `${PAPER[printPaper].label} · ${printTemplate === "contact" ? "contact sheet" : printTemplate} · ${plural(workingSet.length, "photo")}`}</span></div>
      {deliverTabs}
      {deliverTab === "export" ? exportFields
        : pagePreview(workingSet, printTemplate === "single" ? 1 : printTemplate === "two" ? 2 : 12,
            PAPER[printPaper], printCaptions, false)}
    </main>
  );

  /* right panels for Map / Book / Slideshow / Print */
  const moduleRight = () => {
    if (module === "library") return libraryRight();
    if (!activePhoto && module !== "book" && module !== "print")
      return <p className="side-note">Add a photo first.</p>;
    if (module === "map" && activePhoto) {
      const photo = activePhoto; const gps = gpsOf(photo);
      return (
        <>
          <EditedPreview photo={photo} alt={photo.name} fit="contain"
            style={{ width: "100%", aspectRatio: "4/3", background: "var(--canvas)", border: "1px solid var(--divider)" }} />
          <Section title="Location" defaultOpen={true}>
            <p className="hint-text" style={{ marginTop: 0 }}>
              {gps ? `Current: ${gps.lat.toFixed(5)}, ${gps.lon.toFixed(5)}` : "No GPS on this photo yet."}</p>
            <div className="field"><label htmlFor="gps-lat">Latitude (-90 to 90)</label>
              <input id="gps-lat" inputMode="decimal" autoComplete="off" value={gpsLat}
                placeholder={gps ? String(gps.lat) : "e.g. 40.7128"}
                onChange={(e) => setGpsLat(e.target.value)} /></div>
            <div className="field"><label htmlFor="gps-lon">Longitude (-180 to 180)</label>
              <input id="gps-lon" inputMode="decimal" autoComplete="off" value={gpsLon}
                placeholder={gps ? String(gps.lon) : "e.g. -74.0060"}
                onChange={(e) => setGpsLon(e.target.value)} /></div>
            <div className="chip-row">
              <button className="btn small" onClick={() => {
                /* Blank is not zero: both fields must be typed (or filled
                   by Use my location) before anything is saved. */
                if (!gpsLat.trim() || !gpsLon.trim()) {
                  say("Enter both latitude and longitude, or use Use my location. Blank fields are not saved as 0, 0."); return;
                }
                const lat = Number(gpsLat), lon = Number(gpsLon);
                if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
                  say("Enter a latitude between -90 and 90 and a longitude between -180 and 180."); return;
                }
                patchPhoto(photo.id, { gps: { lat, lng: lon } });
                say(`Location set for “${photo.name}”.`);
              }}><I d={icon.pin} size={14} /> Set GPS</button>
              <button className="aspect-btn" onClick={() => {
                if (!navigator.geolocation) { say("This browser has no geolocation."); return; }
                navigator.geolocation.getCurrentPosition(
                  (pos) => { setGpsLat(pos.coords.latitude.toFixed(6)); setGpsLon(pos.coords.longitude.toFixed(6));
                    say("Your current location filled in — tap Set GPS to save it on this photo."); },
                  () => say("Location permission was denied, so nothing was filled in."));
              }}>Use my location</button>
              {gps && <button className="aspect-btn" onClick={() => {
                patchPhoto(photo.id, { gps: null }); setGpsLat(""); setGpsLon("");
                say("GPS removed from this photo."); }}>
                Remove GPS</button>}
            </div>
          </Section>
          <Section title="Metadata" defaultOpen={false}>
            <p className="hint-text" style={{ marginTop: 0 }}>{photo.name}
              {cameraName(px(photo).exif?.make, px(photo).exif?.model) ? ` · ${cameraName(px(photo).exif?.make, px(photo).exif?.model)}` : ""}
              {px(photo).exif?.dateTime ? ` · ${fmtDate(px(photo).exif.dateTime)}` : ""}</p>
            <button className="aspect-btn" onClick={() => goModule("develop")}>
              <I d={icon.sliders} size={13} /> Open in Edit</button>
          </Section>
        </>
      );
    }
    if (module === "book") return (
      <>
        <Section title="Book" defaultOpen={true}>
          <p className="hint-text" style={{ marginTop: 0 }}>
            {plural(workingSet.length, "photo")}, {bookPerPage} per page, plus a cover.
            {" "}{Math.ceil(workingSet.length / bookPerPage) + (workingSet.length ? 1 : 0)} pages total.</p>
          <button className="btn block" onClick={exportBookPdf} disabled={Boolean(busy) || !workingSet.length}>
            <I d={icon.download} size={15} /> {busy || "Export book PDF"}</button>
        </Section>
        {activePhoto && <Section title="Active Photo Caption" defaultOpen={true}>
          <div className="field"><label htmlFor="book-caption">Caption for {activePhoto.name}</label>
            <input id="book-caption" value={activePhoto.caption} placeholder="Caption for the book page"
              onChange={(e) => patchPhoto(activePhoto.id, { caption: e.target.value })} /></div>
        </Section>}
      </>
    );
    if (module === "slideshow") {
      const set = workingSet;
      const idx = set.length ? ((showIndex % set.length) + set.length) % set.length : 0;
      const photo = set[idx];
      return (
        <>
          <Section title="Slideshow" defaultOpen={true}>
            <Range label="Interval" value={showInterval} min={1} max={30} fmt={(v) => v + "s"} onChange={setShowInterval} />
            <button aria-pressed={showCaptions} className={`check-row ${showCaptions ? "on" : ""}`} onClick={() => setShowCaptions(!showCaptions)}>
              <span className="box">{showCaptions && <I d={icon.check} size={13} />}</span>Show captions</button>
            <button aria-pressed={showPlaying} className={`check-row ${showPlaying ? "on" : ""}`} onClick={() => setShowPlaying(!showPlaying)}>
              <span className="box">{showPlaying && <I d={icon.check} size={13} />}</span>Auto-play</button>
          </Section>
          {photo && <Section title="Current Caption" defaultOpen={true}>
            <div className="field"><label htmlFor="show-caption">Caption for {photo.name}</label>
              <input id="show-caption" value={photo.caption} placeholder="Caption shown under this photo"
                onChange={(e) => patchPhoto(photo.id, { caption: e.target.value })} /></div>
            <button className="aspect-btn" onClick={() => { setActiveId(photo.id); goModule("develop"); }}>
              <I d={icon.sliders} size={13} /> Edit this photo</button>
          </Section>}
        </>
      );
    }
    if (module === "print" && deliverTab === "export") return (
      <Section title="Export" defaultOpen={true}>
        <p className="hint-text" style={{ marginTop: 0 }}>
          {plural(workingSet.length, "photo")} ready. Originals stay untouched.</p>
        {activePhoto && <EditedPreview photo={activePhoto} alt={activePhoto.name} fit="contain"
          style={{ width: "100%", aspectRatio: "4/3", background: "var(--canvas)" }} />}
      </Section>
    );
    if (module === "print") return (
      <>
        <Section title="Print Job" defaultOpen={true}>
          <Range label="Margins" defaultValue={36} value={printMargin} min={12} max={96} fmt={(v) => `${(v / 72).toFixed(2)} in`}
            onChange={setPrintMargin} />
          <button aria-pressed={printCaptions} className={`check-row ${printCaptions ? "on" : ""}`} onClick={() => setPrintCaptions(!printCaptions)}>
            <span className="box">{printCaptions && <I d={icon.check} size={13} />}</span>Captions under photos</button>
          <div className="action-grid" style={{ marginTop: 10 }}>
            <button className="btn" onClick={() => exportPrintPdf(true)} disabled={Boolean(busy) || !workingSet.length}>
              <I d={icon.printer} size={15} /> Print…</button>
            <button className="btn ghost" onClick={() => exportPrintPdf(false)} disabled={Boolean(busy) || !workingSet.length}>
              <I d={icon.download} size={15} /> PDF</button>
          </div>
        </Section>
      </>
    );
    return null;
  };

  /* Centre keeps at least 480px: left panel collapses below 1200px,
     both panels become overlays below 1000px instead of squeezing it. */
  const leftInline = winW >= 1200 && !layout.leftHide;
  const leftOverlay = winW < 1200 && leftOpen;
  const rightInline = winW >= 1000 && !layout.rightHide;
  const rightOverlay = winW < 1000 && rightOpen;
  const rightEff = rightInline
    ? Math.min(layout.rightW, Math.max(260, winW - 480 - (leftInline ? layout.leftW : 0) - 12)) : 0;
  const leftEff = leftInline
    ? Math.min(layout.leftW, Math.max(180, winW - 480 - rightEff - 12)) : 0;
  const panelStyle = (side: "left" | "right"): React.CSSProperties => isMobile ? {
    position: "fixed", left: 0, right: 0, bottom: 0, top: "auto", width: "100%",
    maxHeight: "86dvh", zIndex: 56, overflow: "auto",
    padding: "10px 16px calc(26px + env(safe-area-inset-bottom))",
    background: side === "left" ? "var(--panel-left)" : "var(--panel-right)",
    borderTop: "1px solid var(--line)", borderRadius: "22px 22px 0 0",
    boxShadow: "0 -18px 50px rgba(0,0,0,.6)",
  } as React.CSSProperties : (side === "left" ? leftOverlay : rightOverlay) ? {
    position: "fixed", top: 44, bottom: 0, zIndex: 56, overflow: "auto",
    width: "min(320px, 88vw)", padding: "14px 14px 30px",
    left: side === "left" ? 0 : undefined, right: side === "right" ? 0 : undefined,
    background: "var(--panel)", boxShadow: "0 18px 50px rgba(0,0,0,.5)",
    borderRight: side === "left" ? "1px solid var(--divider)" : undefined,
    borderLeft: side === "right" ? "1px solid var(--divider)" : undefined,
  } as React.CSSProperties : {
    overflow: "auto", minHeight: 0, padding: "16px 14px 30px",
    background: side === "left" ? "var(--panel-left)" : "var(--panel-right)",
    borderRight: side === "left" ? "1px solid var(--divider)" : undefined,
    borderLeft: side === "right" ? "1px solid var(--divider)" : undefined,
  };

  return (
    <div className={`shell module-${module} ${isMobile ? "is-mobile" : ""} ${selectedIds.length > 0 && module === "library" ? "has-bulk" : ""} ${leftOpen || rightOpen || moreOpen ? "overlay-open" : ""}`} style={{ height: "100dvh", overflow: "hidden" }}>
      {/* module bar: identity plate left, modules right (Classic arrangement) */}
      {!layout.barsHide && (<header className="topbar lr-topbar">
        <div className="brand"><div className="brand-mark"><LogoMark size={26} /></div>
          <h1>Darkroom</h1></div>
        <nav className="module-picker stage-switch" aria-label="Workspace" onKeyDown={groupKeys}>
          {([["library", "Cull", "G"], ["develop", "Edit", "D"], ["print", "Deliver", ""]] as const).map(([id, label, key]) => {
            const active = id === "print"
              ? ["print", "book", "slideshow"].includes(module)
              : module === id;
            return (
              <button key={id} className={active ? "on" : ""} aria-current={active ? "page" : undefined}
                title={key ? `${label} (${key})` : label}
                onClick={() => goModule(id as Module)}>{label}</button>
            );
          })}
        </nav>
        <div className="top-actions">
          <div className="search top-search"><I d={icon.search} size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Search" aria-label="Search photos" /></div>
          <button className="icon-btn top-icon import-btn" onClick={() => fileRef.current?.click()}
            disabled={Boolean(busy)} title="Import (I)" aria-label="Import">
            <I d={icon.upload} size={15} /><span className="btn-label">{busy || "Import"}</span></button>
          <button className="icon-btn top-icon" onClick={openDeliverExport}
            disabled={!lib.photos.length} title="Export" aria-label="Export">
            <I d={icon.download} size={15} /><span className="btn-label">Export</span></button>
          <div className="more-wrap" ref={moreRef}>
            <button ref={moreBtnRef} className={`icon-btn top-icon more-btn ${module === "map" ? "on" : ""}`}
              aria-label="More" aria-haspopup="dialog" aria-expanded={moreOpen}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && !moreOpen) {
                  e.preventDefault(); setMoreOpen(true);
                  requestAnimationFrame(() => moreRef.current
                    ?.querySelector<HTMLElement>(".more-menu button")?.focus());
                }
              }}
              onClick={() => setMoreOpen(!moreOpen)}>
              <I d={icon.more} size={17} /><span className="btn-label">More</span></button>
            {moreOpen && (
              <div className="more-menu" role="dialog" aria-label="More options" onKeyDown={groupKeys}>
                <div className="more-status" title={mode === "cloud"
                  ? "Photos are stored privately and sync to Darkroom."
                  : "Photos are saved only in this browser on this device."}>
                  <span className="dot" />
                  {!online ? "Offline" : mode === "cloud" ? (saveState || "Synced") : "On this device only"}
                </div>
                {clipboard.length > 0 && (
                  <button onClick={() => { duplicateInto(clipboard, activeCollection?.id || null); setMoreOpen(false); }}>
                    <I d={icon.paste} size={14} /> Paste {clipboard.length}</button>
                )}
                <div className="more-label">Layout</div>
                <button onClick={() => {
                  if (winW >= 1200) setLayout((l) => ({ ...l, leftHide: !l.leftHide }));
                  else { setLeftOpen(!leftOpen); setRightOpen(false); }
                  setMoreOpen(false);
                }}>
                  <I d={icon.panel} size={14} /> {leftInline || leftOverlay ? "Hide left panel" : "Show left panel"}</button>
                <button onClick={() => {
                  if (winW >= 1000) setLayout((l) => ({ ...l, rightHide: !l.rightHide }));
                  else { setRightOpen(!rightOpen); setLeftOpen(false); }
                  setMoreOpen(false);
                }}>
                  <I d={icon.sliders} size={14} /> {rightInline || rightOverlay ? "Hide right panel" : "Show right panel"}</button>
                <button aria-pressed={layout.filmHide}
                  onClick={() => setLayout((l) => ({ ...l, filmHide: !l.filmHide }))}>
                  <I d={icon.image} size={14} /> {layout.filmHide ? "Show filmstrip" : "Hide filmstrip"}</button>
                <button onClick={() => {
                  setLayout({ leftW: 240, rightW: 320, filmH: 48, leftHide: false, rightHide: false, barsHide: false, filmHide: false });
                  setLeftOpen(false); setRightOpen(false); setMoreOpen(false);
                }}><I d={icon.panel} size={14} /> Reset layout</button>
                <div className="more-label">Theme</div>
                <div className="more-theme">{themeToggle}</div>
                <div className="more-label">Go to</div>
                <button onClick={() => goModule("map")}>
                  <I d={icon.pin} size={14} /> Map{module === "map" ? " (current)" : ""}</button>
                <button onClick={() => goModule("book")}>
                  <I d={icon.book} size={14} /> Book{module === "book" ? " (current)" : ""}</button>
                <button onClick={() => goModule("slideshow")}>
                  <I d={icon.play} size={14} /> Slideshow{module === "slideshow" ? " (current)" : ""}</button>
                {user?.isOwner && (
                  <a href="https://sabrina-photography.vercel.app/admin"
                    target="_blank" rel="noreferrer" onClick={() => setMoreOpen(false)}>
                    <I d={icon.image} size={14} /> Portfolio</a>
                )}
                <button onClick={() => { setMoreOpen(false); setTourOpen(true); }}>
                  <I d={icon.play} size={14} /> Walkthrough</button>
                <div className="more-label">Account</div>
                <div className="more-status">
                  {user?.legacy ? "Current Darkroom password (not claimed yet)"
                    : user ? `${user.email}${user.isOwner ? " · owner" : ""}` : ""}
                </div>
                {user?.legacy && (
                  <button onClick={() => { setMoreOpen(false); lock(); setAuthMode("claim"); }}>
                    <I d={icon.lock} size={14} /> Claim owner library</button>
                )}
                {user && !user.legacy && !guestDemo && (
                  <button onClick={openAccount}>
                    <I d={icon.lock} size={14} /> Account settings</button>
                )}
                <button onClick={() => { setMoreOpen(false); lock(); }}>
                  <I d={icon.lock} size={14} /> {guestDemo ? "Exit demo" : "Log out"}</button>
              </div>
            )}
          </div>
        </div>
        <input ref={fileRef} type="file" multiple hidden
          accept={`image/*,${RAW_ACCEPT},.heic,.heif,.tif,.tiff,.bmp`}
          onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
        <input ref={cameraRef} type="file" hidden accept="image/*" {...({ capture: "environment" } as any)}
          onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
        <input ref={catalogRef} type="file" hidden accept="application/json,.json"
          onChange={(e) => { if (e.target.files?.[0]) importCatalog(e.target.files[0]); e.target.value = ""; }} />
      </header>)}
      {layout.barsHide && <button className="bars-show" aria-label="Show top and bottom bars (T)" title="Show bars (T)"
        onClick={() => setLayout((l) => ({ ...l, barsHide: false }))}>▾</button>}

      {(leftOverlay || rightOverlay) && (
        <div className="sheet-scrim" aria-hidden="true"
          onClick={() => { setLeftOpen(false); setRightOpen(false); }} />
      )}
      {/* middle: left panel / centre / right panel */}
      {module === "develop" && activePhoto ? (
        <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
          <Editor photo={activePhoto} collections={collections} activeCollection={activeCollection}
            presets={lib.presets} mode={mode}
            filmstrip={visible.length ? visible : lib.photos}
            onSelectPhoto={setActiveId} settingsClipboard={settingsClipboard}
            onCopySettings={(edits) => { setSettingsClipboard(JSON.parse(JSON.stringify(edits))); say("Settings copied. Open another photo and paste them there."); }}
            syncCount={selectedIds.filter((id) => id !== activePhoto.id).length}
            onSyncSettings={(edits, groups) => {
              const ids = selectedIds.filter((id) => id !== activePhoto.id);
              if (!ids.length) { say("Select photos in Cull first, then Sync applies this photo's settings to them."); return; }
              if (!groups.length) { say("Tick at least one setting group to sync."); return; }
              setLib((l) => ({ ...l, photos: l.photos.map((ph) => ids.includes(ph.id)
                ? { ...ph, edits: applySyncGroups(edits, ph.edits, groups) } : ph) }));
              const labels = SYNC_GROUPS.filter((g) => groups.includes(g.id)).map((g) => g.label);
              say(`Synced ${labels.join(", ")} to ${ids.length} photo${ids.length === 1 ? "" : "s"}. Everything else stayed with each photo.`);
            }}
            onSavePreset={savePreset} onDeletePreset={deletePreset} onImportPresets={importPresets}
            leftExtra={snapshotsHistory(activePhoto)}
            rightExtra={<>{isMobile && <Section title="Snapshots and History" defaultOpen={false}>{snapshotsHistory(activePhoto)}</Section>}{enhancePanel(activePhoto)}</>}
            onSetCollectionCover={(collection) => {
              const e = normalizeEdits(activePhoto.edits);
              saveCoverCrop({ targetType: "collection", targetId: collection.id, targetName: collection.name,
                photoId: activePhoto.id, focalX: e.focalX, focalY: e.focalY, zoom: Math.min(2.5, e.zoom),
                syncState: "local", updatedAt: Date.now() });
              say(`Cover crop for ${collection.name} set from this photo. Stored ${mode === "cloud" ? "in Darkroom" : "on this device"}.`);
            }}
            publishPanel={publishPanelFor([activePhoto], "this photo", true)}
            onClose={() => setModule("library")}
            onPatch={(patch) => patchPhoto(activePhoto.id, patch)}
            onToggleCollection={(cid, on) => on ? addToCollection([activePhoto.id], cid) : removeFromCollection([activePhoto.id], cid)}
            onCopy={() => { setClipboard([activePhoto.id]); say("Copied. Open a collection and paste to place a copy there."); }}
            onDuplicate={() => duplicateInto([activePhoto.id], activeCollection?.id || null, true)}
            onExport={() => exportPhoto(activePhoto)}
            onDelete={() => { deletePhotos([activePhoto.id]); setModule("library"); }}
            say={say} layout={layout} setLayout={setLayout} dragLayout={dragLayout}
            resizeKeys={resizeKeys} isMobile={isMobile} winW={winW}
            leftOpen={leftOpen} rightOpen={rightOpen} setLeftOpen={setLeftOpen} setRightOpen={setRightOpen} />
        </div>
      ) : (
        <div className="lr-grid" style={{ flex: 1, minHeight: 0, display: "grid",
          gridTemplateColumns: `${leftEff}px ${leftInline && winW >= 1400 ? 6 : 0}px minmax(min(480px,100%),1fr) ${rightInline ? 6 : 0}px ${rightEff}px` }}>
          {(leftInline || leftOverlay) && (
            <aside ref={leftSheetRef} className="sidebar panel-left"
              style={{ ...panelStyle("left"), maxHeight: isMobile ? "86dvh" : undefined }}
              {...(leftOverlay ? { role: "dialog", "aria-modal": true, tabIndex: -1 } : {})}
              aria-label={`${module} panels`}>
              {(isMobile || leftOverlay) && <><span className="sheet-grab" aria-hidden="true" />
                <button className="icon-btn sheet-close" onClick={() => setLeftOpen(false)}>
                  <I d={icon.x} size={15} /> Close panels</button></>}
              {leftPanel()}
            </aside>
          )}
          {leftInline && winW >= 1400 && <div className="resize-handle vertical handle-left" role="separator" tabIndex={0}
            aria-orientation="vertical" aria-valuemin={180} aria-valuemax={400}
            aria-valuenow={layout.leftW} aria-valuetext={`${layout.leftW} pixels`}
            aria-label="Resize left panel" title="Drag or use arrow keys to resize · double-click to hide/show"
            onKeyDown={resizeKeys("leftW", 180, 400)}
            onPointerDown={dragLayout("leftW", 180, 400)}
            onDoubleClick={() => setLayout((l) => ({ ...l, leftHide: !l.leftHide }))}><span>{layout.leftHide ? "›" : "‹"}</span></div>}
          {module === "library" ? libraryCenter
            : module === "map" ? mapCenter()
            : module === "book" ? bookCenter
            : module === "slideshow" ? slideshowCenter()
            : module === "print" ? printCenter
            : <main className="main" style={{ overflow: "auto" }}><div className="empty">
                <I d={icon.image} size={32} /><h2>Nothing to edit yet</h2>
                <p>Import a photo in Cull, then come back to Edit.</p>
                <button className="btn" onClick={() => goModule("library")}>Go to Cull</button>
              </div></main>}
          {rightInline && <div className="resize-handle vertical handle-right" role="separator" tabIndex={0}
            aria-orientation="vertical" aria-valuemin={260} aria-valuemax={480}
            aria-valuenow={layout.rightW} aria-valuetext={`${layout.rightW} pixels`}
            aria-label="Resize right panel" title="Drag or use arrow keys to resize · double-click to hide/show"
            onKeyDown={resizeKeys("rightW", 260, 480, true)}
            onPointerDown={dragLayout("rightW", 260, 480, true)}
            onDoubleClick={() => setLayout((l) => ({ ...l, rightHide: !l.rightHide }))}><span>{layout.rightHide ? "‹" : "›"}</span></div>}
          {(rightInline || rightOverlay) && (
            <aside ref={rightSheetRef} className="panel-right" style={panelStyle("right")}
              {...(rightOverlay ? { role: "dialog", "aria-modal": true, tabIndex: -1 } : {})}
              aria-label={`${module} adjustments`}>
              {(isMobile || rightOverlay) && <><span className="sheet-grab" aria-hidden="true" />
                <button className="icon-btn sheet-close" onClick={() => setRightOpen(false)}>
                  <I d={icon.x} size={15} /> Close</button></>}
              {moduleRight()}
            </aside>
          )}
        </div>
      )}

      {/* filter bar + filmstrip, present in every module */}
      {!layout.barsHide && (<div className="bottom-dock" style={{ flex: "none", background: "var(--dock-bg)", borderTop: "1px solid var(--line)", padding: "0 14px 10px", ["--film-h" as any]: `${layout.filmH}px` }}>
        {!isMobile && <div className="resize-handle horizontal" role="separator" tabIndex={0}
          aria-orientation="horizontal" aria-valuemin={28} aria-valuemax={72}
          aria-valuenow={layout.filmH} aria-valuetext={`${layout.filmH} pixels`}
          aria-label="Resize filmstrip" title="Drag or use arrow keys to resize filmstrip"
          onKeyDown={resizeKeys("filmH", 28, 72, true)}
          onPointerDown={dragLayout("filmH", 28, 72, true)}><span aria-hidden="true">—</span></div>}
        <div className="filters dock-filters" style={{ margin: 0, gap: 7 }}>
          {(["all", "pick", "reject", "none"] as const).map((f) => (
            <button key={f} aria-pressed={flagFilter === f} className={`filter-btn ${flagFilter === f ? "on" : ""}`} onClick={() => setFlagFilter(f)}>
              {f === "all" ? "Every flag" : f === "pick" ? "Picks" : f === "reject" ? "Rejected" : "Unflagged"}</button>
          ))}
          <span className="filter-pop-wrap" ref={filterWrapRef}>
          <button ref={filterBtnRef} className={`filter-btn ${filtersOpen ? "on" : ""}`}
            aria-expanded={filtersOpen}
            aria-haspopup="dialog" onClick={(ev) => {
              const r = ev.currentTarget.getBoundingClientRect();
              setFilterPopPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 222)),
                bottom: Math.max(8, window.innerHeight - r.top + 6) });
              setFiltersOpen(!filtersOpen);
            }}>
            <I d={icon.sliders} size={13} /> Filter{activeFilterCount ? ` (${activeFilterCount})` : ""}</button>
          {filtersOpen && <span className="filter-pop" role="dialog" aria-label="Photo filters"
            style={filterPopPos ? { left: filterPopPos.left, bottom: filterPopPos.bottom } : undefined}>
          <div className="select-wrap"><select value={minRating} onChange={(e) => setMinRating(Number(e.target.value))} aria-label="Minimum rating">
            <option value={0}>Any rating</option><option value={1}>1 star and up</option><option value={3}>3 stars and up</option>
            <option value={4}>4 stars and up</option><option value={5}>5 stars only</option></select></div>
          <div className="select-wrap"><select value={labelFilter} onChange={(e) => setLabelFilter(e.target.value)} aria-label="Color label">
            <option value="">Any label</option>
            {LABELS.map(([name]) => <option key={name} value={name}>{name[0].toUpperCase() + name.slice(1)}</option>)}
            </select></div>
          {filterOptions.cameras.length > 0 && <div className="select-wrap"><select value={cameraFilter} onChange={(e) => setCameraFilter(e.target.value)} aria-label="Camera">
            <option value="">Any camera</option>
            {filterOptions.cameras.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>}
          {filterOptions.lenses.length > 0 && <div className="select-wrap"><select value={lensFilter} onChange={(e) => setLensFilter(e.target.value)} aria-label="Lens">
            <option value="">Any lens</option>
            {filterOptions.lenses.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>}
          <div className="select-wrap"><select value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} aria-label="Date">
            <option value="">Any date</option>
            {filterOptions.months.map((m) => <option key={m} value={m}>{m}</option>)}</select></div>
          {filterOptions.keywords.length > 0 && <div className="select-wrap"><select value={keywordFilter} onChange={(e) => setKeywordFilter(e.target.value)} aria-label="Keyword">
            <option value="">Any keyword</option>
            {filterOptions.keywords.map((k) => <option key={k} value={k}>{k}</option>)}</select></div>}
          <div className="select-wrap"><select value={sortMode} onChange={(e) => setSortMode(e.target.value as any)} aria-label="Sort photos">
            <option value="manual">My order</option><option value="newest">Newest first</option>
            <option value="name">Name</option><option value="rating">Highest rated</option></select></div>
          <button className="filter-btn" onClick={clearPhotoFilters}>Clear all</button>
          </span>}
          </span>
          {visible.length > 0 && (
            <button className="filter-btn"
              onClick={() => setSelected(selected.size === visible.length ? new Set() : new Set(visible.map((p) => p.id)))}>
              {selected.size === visible.length ? "Clear selection" : "Select all"}</button>
          )}
          {activePhoto && (() => { const ids = selectedIds.length ? selectedIds : [activePhoto.id];
            const armed = deleteArmed("dock", ids);
            return <button className="filter-btn" title="Delete (Delete key, press twice)"
              aria-label={armed ? `Confirm delete ${ids.length} photo${ids.length === 1 ? "" : "s"}` : "Delete"}
              onClick={() => armed ? deletePhotos(ids)
                : armDelete("dock", ids,
                  `Click Delete again to delete ${ids.length} photo${ids.length === 1 ? "" : "s"}.`)}>
              <I d={icon.trash} size={14} /> {armed ? "Delete again?" : "Delete"}</button>; })()}
          <button className="filter-btn" aria-pressed={layout.filmHide} title="Filmstrip (F)"
              onClick={() => setLayout((l)=>({...l,filmHide:!l.filmHide}))}>{layout.filmHide?"Show filmstrip":"Hide filmstrip"}</button>
          <span className="hint-text dock-count" style={{ marginLeft: "auto" }}>
            {visible.length} shown{selectedIds.length ? ` · ${selectedIds.length} selected` : ""}
            {activePhoto ? ` · ${activePhoto.name}` : ""}</span>
        </div>
        {!layout.filmHide && (() => {
          /* Windowed filmstrip: at most ~64 thumbs mount, with spacers
             keeping the scroll width honest for the whole catalog. */
          const itemW = winW <= 640 ? 66 : winW <= 900 ? 62
            : Math.round(Math.min(layout.filmH, 48) * 1.4);
          const count = Math.min(64, Math.ceil(winW / (itemW + 6)) + 20);
          const start = Math.min(Math.max(0, filmStart), Math.max(0, visible.length - count));
          const slice = visible.slice(start, start + count);
          return (
        <div ref={filmRef} className="filmstrip" role="group"
          aria-label={`Filmstrip, ${visible.length} photos`}
          style={{ borderTop: "none", padding: "8px 0 0" }}
          onScroll={(e) => {
            const next = Math.max(0, Math.floor(e.currentTarget.scrollLeft / (itemW + 6)) - 10);
            if (Math.abs(next - filmStart) > 4) setFilmStart(next);
          }}>
          {visible.length === 0 && <span className="hint-text" style={{ padding: "14px 2px" }}>
            Filmstrip is empty for this filter.</span>}
          {start > 0 && <span aria-hidden="true" style={{ flex: "none", width: start * (itemW + 6) - 6 }} />}
          {slice.map((ph) => (
            <button key={ph.id} className={`film-thumb ${activePhoto?.id === ph.id ? "on" : ""}`}
              aria-current={activePhoto?.id === ph.id ? "true" : undefined}
              style={{ height: winW <= 640 ? 52 : winW <= 900 ? 46 : Math.min(layout.filmH, 48),
                width: itemW, flex: "none",
                boxShadow: selected.has(ph.id) ? "0 0 0 2px var(--accent)" : undefined }}
              onClick={(e) => { setActiveId(ph.id);
                if (e.metaKey || e.ctrlKey) toggleSelect(ph.id); }}
              onDoubleClick={() => { setActiveId(ph.id); goModule("develop"); }}
              aria-label={`Photo ${ph.name}${selected.has(ph.id) ? ", selected" : ""}`}
              title={`${ph.name} — double-click to edit`}>
              <EditedPreview photo={ph} fit="contain" maxDim={240}
                srcOverride={!online && px(ph).smartPreview ? px(ph).smartPreview : undefined} />
              {ph.flag === "pick" && <span className="film-flag pick" />}
              {ph.flag === "reject" && <span className="film-flag reject" />}
              {edited(ph.edits) && <span className="film-flag" style={{ left: "auto", right: 4, background: "var(--accent)" }} />}
              {labelOf(ph) && <span className="film-flag" style={{ left: "auto", right: 16, background: LABELS.find(([n]) => n === labelOf(ph))?.[1] }} />}
              <span className="film-name">{ph.name}{ph.rating ? <> · <span className="film-stars" role="img" aria-label={`${ph.rating} of 5 stars`}>{Array.from({ length: ph.rating }, (_, i) => <I key={i} d={icon.star} size={9} fill />)}</span></> : ""}</span>
            </button>
          ))}
          {start + slice.length < visible.length &&
            <span aria-hidden="true" style={{ flex: "none",
              width: (visible.length - start - slice.length) * (itemW + 6) - 6 }} />}
        </div> ); })()}
      </div>)}

      {selectedIds.length > 0 && module === "library" && (
        <div className="bulk-bar">
          <span className="n">{selectedIds.length} selected</span>
          <button onClick={() => { setClipboard(selectedIds); say(`${selectedIds.length} copied. Open a collection and paste to place copies there.`); }}>
            <I d={icon.copy} size={14} /> Copy</button>
          <button className="bulk-secondary" onClick={() => duplicateInto(selectedIds, activeCollection?.id || null, true)}>
            <I d={icon.layers} size={14} /> Virtual copies</button>
          <select defaultValue="" aria-label="Add selected to collection" onChange={(e) => { if (e.target.value) { addToCollection(selectedIds, e.target.value); e.target.value = ""; } }}>
            <option value="">Add to collection…</option>
            {collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {activeCollection && <button onClick={() => { removeFromCollection(selectedIds, activeCollection.id); say(`Taken out of ${activeCollection.name}.`); }}>Take out</button>}
          {selectedIds.length > 1 && <button onClick={stackSelected}><I d={icon.layers} size={14} /> Stack</button>}
          <button className="bulk-secondary" onClick={unstackSelected}>Unstack</button>
          <button onClick={() => patchMany(selectedIds, { flag: "pick" })}><I d={icon.flag} size={14} /> Pick</button>
          <button onClick={() => patchMany(selectedIds, { flag: "reject" })}>Reject</button>
          <button className="bulk-secondary" onClick={() => makeSmartPreviews(lib.photos.filter((p) => selectedIds.includes(p.id)))}>
            <I d={icon.sparkle} size={14} /> Smart previews</button>
          <button aria-label={deleteArmed("bulk", selectedIds)
              ? `Confirm delete ${selectedIds.length} selected photos` : "Delete selected photos"}
            onClick={() => deleteArmed("bulk", selectedIds) ? deletePhotos(selectedIds)
              : armDelete("bulk", selectedIds,
                `Tap Delete again to delete ${selectedIds.length} selected photo${selectedIds.length === 1 ? "" : "s"}.`)}>
            <I d={icon.trash} size={14} /> {deleteArmed("bulk", selectedIds) ? "Tap again to delete" : "Delete"}</button>
          <button onClick={() => { setSelected(new Set()); setConfirmDelete(null); }} aria-label="Clear selection"><I d={icon.x} size={14} /></button>
        </div>
      )}


      {importPreview && (() => {
        const cols = isMobile ? 3 : 6, cell = isMobile ? 112 : 148, rowH = cell + 34;
        const rows = Math.ceil(importPreview.length / cols);
        const startRow = Math.max(0, Math.floor(importScroll / rowH) - 2);
        const endRow = Math.min(rows, startRow + Math.ceil(520 / rowH) + 4);
        const checked = importPreview.filter((x) => x.checked).length;
        const close = () => { importPreview.forEach((x) => x.url && URL.revokeObjectURL(x.url)); setImportPreview(null); };
        return (
        <div className="import-scrim">
          <div ref={importRef2} className="import-dialog" role="dialog" aria-modal="true"
            aria-labelledby="import-title" tabIndex={-1}>
            <div className="import-head">
              <h2 id="import-title">Import {plural(importPreview.length, "photo")}</h2>
              <span>{checked} selected</span>
              <button className="filter-btn" onClick={() => setImportPreview(importPreview.map((x) => ({ ...x, checked: true })))}>Check All</button>
              <button className="filter-btn" onClick={() => setImportPreview(importPreview.map((x) => ({ ...x, checked: false })))}>Uncheck All</button>
              <button className="mini-btn" aria-label="Close import" onClick={close}><I d={icon.x} size={16} /></button>
            </div>
            <div className="import-grid" onScroll={(e) => setImportScroll((e.target as HTMLDivElement).scrollTop)}>
              <div style={{ height: rows * rowH, position: "relative" }}>
                {importPreview.slice(startRow * cols, endRow * cols).map((x, i) => {
                  const idx = startRow * cols + i;
                  return (
                  <label key={idx} className={`import-cell ${x.checked ? "on" : ""}`}
                    style={{ left: (idx % cols) * (100 / cols) + "%", top: Math.floor(idx / cols) * rowH, width: 100 / cols + "%", height: rowH }}>
                    <span className="import-thumb">{x.url
                      ? <img src={x.url} alt="" loading="lazy" decoding="async" />
                      : <span className="import-raw">{x.file.name.split(".").pop()?.toUpperCase()}</span>}</span>
                    <span className="import-name"><input type="checkbox" checked={x.checked}
                      aria-label={`Import ${x.file.name}${x.dup ? ", duplicate" : ""}`}
                      onChange={() => setImportPreview(importPreview.map((y, j) => j === idx ? { ...y, checked: !y.checked } : y))} />
                      {x.file.name}{x.dup ? " · duplicate" : ""}</span>
                  </label> ); })}
              </div>
            </div>
            <div className="import-foot">
              <button className="btn ghost" onClick={close}>Cancel</button>
              <button className="btn" disabled={!checked}
                onClick={() => { const files = importPreview.filter((x) => x.checked).map((x) => x.file); close(); addFiles(files, undefined, true); }}>
                Import {checked} selected</button>
            </div>
          </div>
        </div> ); })()}
      {importProgress && (
        <div className="import-progress" role="status">
          <span>Importing {importProgress.done} / {importProgress.total}</span>
          <span className="import-bar"><span style={{ width: (importProgress.total ? importProgress.done / importProgress.total * 100 : 0) + "%" }} /></span>
          <button className="filter-btn" onClick={() => { importCancel.current = true; importGenRef.current++; }}>Cancel</button>
        </div>
      )}
      {showShortcuts && (
        <div className="shortcuts-scrim" onClick={() => setShowShortcuts(false)}>
          <div ref={shortcutsRef} className="shortcuts-card" role="dialog" aria-modal="true"
            aria-labelledby="shortcuts-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <h2 id="shortcuts-title">Keyboard shortcuts</h2>
            <dl>
              <div><dt>← →</dt><dd>Previous / next photo (Cull and Edit)</dd></div>
              <div><dt>0–5</dt><dd>Star rating, 0 clears (Cull and Edit)</dd></div>
              <div><dt>G / E / C / N</dt><dd>Grid / Single / Compare / Survey (Cull)</dd></div>
              <div><dt>P / X</dt><dd>Pick / reject (Cull and Edit)</dd></div>
              <div><dt>D / G</dt><dd>Open in Edit / back to Cull</dd></div>
              <div><dt>I</dt><dd>Import photos</dd></div>
              <div><dt>F</dt><dd>Show / hide filmstrip (Cull and Edit)</dd></div>
              <div><dt>Delete</dt><dd>Delete photo or selection, press twice to confirm</dd></div>
              <div><dt>\ (hold)</dt><dd>Show original in Edit</dd></div>
              <div><dt>Y</dt><dd>Cycle before/after: toggle, split, side by side (Edit)</dd></div>
              <div><dt>Shift + Y</dt><dd>Pin / unpin reference photo (Edit)</dd></div>
              <div><dt>F6</dt><dd>Hide / show side panels</dd></div>
              <div><dt>T</dt><dd>Hide / show top and bottom bars</dd></div>
              <div><dt>Slider arrows</dt><dd>Adjust; Shift for a bigger step, Home / End for the ends</dd></div>
              <div><dt>Shift + drag slider</dt><dd>Fine control</dd></div>
              <div><dt>Slider reset button</dt><dd>Reset that slider (double-click its label works too)</dd></div>
              <div><dt>Slider number</dt><dd>Drag to scrub, click or press Enter to type a value</dd></div>
              <div><dt>Photo arrows</dt><dd>With the photo focused: move focal point, crop, or compare split; + / − zoom</dd></div>
              <div><dt>Double-click photo</dt><dd>Zoom Fit / 100% (double-tap and pinch on touch)</dd></div>
              <div><dt>Esc</dt><dd>Close the open dialog, menu, sheet, or tool</dd></div>
              <div><dt>?</dt><dd>This overlay</dd></div>
            </dl>
            <button className="btn block" data-autofocus onClick={() => setShowShortcuts(false)}>Done</button>
          </div>
        </div>
      )}
      {accountOpen && user && !user.legacy && (
        <div className="shortcuts-scrim" onClick={() => setAccountOpen(false)}>
          <div ref={accountRef} className="shortcuts-card" role="dialog" aria-modal="true"
            aria-labelledby="account-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <h2 id="account-title">Account</h2>
            <p className="hint-text" style={{ marginTop: 0 }}>
              {user.email}{user.isOwner ? " \u00b7 owner" : ""}</p>
            {accountMsg && <div className="setup-note" role="status">{accountMsg}</div>}
            <form onSubmit={changeAccountPassword}>
              <div className="field"><label htmlFor="pw-current">Current password</label>
                <input id="pw-current" type="password" autoComplete="current-password" required
                  value={pwCurrent} onChange={(e) => setPwCurrent(e.target.value)} /></div>
              <div className="field"><label htmlFor="pw-new">New password (8+ characters)</label>
                <input id="pw-new" type="password" autoComplete="new-password" required
                  value={pwNew} onChange={(e) => setPwNew(e.target.value)} /></div>
              <div className="field"><label htmlFor="pw-confirm">Confirm new password</label>
                <input id="pw-confirm" type="password" autoComplete="new-password" required
                  value={pwConfirm} onChange={(e) => setPwConfirm(e.target.value)} /></div>
              <button className="btn block" type="submit" disabled={accountBusy}>
                Change password</button>
              <p className="hint-text">Changing your password signs out your other sessions.</p>
            </form>
            <h3>Sessions</h3>
            {sessions === null
              ? <p className="hint-text" role="status">Loading sessions…</p>
              : sessions.length === 0
                ? <p className="hint-text">No active sessions found.</p>
                : <ul style={{ margin: "0 0 14px", paddingLeft: 18 }}>
                    {sessions.map((sess) => (
                      <li key={sess.id} style={{ marginBottom: 6, fontSize: 13.5 }}>
                        {sess.current ? "This device" : "Another session"}
                        {" \u00b7 signed in "}
                        {sess.createdAt ? new Date(sess.createdAt).toLocaleDateString() : "unknown date"}
                        {sess.userAgent ? ` \u00b7 ${sess.userAgent.slice(0, 60)}` : ""}
                      </li>
                    ))}
                  </ul>}
            <div className="row wrap" style={{ gap: 8 }}>
              <button type="button" className="btn ghost" disabled={accountBusy}
                onClick={() => revokeAccountSessions("revoke-others")}>
                Sign out other sessions</button>
              <button type="button" className="btn danger" disabled={accountBusy}
                onClick={() => revokeAccountSessions("revoke-all")}>
                Sign out everywhere</button>
              <button type="button" className="btn ghost" data-autofocus
                onClick={() => setAccountOpen(false)}>Done</button>
            </div>
          </div>
        </div>
      )}
      {exportQueuePanel}
      <div aria-live="polite" aria-atomic="true">
        {toast.msg && <div key={toast.id} className="toast">{toast.msg}</div>}
      </div>
      {tourOpen && <Walkthrough onClose={closeTour} />}
    </div>
  );
}

/* ---------------- editor ---------------- */
type EditorTool = "none" | "focal" | "compare" | "crop" | "brush" | "heal" | "redeye" | "wb";
function Editor({ photo, collections, activeCollection, presets, mode, publishPanel, filmstrip,
  onSelectPhoto, settingsClipboard, onCopySettings, syncCount, onSyncSettings,
  onClose, onPatch, onToggleCollection, onCopy, onDuplicate, onExport, onDelete,
  onSavePreset, onDeletePreset, onImportPresets, onSetCollectionCover, say, leftExtra, rightExtra, layout, setLayout, dragLayout, resizeKeys, isMobile, winW, leftOpen, rightOpen, setLeftOpen, setRightOpen }: {
  layout: { leftW: number; rightW: number; filmH: number; leftHide: boolean; rightHide: boolean; barsHide: boolean; filmHide: boolean };
  setLayout: React.Dispatch<React.SetStateAction<{ leftW: number; rightW: number; filmH: number; leftHide: boolean; rightHide: boolean; barsHide: boolean; filmHide: boolean }>>;
  dragLayout: (key: "leftW" | "rightW" | "filmH", min: number, max: number, invert?: boolean) => (ev: React.PointerEvent) => void;
  resizeKeys: (key: "leftW" | "rightW" | "filmH", min: number, max: number, invert?: boolean) => (ev: React.KeyboardEvent) => void;
  isMobile: boolean; winW: number;
  leftOpen: boolean; rightOpen: boolean;
  setLeftOpen: (v: boolean) => void; setRightOpen: (v: boolean) => void;
  photo: Photo; collections: Collection[]; activeCollection: Collection | null;
  presets: Preset[]; mode: "device" | "cloud"; publishPanel: React.ReactNode;
  filmstrip: Photo[]; onSelectPhoto: (id: string) => void;
  settingsClipboard: Edits | null; onCopySettings: (e: Edits) => void;
  syncCount: number; onSyncSettings: (e: Edits, groups: SyncGroupId[]) => void;
  onClose: () => void; onPatch: (p: Partial<Photo>) => void;
  onToggleCollection: (id: string, on: boolean) => void;
  onCopy: () => void; onDuplicate: () => void; onExport: () => void; onDelete: () => void;
  onSavePreset: (name: string, edits: Edits) => void; onDeletePreset: (id: string) => void;
  onImportPresets: (raw: any) => void; onSetCollectionCover: (c: Collection) => void;
  leftExtra?: React.ReactNode; rightExtra?: React.ReactNode;
  say: (m: string) => void;
}) {
  const [ratio, setRatio] = useState(4 / 3);
  const [tool, setTool] = useState<EditorTool>("none");
  const cropStartEdits = useRef<Edits | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [zoomMode, setZoomMode] = useState<"fit" | "50" | "100">("fit");
  const [sheetH, setSheetH] = useState(42);
  const [histOpen, setHistOpen] = useState(false);
  const [comparePos, setComparePos] = useState(50);
  const [showOriginal, setShowOriginal] = useState(false);
  /* Before/after: toggle (click to flip), split (drag divider), side by side.
     Hold \\ still flashes the original in any mode. Y cycles the modes. */
  const [baMode, setBaMode] = useState<"off" | "toggle" | "split" | "side">("off");
  const [toggleOriginal, setToggleOriginal] = useState(false);
  const [pinned, setPinned] = useState<Photo | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncChecked, setSyncChecked] = useState<Set<SyncGroupId>>(
    () => new Set(SYNC_GROUPS.filter((g) => g.defaultOn).map((g) => g.id)));
  const applyBaMode = (mode: "off" | "toggle" | "split" | "side") => {
    setBaMode(mode);
    if (mode === "split") setTool("compare");
    else setTool((t) => t === "compare" ? "none" : t);
    if (mode === "toggle") setToggleOriginal(true);
  };
  const [navBox, setNavBox] = useState({ x: 0, y: 0, w: 100, h: 100 });
  const canvasRef = useRef<HTMLDivElement>(null);
  const compareWrapRef = useRef<HTMLSpanElement>(null);
  const compareBtnRef = useRef<HTMLButtonElement>(null);
  const syncRef = useRef<HTMLDivElement>(null);
  useFocusTrap(syncRef, syncOpen);
  useEffect(() => {
    if (!compareOpen) return;
    const close = (ev: PointerEvent) => {
      if (!compareWrapRef.current?.contains(ev.target as Node)) setCompareOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [compareOpen]);
  const panRef = useRef<{ x: number; y: number; sl: number; st: number; vx: number; vy: number; t: number } | null>(null);
  const startPan = (ev: React.PointerEvent) => {
    const el = canvasRef.current; if (!el) return false;
    if (!(ev.altKey || ev.button === 1)) return false;
    ev.preventDefault();
    panRef.current = { x: ev.clientX, y: ev.clientY, sl: el.scrollLeft, st: el.scrollTop, vx: 0, vy: 0, t: performance.now() };
    return true;
  };
  const movePan = (ev: React.PointerEvent) => {
    const el = canvasRef.current, pan = panRef.current;
    if (!el || !pan || !ev.buttons) return false;
    const now = performance.now(), dt = Math.max(1, now - pan.t);
    pan.vx = (ev.clientX - pan.x) / dt; pan.vy = (ev.clientY - pan.y) / dt;
    el.scrollLeft = pan.sl - (ev.clientX - pan.x);
    el.scrollTop = pan.st - (ev.clientY - pan.y);
    return true;
  };
  const endPan = () => {
    const el = canvasRef.current, pan = panRef.current;
    panRef.current = null;
    if (!el || !pan) return;
    let vx = pan.vx * 16, vy = pan.vy * 16;
    const glide = () => {
      if (Math.abs(vx) < 0.4 && Math.abs(vy) < 0.4) return;
      el.scrollLeft -= vx; el.scrollTop -= vy; vx *= 0.92; vy *= 0.92;
      requestAnimationFrame(glide);
    };
    glide();
  };
  useEffect(() => {
    const down = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement;
      if (ev.key === "Escape" && document.getElementById("account-title")) return;
      if (ev.key === "Escape" && syncOpen) {
        ev.preventDefault(); ev.stopPropagation(); setSyncOpen(false); return;
      }
      if (ev.key === "Escape" && compareOpen) {
        ev.preventDefault(); ev.stopPropagation(); setCompareOpen(false);
        compareBtnRef.current?.focus(); return;
      }
      if (ev.key === "Escape" && tool !== "none") {
        ev.preventDefault(); ev.stopPropagation();
        if (tool === "crop" && cropStartEdits.current) onPatch({ edits: cropStartEdits.current });
        cropStartEdits.current = null; setTool("none"); return;
      }
      if (isEditableTarget(ev.target) || modalOpen() || compareOpen) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (ev.key === "\\") setShowOriginal(true);
      else if (ev.repeat) return;
      else if (ev.key === "Y") {
        if (pinned) { setPinned(null); say("Reference unpinned."); }
        else { setPinned(JSON.parse(JSON.stringify(photo))); say(`Pinned ${photo.name} as the reference. Navigate to compare other photos beside it.`); }
      } else if (ev.key.toLowerCase() === "y") {
        const order = ["off", "toggle", "split", "side"] as const;
        applyBaMode(order[(order.indexOf(baMode) + 1) % order.length]);
      }
    };
    const up = (ev: KeyboardEvent) => { if (ev.key === "\\") setShowOriginal(false); };
    const blur = () => setShowOriginal(false);
    window.addEventListener("keydown", down, true); window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up); window.removeEventListener("blur", blur); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baMode, pinned, photo, syncOpen, compareOpen, tool]);
  /* Delete confirmation is bound to this photo and expires; moving to
     another photo disarms it. */
  const [confirming, setConfirming] =
    useState<{ id: string; expires: number } | null>(null);
  useEffect(() => { setConfirming(null); }, [photo.id]);
  useEffect(() => {
    if (!confirming) return;
    const t = setTimeout(() => setConfirming(null),
      Math.max(0, confirming.expires - Date.now()));
    return () => clearTimeout(t);
  }, [confirming]);
  const deleteArmedHere = Boolean(confirming && confirming.id === photo.id
    && confirming.expires > Date.now());
  const editorLeftRef = useRef<HTMLElement>(null);
  const editorRightRef = useRef<HTMLElement>(null);
  useFocusTrap(editorLeftRef, winW < 1200 && leftOpen);
  useFocusTrap(editorRightRef, winW < 1000 && rightOpen && !isMobile);
  const [advanced, setAdvanced] = useState({ key: "", url: "" });
  const [activeMaskId, setActiveMaskId] = useState<string | null>(null);
  const [brushSize, setBrushSize] = useState(8);
  const [healMode, setHealMode] = useState<"heal" | "clone" | "content">("heal");
  const [healSize, setHealSize] = useState(4);
  const [activeHealId, setActiveHealId] = useState<string | null>(null);
  const [presetName, setPresetName] = useState("");
  const [presetTab, setPresetTab] = useState<"looks" | "yours">("looks");
  const [activePreset, setActivePreset] = useState<{ id: string; name: string;
    base: Edits; target: Edits; amount: number } | null>(null);
  useEffect(() => { setActivePreset(null); }, [photo.id]);
  const [hslBand, setHslBand] = useState<HslBandName>("blue");
  const [soloSections, setSoloSections] = useState<boolean>(() => {
    try { return localStorage.getItem("darkroom-solo-sections") === "1"; } catch { return false; }
  });
  const [showClipping, setShowClipping] = useState(false);
  const [clip, setClip] = useState({ key: "", url: "" });
  const [showMaskOverlay, setShowMaskOverlay] = useState(false);
  const [maskOv, setMaskOv] = useState({ key: "", url: "" });
  const [activeComponentId, setActiveComponentId] = useState<string | null>(null);
  const [segBusy, setSegBusy] = useState("");
  const segAbortRef = useRef<AbortController | null>(null);
  const healOffsetRef = useRef<{ dx: number; dy: number } | null>(null);
  const [segChoices, setSegChoices] = useState<{ kind: MaskType; labels: SegLabelMask[] } | null>(null);
  useEffect(() => { setSegChoices(null); }, [photo.id]);
  const importRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const [gridMode, setGridMode] = useState<"thirds" | "golden" | "diagonal" | "none">("thirds");
  const cropDrag = useRef<{ corner: string; startX: number; startY: number; rect: { x: number; y: number; w: number; h: number } } | null>(null);
  /* Touch zoom/pan on the preview (mobile): pinch scales 1-4, one
     finger pans while zoomed, double-tap toggles 1x/2x. */
  const [touchZoom, setTouchZoom] = useState({ scale: 1, x: 0, y: 0 });
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; scale: number; cx: number; cy: number;
    x: number; y: number } | null>(null);
  const touchPanRef = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const [kbCursor, setKbCursor] = useState({ x: 50, y: 50 });
  useEffect(() => {
    setTouchZoom({ scale: 1, x: 0, y: 0 }); setKbCursor({ x: 50, y: 50 });
    pointersRef.current.clear(); pinchRef.current = null; touchPanRef.current = null;
  }, [photo.id]);
  const e = normalizeEdits(photo.edits);
  const setEdit = (patch: Partial<Edits>) => onPatch({ edits: { ...e, ...patch } });
  /* Preset/profile Amount: blend numeric settings between the edits from
     before the look was applied and the look itself (100 = full look). */
  const blendEdits = (base: any, target: any, t: number): any => {
    if (typeof base === "number" && typeof target === "number")
      return Math.round((base + (target - base) * t) * 100) / 100;
    if (Array.isArray(base) && Array.isArray(target) && base.length === target.length)
      return base.map((b, i) => blendEdits(b, target[i], t));
    if (base && target && typeof base === "object" && typeof target === "object") {
      const out: any = { ...target };
      for (const k of Object.keys(target)) {
        if (["masks", "heals", "redeye", "cropRect", "focalX", "focalY", "zoom", "rotate"].includes(k)) continue;
        if (k in base) out[k] = blendEdits(base[k], target[k], t);
      }
      return out;
    }
    return target;
  };
  const applyLook = (id: string, name: string, target: Edits, extra?: Record<string, unknown>) => {
    nextHistoryLabel = `Preset \u201c${name}\u201d applied`;
    setActivePreset({ id, name, base: JSON.parse(JSON.stringify(e)),
      target: JSON.parse(JSON.stringify(target)), amount: 100 });
    onPatch({ edits: target, ...(extra || {}) } as Partial<Photo>);
    say(`\u201c${name}\u201d applied. Drag Amount to dial it back.`);
  };
  const [autoBusy, setAutoBusy] = useState(false);
  const runAutoGrade = async () => {
    if (autoBusy || !photo.src) return;
    setAutoBusy(true);
    try {
      const [{ analyzePixels, autoGradeEdits }, img] = await Promise.all([
        import("@/lib/autograde"), loadImage(photo.src)]);
      const w = 256, h = Math.max(1, Math.round(256 * img.naturalHeight / Math.max(1, img.naturalWidth)));
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0, w, h);
      const stats = analyzePixels(ctx.getImageData(0, 0, w, h).data,
        { width: w, height: h,
          crop: cropFractionsFor(e, img.naturalWidth / Math.max(1, img.naturalHeight)) });
      applyLook("auto-grade", "Auto grade", autoGradeEdits(e, stats));
    } catch { say("Auto grade could not read this photo."); }
    finally { setAutoBusy(false); }
  };
  const setPresetAmount = (amount: number) => {
    if (!activePreset) return;
    setActivePreset({ ...activePreset, amount });
    onPatch({ edits: normalizeEdits(blendEdits(activePreset.base, activePreset.target, amount / 100)) });
  };
  const activateTool = (next: EditorTool) => {
    if (next === tool) {
      if (tool === "crop" && cropStartEdits.current) onPatch({ edits: cropStartEdits.current });
      cropStartEdits.current = null; setTool("none"); return;
    }
    if (tool === "crop" && cropStartEdits.current) onPatch({ edits: cropStartEdits.current });
    cropStartEdits.current = next === "crop" ? JSON.parse(JSON.stringify(e)) : null;
    setTool(next);
  };
  const finishTool = () => {
    if (tool === "crop" && e.aspect === "free" && e.cropRect
      && e.cropRect.x <= 0.1 && e.cropRect.y <= 0.1
      && e.cropRect.w >= 99.9 && e.cropRect.h >= 99.9) {
      setEdit({ aspect: "original", cropRect: null, zoom: 1 });
    }
    cropStartEdits.current = null; setTool("none");
  };
  const cancelCrop = () => {
    if (cropStartEdits.current) onPatch({ edits: cropStartEdits.current });
    cropStartEdits.current = null; setTool("none");
  };
  /* The frame every view shows: a free cropRect has its own aspect
     (rect % of a ratio-shaped image), otherwise the chosen aspect. */
  const previewAspect = e.aspect === "free" && e.cropRect
    ? (e.cropRect.w / Math.max(1, e.cropRect.h)) * ratio
    : aspectValue(e.aspect) || ratio;
  const activeMask = e.masks.find((m) => m.id === activeMaskId) || e.masks[0] || null;
  const activeHeal = e.heals.find((h) => h.id === activeHealId) || e.heals[e.heals.length - 1] || null;
  const activeComponent: MaskComponent | null =
    activeMask?.components?.find((c) => c.id === activeComponentId) || null;
  const editsKey = JSON.stringify(e);
  const srcTag = `${photo.src.length}:${photo.src.slice(0, 48)}:${photo.src.slice(-48)}`;
  const advancedKey = `${photo.id}|${srcTag}|${tool}|${editsKey}`;
  const advancedUrl = advanced.key === advancedKey ? advanced.url : "";
  const clipKey = `${photo.id}|${srcTag}|${editsKey}`;
  const clipUrl = clip.key === clipKey ? clip.url : "";

  /* One shared renderer: Edit's main preview is renderEdited -- the same
     function Cull, filmstrip, Print, Book, Slideshow and export use --
     whenever the photo is edited at all, so crop and color match in
     every view. The CSS-filtered original underneath is only the instant
     placeholder while the canvas render lands (and the full frame the
     crop tool draws on). */
  useEffect(() => {
    const editedNow = e.exposure !== 0 || e.contrast !== 0 || e.saturation !== 0
      || e.zoom !== 1 || e.aspect !== "original" || Boolean(e.cropRect)
      || hasAdvancedEdits(e);
    if (!editedNow) { setAdvanced({ key: advancedKey, url: "" }); return; }
    let alive = true;
    const t = setTimeout(() => {
      /* Crop shows the whole frame with every non-crop edit applied, so
         the frame can be placed over the finished-looking photo. */
      const renderEdits = tool === "crop"
        ? { ...e, aspect: "original" as const, zoom: 1, cropRect: null, straighten: 0 }
        : e;
      renderEdited({ ...photo, edits: renderEdits }, 1100)
        .then(({ dataUrl }) => { if (alive) setAdvanced({ key: advancedKey, url: dataUrl }); })
        .catch(() => { if (alive) setAdvanced({ key: advancedKey, url: "" }); });
    }, 160);
    return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo.src, editsKey, tool]);

  /* Clipping warnings painted on the photo: red = clipped highlights,
     blue = clipped shadows (any channel at the rail). */
  useEffect(() => {
    if (!showClipping) { setClip({ key: clipKey, url: "" }); return; }
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const { dataUrl } = await renderEdited({ ...photo, edits: e }, 720);
        const img = await loadImage(dataUrl);
        const c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const x = c.getContext("2d")!; x.drawImage(img, 0, 0);
        const d = x.getImageData(0, 0, c.width, c.height);
        for (let i = 0; i < d.data.length; i += 4) {
          const r = d.data[i], g = d.data[i + 1], b = d.data[i + 2];
          if (r >= 253 || g >= 253 || b >= 253) { d.data[i] = 235; d.data[i + 1] = 40; d.data[i + 2] = 30; d.data[i + 3] = 200; }
          else if (r <= 2 || g <= 2 || b <= 2) { d.data[i] = 35; d.data[i + 1] = 90; d.data[i + 2] = 235; d.data[i + 3] = 200; }
          else d.data[i + 3] = 0;
        }
        x.putImageData(d, 0, 0);
        if (alive) setClip({ key: clipKey, url: c.toDataURL("image/png") });
      } catch { if (alive) setClip({ key: clipKey, url: "" }); }
    }, 200);
    return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showClipping, photo.src, editsKey]);

  /* Mask overlay preview for the active mask. */
  const activeMaskKey = activeMask ? JSON.stringify(activeMask) : "";
  const maskOvKey = `${photo.id}|${srcTag}|${activeMaskKey}|${previewAspect}|${editsKey}`;
  const maskOverlay = maskOv.key === maskOvKey ? maskOv.url : "";
  useEffect(() => {
    if (!showMaskOverlay || !activeMask) { setMaskOv({ key: maskOvKey, url: "" }); return; }
    let alive = true;
    const t = setTimeout(() => {
      maskOverlayUrl(activeMask, photo, previewAspect, cropFractionsFor(e, ratio))
        .then((u) => { if (alive) setMaskOv({ key: maskOvKey, url: u }); })
        .catch(() => { if (alive) setMaskOv({ key: maskOvKey, url: "" }); });
    }, 160);
    return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showMaskOverlay, activeMaskKey, photo.src, previewAspect, editsKey, ratio]);

  const patchMask = (id: string, patch: Partial<Mask>) =>
    setEdit({ masks: e.masks.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  const addMask = (type: MaskType) => {
    const mask = { ...newMask(type, uid(), e.masks.length + 1),
      exposure: type === "background" ? -18
        : ["subject", "sky", "people"].includes(type) ? 22 : 0,
      ...(type === "luminance" ? { cx: 50, rx: 35 } : {}),
      ...(type === "color" ? { angle: 240, rx: 25 } : {}) };
    setEdit({ masks: [...e.masks, mask] });
    setActiveMaskId(mask.id); setActiveComponentId(null); setShowMaskOverlay(true);
    if (type === "brush") activateTool("brush");
    say(type === "brush" ? "Brush mask added. Paint on the photo where the adjustment should apply."
      : `${mask.name} added. Adjust its position and strength below.`);
  };

  /* Real segmentation mask: SegFormer runs on this device (model
     downloads once, then cached; photo is never uploaded). The alpha
     is stored on the mask, so the original and existing edits are
     untouched and preview/export share the render math. */
  const addSegMask = (type: MaskType, found: SegLabelMask, model: string, invert = false) => {
    const mask: Mask = { ...newMask(type, uid(), e.masks.length + 1),
      name: `${type === "background" ? "Background" : found.label[0].toUpperCase() + found.label.slice(1)} mask ${e.masks.length + 1}`,
      exposure: type === "background" ? -18 : 22, feather: 35,
      ...(invert ? { invert: true } : {}),
      seg: { label: found.label, model, png: found.png } };
    setEdit({ masks: [...e.masks, mask] });
    setActiveMaskId(mask.id); setActiveComponentId(null); setShowMaskOverlay(true);
    setSegChoices(null);
    say(`${mask.name} added from the detected ${found.label} region (${Math.round(found.coverage * 100)}% of the frame). Adjust exposure, contrast and saturation below.`);
  };
  const runSegmentation = async (kind: "subject" | "sky" | "background" | "people") => {
    if (segBusy) return;
    setSegChoices(null);
    setSegBusy(segmenterLoaded() ? "Finding regions…" : `First use downloads the model (about ${SEG_DOWNLOAD_MB} MB, then cached)…`);
    const controller = new AbortController();
    segAbortRef.current = controller;
    try {
      const { labels, model } = await segmentPhoto(photo.src, (s) => setSegBusy(s),
        { signal: controller.signal });
      const find = (label: string) => labels.find((l) => l.label === label);
      if (kind === "sky") {
        const sky = find("sky");
        if (sky) { addSegMask("sky", sky, model); return; }
        say("No sky region was detected in this photo. Pick a detected region below, or use the approximation.");
        setSegChoices({ kind, labels }); return;
      }
      if (kind === "people") {
        const person = find("person");
        if (person) { addSegMask("people", person, model); return; }
        say("No person was detected in this photo. Pick a detected region below, or use the approximation.");
        setSegChoices({ kind, labels }); return;
      }
      // Subject: the person when there is one; otherwise the model has
      // no generic "subject" class, so let Sabrina pick the region.
      const person = find("person");
      if (person) { addSegMask(kind, person, model, kind === "background"); return; }
      say(kind === "background"
        ? "No person detected to take the background around. Pick the subject region below and the mask will cover everything else."
        : "No person detected. Pick which detected region is your subject:");
      setSegChoices({ kind, labels });
    } catch (err: any) {
      if (err?.name === "AbortError") { say("Segmentation cancelled. Nothing was changed."); return; }
      say(`The segmentation model could not load (it needs a network connection the first time)${err?.message ? `: ${String(err.message).slice(0, 140)}` : ""}. Nothing was changed; the approximation masks below still work offline.`);
      setSegChoices({ kind, labels: [] });
    } finally { setSegBusy(""); segAbortRef.current = null; }
  };

  const patchComponent = (compId: string, patch: Partial<MaskComponent>) => {
    if (!activeMask) return;
    patchMask(activeMask.id, { components: (activeMask.components || []).map(
      (c) => (c.id === compId ? { ...c, ...patch } : c)) });
  };
  const addComponent = (mode: "add" | "subtract", type: MaskComponent["type"]) => {
    if (!activeMask) return;
    const comp: MaskComponent = { id: uid(), mode, type, points: [],
      cx: 50, cy: 50, rx: 28, ry: 28, angle: 90 };
    patchMask(activeMask.id, { components: [...(activeMask.components || []), comp] });
    setActiveComponentId(comp.id); setShowMaskOverlay(true);
    if (type === "brush") activateTool("brush");
    say(type === "brush"
      ? `${mode === "add" ? "Add" : "Subtract"} brush ready. Paint on the photo.`
      : `${mode === "add" ? "Added" : "Subtracted"} ${type} shape. Adjust it below.`);
  };

  /* White-balance eyedropper: sample the rendered photo at the click and
     shift Temperature/Tint so that point neutralises. */
  const sampleWhiteBalance = async (pos: { x: number; y: number }) => {
    try {
      const { dataUrl } = await renderEdited({ ...photo, edits: e }, 900);
      const img = await loadImage(dataUrl);
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext("2d")!; x.drawImage(img, 0, 0);
      const px = Math.min(c.width - 3, Math.max(2, Math.round((pos.x / 100) * c.width)));
      const py = Math.min(c.height - 3, Math.max(2, Math.round((pos.y / 100) * c.height)));
      const d = x.getImageData(px - 2, py - 2, 5, 5).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      const n = d.length / 4; r /= n; g /= n; b /= n;
      if (r < 8 || g < 8 || b < 8) { say("That point is too dark to sample. Pick a brighter neutral area."); return; }
      const clamp100 = (v: number) => Math.round(Math.min(100, Math.max(-100, v)));
      const temp = clamp100(e.basic.temp - 110 * Math.log(r / b));
      const tint = clamp100(e.basic.tint - 300 * Math.log(g / Math.sqrt(r * b)));
      setEdit({ basic: { ...e.basic, temp, tint } });
      say(`White balance sampled: Temperature ${temp > 0 ? "+" : ""}${temp}, Tint ${tint > 0 ? "+" : ""}${tint}.`);
    } catch { say("Could not sample that point."); }
    setTool("focal");
  };

  const pointerPos = (ev: React.PointerEvent<HTMLDivElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(100, Math.max(0, ((ev.clientX - r.left) / r.width) * 100)),
      y: Math.min(100, Math.max(0, ((ev.clientY - r.top) / r.height) * 100)),
    };
  };
  /* Stored brush/heal/redeye coordinates are % of the FULL uncropped,
     unflipped frame (lib/image-core.ts); the preview shows the cropped,
     flipped/rotated frame. Convert pointer display % -> full-frame %
     before storing, and stored -> display for the rings, so local
     edits stay glued to the image when crop/flip/rotate change.
     Straighten/perspective are not inverted (displayToFullFrame
     documents that painting then is approximate). With no crop/flip/
     rotate this is the identity, so existing behaviour is unchanged. */
  const displayGeom = { crop: cropFractionsFor(e, ratio),
    flipH: e.flipH, flipV: e.flipV, rotate: e.rotate };
  const round1 = (v: number) => Math.round(Math.min(100, Math.max(0, v)) * 10) / 10;
  const toFullFrame = (pos: { x: number; y: number }) => {
    const f = displayToFullFrame(pos, displayGeom);
    return { x: round1(f.x), y: round1(f.y) };
  };
  const markerPos = (stored: { x: number; y: number }) =>
    fullFrameToDisplay(stored, displayGeom);
  /* Radius scale: stored r is % of full-frame width, the brush/spot
     size sliders are % of displayed width. */
  const radiusScale = (e.rotate === 90 || e.rotate === 270)
    ? displayGeom.crop.h / Math.max(0.05, ratio) : displayGeom.crop.w;
  const storedRadius = (displayR: number) =>
    Math.max(0.5, Math.round(displayR * radiusScale * 10) / 10);
  const markerWidth = (storedR: number) => (storedR * 2) / Math.max(0.01, radiusScale);
  const onPreviewPointer = (ev: React.PointerEvent<HTMLDivElement>, down: boolean) =>
    placeAt(pointerPos(ev), down);
  const placeAt = (pos: { x: number; y: number }, down: boolean) => {
    if (tool === "crop") return;
    /* WB marker stays in display space: it samples the rendered
       (cropped/flipped) preview at the clicked point and stores only
       Temperature/Tint, no coordinates. */
    if (tool === "wb") { if (down) void sampleWhiteBalance(pos); return; }
    if (tool === "redeye") {
      if (down) { const f = toFullFrame(pos);
        setEdit({ redeye: [...e.redeye, { id: uid(), x: f.x, y: f.y, r: storedRadius(2.5) }] }); }
      return;
    }
    if (tool === "compare") { setComparePos(Math.round(pos.x)); return; }
    if (tool === "focal") {
      // Focal is stored in full-frame %, the tap is cropped-display %.
      const f = toFullFrame(pos);
      setEdit({ focalX: Math.round(f.x), focalY: Math.round(f.y) }); return;
    }
    if (tool === "brush") {
      const f = toFullFrame(pos);
      const pt = { x: f.x, y: f.y, r: storedRadius(brushSize) };
      const tooClose = (last?: { x: number; y: number }) => {
        if (!last) return false;
        const d = markerPos(last);
        return Math.hypot(d.x - pos.x, d.y - pos.y) < brushSize / 3;
      };
      if (activeComponent?.type === "brush") {
        if (tooClose(activeComponent.points[activeComponent.points.length - 1])) return;
        patchComponent(activeComponent.id, { points: [...activeComponent.points, pt] });
        return;
      }
      const mask = activeMask?.type === "brush" ? activeMask : e.masks.find((m) => m.type === "brush");
      if (!mask) { if (down) say("Add a brush mask first, then paint on the photo."); return; }
      if (tooClose(mask.points[mask.points.length - 1])) return;
      patchMask(mask.id, { points: [...mask.points, pt] });
      return;
    }
    if (tool === "heal") {
      const f = toFullFrame(pos);
      if (down) {
        const src = toFullFrame({
          x: Math.min(96, Math.max(4, pos.x + (pos.x > 70 ? -16 : 16))), y: pos.y });
        const spot = {
          id: uid(), mode: healMode,
          x: f.x, y: f.y, sx: src.x, sy: src.y,
          r: storedRadius(healSize), feather: 60,
        };
        healOffsetRef.current = { dx: src.x - f.x, dy: src.y - f.y };
        setEdit({ heals: [...e.heals, spot] }); setActiveHealId(spot.id);
      } else if (activeHeal) {
        // Dragging preserves the source's relative offset.
        const off = healOffsetRef.current
          || { dx: activeHeal.sx - activeHeal.x, dy: activeHeal.sy - activeHeal.y };
        setEdit({ heals: e.heals.map((h) => h.id === activeHeal.id
          ? { ...h, x: f.x, y: f.y,
              sx: round1(f.x + off.dx), sy: round1(f.y + off.dy) } : h) });
      }
    }
  };

  const cropRect = (() => {
    if (e.aspect === "free") return e.cropRect || { x: 0, y: 0, w: 100, h: 100 };
    const target = aspectValue(e.aspect);
    if (!target) return { x: 0, y: 0, w: 100, h: 100 };
    let w = 100, h = 100;
    if (target >= ratio) h = Math.min(100, 100 * ratio / target);
    else w = Math.min(100, 100 * target / ratio);
    w /= e.zoom; h /= e.zoom;
    return {
      x: Math.min(100 - w, Math.max(0, e.focalX - w / 2)),
      y: Math.min(100 - h, Math.max(0, e.focalY - h / 2)), w, h,
    };
  })();
  const startCropDrag = (corner: string) => (ev: React.PointerEvent) => {
    ev.stopPropagation(); (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
    cropDrag.current = { corner, startX: ev.clientX, startY: ev.clientY, rect: { ...cropRect } };
  };
  const moveCropDrag = (ev: React.PointerEvent) => {
    const drag = cropDrag.current, box = previewRef.current?.getBoundingClientRect();
    if (!drag || !box || !ev.buttons) return;
    const dx = ((ev.clientX - drag.startX) / box.width) * 100;
    const dy = ((ev.clientY - drag.startY) / box.height) * 100;
    const r = { ...drag.rect };
    if (drag.corner === "move") { r.x += dx; r.y += dy; }
    if (drag.corner.includes("e")) r.w += dx;
    if (drag.corner.includes("s")) r.h += dy;
    if (drag.corner.includes("w")) { r.x += dx; r.w -= dx; }
    if (drag.corner.includes("n")) { r.y += dy; r.h -= dy; }
    r.w = Math.min(100, Math.max(8, r.w)); r.h = Math.min(100, Math.max(8, r.h));
    r.x = Math.min(100 - r.w, Math.max(0, r.x)); r.y = Math.min(100 - r.h, Math.max(0, r.y));
    setEdit({ aspect: "free", cropRect: { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.w * 10) / 10, h: Math.round(r.h * 10) / 10 } });
  };
  const slider = (label: string, value: number, min: number, max: number, step: number,
    fmt: (v: number) => string, onChange: (v: number) => void, defaultValue?: number) => (
    <Range key={label} label={label} value={value} min={min} max={max} step={step} fmt={fmt}
      onChange={onChange} defaultValue={defaultValue}
      {...(label === "Exposure" || label === "Mask exposure" ? {
        editText: (v: number) => (v / 100).toFixed(2),
        parseText: (t: string) => { const n = parseFloat(t); return Number.isFinite(n) ? n * 100 : null; },
      } : {})} />
  );
  const stops = (v: number) => `${v > 0 ? "+" : ""}${(v / 100).toFixed(2)}`;
  const dflt = defaultEdits();
  const differs = (a: any, b: any) => JSON.stringify(a) !== JSON.stringify(b);
  const leftInlineE = winW >= 1200 && !layout.leftHide;
  const leftOverlayE = winW < 1200 && leftOpen;
  const rightInlineE = winW >= 1000 && !layout.rightHide;
  const rightOverlayE = winW < 1000 && rightOpen && !isMobile;
  const rightEffE = rightInlineE
    ? Math.min(layout.rightW, Math.max(260, winW - 480 - (leftInlineE ? layout.leftW : 0) - 12)) : 0;
  const leftEffE = leftInlineE
    ? Math.min(layout.leftW, Math.max(180, winW - 480 - rightEffE - 12)) : 0;
  const signed = (v: number) => (v > 0 ? "+" : "") + v;
  const imgStyle: React.CSSProperties = {
    filter: filterCss(e), objectPosition: `${e.focalX}% ${e.focalY}%`,
    transform: `scale(${e.zoom})`, transformOrigin: `${e.focalX}% ${e.focalY}%`,
  };
  const originalStyle: React.CSSProperties = {
    objectPosition: `${e.focalX}% ${e.focalY}%`,
    transform: `scale(${e.zoom})`, transformOrigin: `${e.focalX}% ${e.focalY}%`,
  };

  const exportPresets = () => {
    const blob = new Blob([JSON.stringify({ app: "sabrina-lightroom", version: 1, presets }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "darkroom-presets.json"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    say("Presets exported as JSON. Import that file here any time to bring them back.");
  };
  const importFile = async (file: File) => {
    try { onImportPresets(JSON.parse(await file.text())); }
    catch { say("That file could not be read as preset JSON."); }
  };

  return (
    <div className="develop" role="region" aria-label={`Edit ${photo.name}`}
      style={{ position: "relative", inset: "auto", zIndex: "auto", flex: 1, minHeight: 0, width: "100%",
        gridTemplateColumns: isMobile ? undefined
          : `${leftEffE}px ${leftInlineE && winW >= 1400 ? 6 : 0}px minmax(min(480px,100%),1fr) ${rightInlineE ? 6 : 0}px ${rightEffE}px`,
        gridTemplateRows: isMobile ? `minmax(0,1fr) minmax(0,${sheetH}dvh)` : undefined }}>
      {(leftInlineE || leftOverlayE) && (<aside ref={editorLeftRef}
        className="develop-left panel-left" aria-label="Presets and collections"
        {...(leftOverlayE ? { role: "dialog", "aria-modal": true, tabIndex: -1 } : {})}
        style={leftOverlayE ? { position: "fixed", left: 0, top: 44, bottom: 0, zIndex: 56,
          width: "min(320px,88vw)", boxShadow: "0 18px 50px rgba(0,0,0,.5)" } : undefined}>
        {leftOverlayE && <button className="icon-btn sheet-close" onClick={() => setLeftOpen(false)}>
          <I d={icon.x} size={15} /> Close panels</button>}
        <div className="side-label">Navigator</div>
        <div className="navigator-preview">
          <EditedPreview photo={{ ...photo, edits: e }} alt={photo.name} fit="contain" maxDim={480} />
          <span className="navigator-name">{photo.name}</span>
        </div>
        <div className="side-label preset-head"><span>Presets</span></div>
        <div className="preset-tabs" role="tablist" aria-label="Preset lists" onKeyDown={tabListKeys}>
          {([["looks", "Looks"], ["yours", "Yours"]] as const).map(([t, label]) => (
            <button key={t} id={`preset-tab-${t}`} role="tab" aria-selected={presetTab === t}
              aria-controls="preset-panel" tabIndex={presetTab === t ? 0 : -1}
              className={presetTab === t ? "on" : ""} onClick={() => setPresetTab(t)}>{label}</button>
          ))}
        </div>
        <div id="preset-panel" role="tabpanel" aria-labelledby={`preset-tab-${presetTab}`}>
        {presetTab === "looks" ? (<>
          <details className="preset-group" open>
            <summary>Style</summary>
            {CAMERA_PROFILES.map((prof) => (
              <div key={prof.id}>
                <button className={`preset-item ${activePreset?.id === prof.id ? "on" : ""}`}
                  aria-pressed={activePreset?.id === prof.id}
                  onClick={() => applyLook(prof.id, prof.name, applyCameraProfile(e, prof.id),
                    { cameraProfileId: prof.id })}>
                  <span className="grow">{prof.name}</span></button>
                {activePreset?.id === prof.id && (
                  <div className="preset-amount">{slider("Amount", activePreset.amount, 0, 100, 1,
                    (v) => String(v), setPresetAmount, 100)}</div>)}
              </div>
            ))}
          </details>
          <details className="preset-group">
            <summary>Calibration</summary>
            {CALIBRATION_PRESETS.map((prof) => (
              <div key={prof.id}>
                <button className={`preset-item ${activePreset?.id === prof.id ? "on" : ""}`}
                  aria-pressed={activePreset?.id === prof.id}
                  onClick={() => applyLook(prof.id, prof.name, applyCalibrationPreset(e, prof.id),
                    { calibrationPresetId: prof.id })}>
                  <span className="grow">{prof.name}</span></button>
                {activePreset?.id === prof.id && (
                  <div className="preset-amount">{slider("Amount", activePreset.amount, 0, 100, 1,
                    (v) => String(v), setPresetAmount, 100)}</div>)}
              </div>
            ))}
          </details>
        </>) : presets.length === 0
          ? <p className="side-note">No presets yet. Save one from the Presets section in Adjust.</p>
          : presets.map((preset) => (
            <div key={preset.id}>
              <div className="preset-row-flex">
                <button className={`preset-item ${activePreset?.id === preset.id ? "on" : ""}`}
                  aria-pressed={activePreset?.id === preset.id}
                  onClick={() => applyLook(preset.id, preset.name, applyPreset(e, preset))}>
                  <span className="grow">{preset.name}</span>
                </button>
                <button className="mini-btn" aria-label={`Delete preset ${preset.name}`} title="Delete preset"
                  onClick={() => { onDeletePreset(preset.id); say(`Preset \u201c${preset.name}\u201d deleted.`); }}>
                  <I d={icon.trash} size={13} /></button>
              </div>
              {activePreset?.id === preset.id && (
                <div className="preset-amount">{slider("Amount", activePreset.amount, 0, 100, 1,
                  (v) => String(v), setPresetAmount, 100)}</div>)}
            </div>
          ))}

        </div>
        {leftExtra}
        <div className="side-label">Collections</div>
{collections.length === 0
          ? <p style={{ color: "var(--muted)", fontSize: 13.5, lineHeight: 1.55, margin: 0 }}>No collections yet. Make one in the list, then tick it here — or drag this photo onto it.</p>
          : collections.map((c) => {
              const on = photo.memberships.some((m) => m.collectionId === c.id);
              return (
                <div key={c.id} className="row wrap" style={{ marginBottom: 8 }}>
                  <button className={`check-row grow ${on ? "on" : ""}`} style={{ marginBottom: 0 }}
                    onClick={() => onToggleCollection(c.id, !on)} aria-pressed={on}>
                    <span className="box">{on && <I d={icon.check} size={13} />}</span><span className="collection-name" title={c.name}>{c.name}</span>
                    <span className="hint">{on ? "In this collection" : "Tap to add"}</span>
                  </button>
                  {on && <button className="btn ghost small" onClick={() => onSetCollectionCover(c)}>
                    <I d={icon.cover} size={14} /> Set as cover</button>}
                </div>
              );
            })}
        {photo.memberships.length === 0 && <p style={{ color: "var(--muted)", fontSize: 13, margin: "4px 2px 0" }}>Currently in your Unassigned pool.</p>}
        <div className="side-label">Name and Caption</div>
<div className="field"><label htmlFor="pname">Name</label>
          <input id="pname" value={photo.name} onChange={(ev) => onPatch({ name: ev.target.value })} /></div>
        <div className="field"><label htmlFor="pcap">Caption (used when publishing)</label>
          <input id="pcap" value={photo.caption} onChange={(ev) => onPatch({ caption: ev.target.value })} placeholder="A short caption" /></div>
        <div className="side-label">Photo actions</div>
<div className="action-grid">
          <button className="btn ghost" onClick={onCopy}><I d={icon.copy} size={15} /> Copy photo</button>
          <button className="btn ghost" onClick={onDuplicate}><I d={icon.plus} size={15} /> Duplicate{activeCollection ? " here" : ""}</button>
          <button className="btn danger"
            aria-label={deleteArmedHere ? `Confirm delete ${photo.name}` : `Delete ${photo.name}`}
            onClick={() => deleteArmedHere ? onDelete()
              : setConfirming({ id: photo.id, expires: Date.now() + 6000 })}>
            <I d={icon.trash} size={15} /> {deleteArmedHere ? "Tap again to delete" : "Delete photo"}</button>
        </div>
      </aside>)}
      {leftInlineE && winW >= 1400 && <div className="resize-handle vertical handle-left" role="separator" tabIndex={0}
        aria-orientation="vertical" aria-valuemin={180} aria-valuemax={400}
        aria-valuenow={layout.leftW} aria-valuetext={`${layout.leftW} pixels`}
        aria-label="Resize left panel" title="Drag or use arrow keys to resize · double-click to hide/show"
        onKeyDown={resizeKeys("leftW", 180, 400)}
        onPointerDown={dragLayout("leftW", 180, 400)}
        onDoubleClick={() => setLayout((l) => ({ ...l, leftHide: !l.leftHide }))}><span>{layout.leftHide ? "›" : "‹"}</span></div>}

      <main className="develop-center">
        <div className="editor-head">
          <h2>{photo.name}</h2>
          <span className="exif-line">{[ (photo as any).exif?.iso ? `ISO ${(photo as any).exif.iso}` : "", (photo as any).exif?.fNumber ? `f/${(photo as any).exif.fNumber}` : "", (photo as any).exif?.focalLength ? `${(photo as any).exif.focalLength}mm` : "", (photo as any).width ? `${(photo as any).width}×${(photo as any).height}` : ""].filter(Boolean).join("  ")}</span>
          {winW < 1200 && <button className="icon-btn" aria-label="Panels"
            onClick={() => { setLeftOpen(!leftOpen); setRightOpen(false); }}>
            <I d={icon.panel} size={14} /><span className="btn-label">Panels</span></button>}
          {winW < 1000 && !isMobile && <button className="icon-btn" aria-label="Adjust"
            onClick={() => { setRightOpen(!rightOpen); setLeftOpen(false); }}>
            <I d={icon.sliders} size={14} /><span className="btn-label">Adjust</span></button>}
          <button className="icon-btn" onClick={onClose}><I d={icon.x} size={15} /> Cull</button>
        </div>
        <div className="develop-canvas" ref={canvasRef} onScroll={(ev) => {
          const el = ev.currentTarget;
          setNavBox({ x: (el.scrollLeft / Math.max(1, el.scrollWidth)) * 100,
            y: (el.scrollTop / Math.max(1, el.scrollHeight)) * 100,
            w: (el.clientWidth / Math.max(1, el.scrollWidth)) * 100,
            h: (el.clientHeight / Math.max(1, el.scrollHeight)) * 100 });
        }}>
        {(pinned || baMode === "side") && (
          <div className="ba-side" aria-label={pinned ? "Pinned reference beside current photo" : "Before and after side by side"}>
            <figure className="ba-pane">
              <figcaption>
                <span className="compare-role">{pinned ? "Reference (pinned)" : "Before"}</span>
                <span className="compare-name">{pinned ? pinned.name : photo.name}</span>
                {pinned && <button className="filter-btn" onClick={() => { setPinned(null); say("Reference unpinned."); }}>Unpin</button>}
              </figcaption>
              {pinned
                ? <EditedPreview photo={pinned} alt={pinned.name} fit="contain" maxDim={1400} />
                : <img src={photo.src} alt={`${photo.name} original`} draggable={false} />}
            </figure>
            <figure className="ba-pane">
              <figcaption>
                <span className="compare-role">{pinned ? "Current" : "After"}</span>
                <span className="compare-name">{photo.name}</span>
              </figcaption>
              <EditedPreview photo={{ ...photo, edits: e }} alt={photo.name} fit="contain" maxDim={1400} />
            </figure>
          </div>
        )}
        <div ref={previewRef} className={`preview tool-${tool}`} tabIndex={0} role="group"
          aria-label={`Photo ${photo.name}. Arrow keys adjust the current tool, plus and minus zoom, Enter places the tool at the marker.`}
          style={{ display: pinned || baMode === "side" ? "none" : undefined,
            aspectRatio: String(tool === "crop" ? ratio : previewAspect),
            ["--ar" as any]: String(tool === "crop" ? ratio : previewAspect),
            width: isMobile || zoomMode === "fit" ? undefined : zoomMode === "50" ? "72%" : "150%",
            maxWidth: isMobile || zoomMode === "fit" ? undefined : "none", maxHeight: isMobile || zoomMode === "fit" ? undefined : "none", flex: "none",
            transform: isMobile && touchZoom.scale > 1
              ? `translate(${touchZoom.x}px, ${touchZoom.y}px) scale(${touchZoom.scale})` : undefined,
            touchAction: isMobile ? "none" : undefined }}
          onKeyDown={(ev) => {
            const step = ev.shiftKey ? 0.5 : 2;
            const dx = ev.key === "ArrowLeft" ? -step : ev.key === "ArrowRight" ? step : 0;
            const dy = ev.key === "ArrowUp" ? -step : ev.key === "ArrowDown" ? step : 0;
            if (ev.key === "+" || ev.key === "=" || ev.key === "-" || ev.key === "0") {
              ev.preventDefault(); ev.stopPropagation();
              if (isMobile) setTouchZoom((z) => ev.key === "0" ? { scale: 1, x: 0, y: 0 }
                : { ...z, scale: Math.min(4, Math.max(1,
                    z.scale * (ev.key === "-" ? 0.8 : 1.25))) });
              else setZoomMode(ev.key === "0" ? "fit" : ev.key === "-" ? "50" : "100");
              return;
            }
            if (ev.key === "Enter" && ["heal", "redeye", "wb", "brush"].includes(tool)) {
              ev.preventDefault(); ev.stopPropagation(); placeAt(kbCursor, true); return;
            }
            if (!dx && !dy) return;
            if (tool === "none" && !(isMobile && touchZoom.scale > 1)) return;
            ev.preventDefault(); ev.stopPropagation();
            if (tool === "focal") setEdit({
              focalX: Math.min(100, Math.max(0, e.focalX + dx)),
              focalY: Math.min(100, Math.max(0, e.focalY + dy)) });
            else if (tool === "compare")
              setComparePos((p) => Math.min(100, Math.max(0, p + dx + dy)));
            else if (tool === "crop") {
              const r = { ...cropRect };
              r.x = Math.min(100 - r.w, Math.max(0, r.x + dx));
              r.y = Math.min(100 - r.h, Math.max(0, r.y + dy));
              setEdit({ aspect: "free", cropRect: r });
            } else if (tool === "none")
              setTouchZoom((z) => ({ ...z, x: z.x - dx * 8, y: z.y - dy * 8 }));
            else setKbCursor((c) => ({
              x: Math.min(100, Math.max(0, c.x + dx)),
              y: Math.min(100, Math.max(0, c.y + dy)) }));
          }}
          onDoubleClick={(ev) => {
            if (isMobile) {
              setTouchZoom((z) => z.scale > 1 ? { scale: 1, x: 0, y: 0 }
                : { scale: 2, x: 0, y: 0 });
              return;
            }
            const box = ev.currentTarget.getBoundingClientRect();
            const fx = (ev.clientX - box.left) / box.width, fy = (ev.clientY - box.top) / box.height;
            setZoomMode((z) => z === "fit" ? "100" : "fit");
            requestAnimationFrame(() => setTimeout(() => {
              const el = canvasRef.current; if (!el) return;
              el.scrollTo({ left: fx * el.scrollWidth - el.clientWidth / 2,
                top: fy * el.scrollHeight - el.clientHeight / 2, behavior: "smooth" });
            }, 60));
          }}
          onPointerDown={(ev) => {
            ev.currentTarget.setPointerCapture(ev.pointerId);
            pointersRef.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
            if (isMobile && pointersRef.current.size === 2) {
              const [a, b] = [...pointersRef.current.values()];
              pinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y),
                scale: touchZoom.scale, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2,
                x: touchZoom.x, y: touchZoom.y };
              touchPanRef.current = null; cropDrag.current = null; panRef.current = null;
              return;
            }
            if (isMobile && tool === "none" && touchZoom.scale > 1) {
              touchPanRef.current = { x: ev.clientX, y: ev.clientY,
                tx: touchZoom.x, ty: touchZoom.y };
              return;
            }
            if (!startPan(ev)) onPreviewPointer(ev, true);
          }}
          onPointerMove={(ev) => {
            if (pointersRef.current.has(ev.pointerId))
              pointersRef.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
            if (pinchRef.current && pointersRef.current.size >= 2) {
              const [a, b] = [...pointersRef.current.values()];
              const p = pinchRef.current;
              const scale = Math.min(4, Math.max(1,
                p.scale * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, p.dist)));
              const lim = 280 * (scale - 1);
              const cl = (v: number) => Math.min(lim, Math.max(-lim, v));
              setTouchZoom(scale <= 1.01 ? { scale: 1, x: 0, y: 0 } : { scale,
                x: cl(p.x + (a.x + b.x) / 2 - p.cx),
                y: cl(p.y + (a.y + b.y) / 2 - p.cy) });
              return;
            }
            if (touchPanRef.current) {
              const p = touchPanRef.current;
              setTouchZoom((z) => { const lim = 280 * (z.scale - 1);
                const cl = (v: number) => Math.min(lim, Math.max(-lim, v));
                return { ...z, x: cl(p.tx + ev.clientX - p.x),
                  y: cl(p.ty + ev.clientY - p.y) }; });
              return;
            }
            if (pointersRef.current.size > 1) return; // second finger: no painting
            if (ev.buttons && !movePan(ev)) onPreviewPointer(ev, false);
          }}
          onPointerUp={(ev) => {
            pointersRef.current.delete(ev.pointerId);
            if (pointersRef.current.size < 2) pinchRef.current = null;
            if (pointersRef.current.size === 0) touchPanRef.current = null;
            cropDrag.current = null; endPan();
          }}
          onPointerCancel={(ev) => {
            pointersRef.current.delete(ev.pointerId);
            pinchRef.current = null; touchPanRef.current = null;
            cropDrag.current = null; panRef.current = null; setShowOriginal(false);
          }}>
          <img key={photo.id} className="photo-fade" src={photo.src} alt={photo.name} draggable={false} decoding="async" fetchPriority="high"
            onLoad={(ev) => setRatio(ev.currentTarget.naturalWidth / ev.currentTarget.naturalHeight)}
            style={tool === "crop"
              ? { transform: `rotate(${e.straighten}deg) scale(${1 + Math.abs(e.straighten) / 90})` }
              : imgStyle} />
          {advancedUrl && <img src={advancedUrl} alt="" draggable={false} className="advanced-layer"
            style={tool === "crop"
              ? { transform: `rotate(${e.straighten}deg) scale(${1 + Math.abs(e.straighten) / 90})` }
              : undefined} />}
          {showMaskOverlay && maskOverlay && tool !== "crop" && (
            <img src={maskOverlay} alt="" draggable={false} className="advanced-layer mask-overlay-img" />)}
          {showClipping && clipUrl && tool !== "crop" && (
            <img src={clipUrl} alt="" draggable={false} className="advanced-layer clipping-overlay" />)}
          {(showOriginal || (baMode === "toggle" && toggleOriginal)) && (
            <div className="before-layer original-hold">
              <img src={photo.src} alt="" draggable={false} style={originalStyle} />
              <span className="compare-tag before">Before (original)</span>
            </div>
          )}
          {baMode === "toggle" && !toggleOriginal && !showOriginal && (
            <span className="compare-tag after">After</span>
          )}
          {tool === "compare" && (
            <>
              <div className="before-layer" style={{ clipPath: `inset(0 ${100 - comparePos}% 0 0)` }}>
                <img src={photo.src} alt="" draggable={false} style={originalStyle} />
              </div>
              <span className="compare-tag before">Before</span>
              <span className="compare-tag after">After</span>
              <span className="compare-divider" style={{ left: `${comparePos}%` }}>
                <span className="compare-handle"><I d={icon.compare} size={15} /></span>
              </span>
            </>
          )}
          {tool === "redeye" && e.redeye.map((spot) => { const d = markerPos(spot); return (
            <span key={spot.id} className="heal-ring on" style={{ left: `${d.x}%`, top: `${d.y}%`, width: `${markerWidth(spot.r)}%` }} />
          ); })}
          {tool === "crop" && (
            <div className="crop-rect" tabIndex={0} role="group"
              aria-label={`Crop frame at ${Math.round(cropRect.x)}, ${Math.round(cropRect.y)}, ${Math.round(cropRect.w)} by ${Math.round(cropRect.h)} percent. Arrow keys move it.`}
              style={{ left: `${cropRect.x}%`, top: `${cropRect.y}%`, width: `${cropRect.w}%`, height: `${cropRect.h}%` }}
              onKeyDown={(ev) => {
                const step = ev.shiftKey ? 0.5 : 2;
                const dx = ev.key === "ArrowLeft" ? -step : ev.key === "ArrowRight" ? step : 0;
                const dy = ev.key === "ArrowUp" ? -step : ev.key === "ArrowDown" ? step : 0;
                if (!dx && !dy) return;
                ev.preventDefault(); ev.stopPropagation();
                const r = { ...cropRect };
                r.x = Math.min(100 - r.w, Math.max(0, r.x + dx));
                r.y = Math.min(100 - r.h, Math.max(0, r.y + dy));
                setEdit({ aspect: "free", cropRect: r });
              }}
              onPointerDown={startCropDrag("move")} onPointerMove={moveCropDrag}
              onPointerUp={() => { cropDrag.current = null; }}
              onPointerCancel={() => { cropDrag.current = null; }}>
              <svg className="crop-grid" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                {gridMode === "thirds" && [33.33, 66.66].map((v) => <g key={v}><line x1={v} y1="0" x2={v} y2="100" /><line x1="0" y1={v} x2="100" y2={v} /></g>)}
                {gridMode === "golden" && [38.2, 61.8].map((v) => <g key={v}><line x1={v} y1="0" x2={v} y2="100" /><line x1="0" y1={v} x2="100" y2={v} /></g>)}
                {gridMode === "diagonal" && <g><line x1="0" y1="0" x2="100" y2="100" /><line x1="100" y1="0" x2="0" y2="100" /></g>}
              </svg>
              {["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((corner) => (
                <span key={corner} className={`crop-handle ${corner}`} role="slider" tabIndex={0}
                  aria-label={`Crop ${corner} handle. Arrow keys resize the crop.`}
                  aria-valuemin={0} aria-valuemax={100}
                  aria-valuenow={Math.round(corner.includes("e") || corner.includes("w")
                    ? cropRect.w : cropRect.h)}
                  aria-valuetext={`Crop ${Math.round(cropRect.w)} by ${Math.round(cropRect.h)} percent at ${Math.round(cropRect.x)}, ${Math.round(cropRect.y)}`}
                  onKeyDown={(ev) => {
                    const step = ev.shiftKey ? 0.5 : 2;
                    const dx = ev.key === "ArrowLeft" ? -step : ev.key === "ArrowRight" ? step : 0;
                    const dy = ev.key === "ArrowUp" ? -step : ev.key === "ArrowDown" ? step : 0;
                    if (!dx && !dy) return;
                    ev.preventDefault(); ev.stopPropagation();
                    const r = { ...cropRect };
                    if (corner.includes("e")) r.w += dx;
                    if (corner.includes("s")) r.h += dy;
                    if (corner.includes("w")) { r.x += dx; r.w -= dx; }
                    if (corner.includes("n")) { r.y += dy; r.h -= dy; }
                    r.w = Math.min(100, Math.max(8, r.w));
                    r.h = Math.min(100, Math.max(8, r.h));
                    r.x = Math.min(100 - r.w, Math.max(0, r.x));
                    r.y = Math.min(100 - r.h, Math.max(0, r.y));
                    setEdit({ aspect: "free", cropRect: r });
                  }}
                  onPointerDown={startCropDrag(corner)} onPointerMove={moveCropDrag}
                  onPointerUp={() => { cropDrag.current = null; }}
                  onPointerCancel={() => { cropDrag.current = null; }} />
              ))}
            </div>
          )}
          {tool === "focal" && (() => { const d = markerPos({ x: e.focalX, y: e.focalY }); return (
            <span className="focal-dot" style={{ left: `${d.x}%`, top: `${d.y}%` }} />); })()}
          {["heal", "redeye", "wb", "brush"].includes(tool) && (
            <span className="focal-dot kb-cursor" aria-hidden="true"
              style={{ left: `${kbCursor.x}%`, top: `${kbCursor.y}%` }} />)}
          {tool === "heal" && e.heals.map((h) => { const d = markerPos(h); return (
            <span key={h.id} className={`heal-ring ${activeHeal?.id === h.id ? "on" : ""}`}
              style={{ left: `${d.x}%`, top: `${d.y}%`, width: `${markerWidth(h.r)}%` }} />
          ); })}
          {tool === "heal" && activeHeal && (() => { const d = markerPos({ x: activeHeal.sx, y: activeHeal.sy }); return (
            <span className="heal-source" style={{ left: `${d.x}%`, top: `${d.y}%` }} title="Source" />
          ); })()}
        </div>
        {zoomMode === "100" && !isMobile && (
          <div className="navigator" aria-hidden="true">
            <img src={photo.src} alt="" draggable={false} />
            <span className="navigator-box" style={{ left: `${navBox.x}%`, top: `${navBox.y}%`,
              width: `${Math.min(100, navBox.w)}%`, height: `${Math.min(100, navBox.h)}%` }} />
          </div>
        )}
        <p className="preview-hint">
          {pinned ? "Reference pinned on the left. Use the filmstrip or arrow keys to move the current photo; Unpin when done."
            : baMode === "side" ? "Before on the left, after on the right. Y cycles before/after modes."
            : baMode === "toggle" ? "Toggle mode: use the Before/after button, or hold \\ for the original."
            : tool === "crop" ? "Drag the crop frame or its corners, or focus a corner and use arrow keys."
            : tool === "redeye" ? "Tap each red pupil, or move the marker with arrow keys and press Enter."
            : tool === "compare" ? "Drag across the photo to compare, or use the Compare slider."
            : tool === "wb" ? "Click a neutral gray or white area to set white balance, or move the marker and press Enter."
            : tool === "brush" ? "Paint where the mask should apply, or move the marker and press Enter to stamp."
            : tool === "heal" ? healMode === "content"
              ? "Tap a spot to fill it, or move the marker and press Enter."
              : `Tap a spot to ${healMode === "heal" ? "heal" : "clone over"} it, or move the marker and press Enter.`
            : tool === "focal" ? "Tap or drag to set the focal point, or focus the photo and use arrow keys."
            : isMobile ? touchZoom.scale > 1
              ? "Drag to pan. Pinch to zoom, double-tap to fit."
              : "Pinch to zoom, or double-tap to zoom in."
            : "Alt-drag or middle-drag to pan when zoomed. Double-click to zoom."}
        </p>
        {tool === "compare" && slider("Compare", comparePos, 0, 100, 1, (v) => v + "%", setComparePos)}
        {tool === "brush" && (<>
          {slider("Brush size", brushSize, 1, 25, 0.5, (v) => v + "%", setBrushSize)}
          <div className="tool-actions"><button className="btn small" onClick={finishTool}>Done</button></div>
        </>)}
        {(tool === "focal" || tool === "redeye") && (
          <div className="tool-actions"><button className="btn small" onClick={finishTool}>Done</button></div>)}
        {tool === "heal" && (
          <>
            <div className="chip-row" style={{ margin: "10px 0" }}>
              <button aria-pressed={healMode === "heal"} className={`aspect-btn ${healMode === "heal" ? "on" : ""}`} onClick={() => setHealMode("heal")}>Heal</button>
              <button aria-pressed={healMode === "clone"} className={`aspect-btn ${healMode === "clone" ? "on" : ""}`} onClick={() => setHealMode("clone")}>Clone</button>
              <button aria-pressed={healMode === "content"} className={`aspect-btn ${healMode === "content" ? "on" : ""}`} onClick={() => setHealMode("content")}>Content-aware</button>
            </div>
            {slider("Spot size", healSize, 1, 15, 0.5, (v) => v + "%", setHealSize)}
            <div className="tool-actions"><button className="btn small" onClick={finishTool}>Done</button></div>
          </>
        )}
        {tool === "crop" && (<>
          <div className="chip-row" style={{ marginTop: 10 }} aria-label="Crop shape">
            {([["original", "Original"], ["1:1", "1:1"], ["4:5", "4:5"], ["3:2", "3:2"], ["16:9", "16:9"], ["free", "Free"]] as const).map(([a, label]) => (
              <button key={a} aria-pressed={e.aspect === a} className={`aspect-btn ${e.aspect === a ? "on" : ""}`}
                onClick={() => setEdit(a === "free"
                  ? { aspect: "free", cropRect: { ...cropRect } }
                  : { aspect: a, cropRect: null })}>{label}</button>
            ))}
          </div>
          <div className="chip-row" style={{ marginTop: 8 }} aria-label="Crop overlay grid">
            {([["thirds", "Rule of thirds"], ["golden", "Golden ratio"], ["diagonal", "Diagonal"], ["none", "No grid"]] as const).map(([g, label]) => (
              <button key={g} aria-pressed={gridMode === g} className={`aspect-btn ${gridMode === g ? "on" : ""}`} onClick={() => setGridMode(g)}>{label}</button>
            ))}
            <button aria-pressed={e.flipH} className="aspect-btn" onClick={() => setEdit({ flipH: !e.flipH })}><I d={icon.flip} size={14} /> Flip</button>
            <button className="aspect-btn" onClick={() => setEdit({ rotate: (e.rotate + 90) % 360 })}><I d={icon.rotate} size={14} /> Rotate</button>
          </div>
          <div className="crop-straighten-row">
            {slider("Straighten", e.straighten, -45, 45, 0.1, (v) => v.toFixed(1) + "°", (v) => setEdit({ straighten: v }))}
          </div>
          <div className="tool-actions">
            <button className="btn ghost small" onClick={cancelCrop}>Cancel</button>
            <button className="btn small" onClick={finishTool}>Done</button>
          </div>
        </>)}
        {tool === "redeye" && e.redeye.length > 0 && (
          <div className="row wrap" style={{ marginTop: 8 }}>
            <span className="hint-text grow">{e.redeye.length} red-eye spot{e.redeye.length === 1 ? "" : "s"} marked.</span>
            <button className="mini-link" onClick={() => setEdit({ redeye: e.redeye.slice(0, -1) })}>Undo last</button>
            <button className="mini-link" onClick={() => setEdit({ redeye: [] })}>Clear all</button>
          </div>
        )}

        </div>
        <div className="center-toolbar" role="toolbar" aria-label="Edit tools">
          <span className="compare-menu-wrap" ref={compareWrapRef}>
            <button ref={compareBtnRef}
              className={`ct-btn ${baMode !== "off" || pinned || showOriginal ? "on" : ""}`} aria-haspopup="menu"
              aria-expanded={compareOpen} title="Compare (Y cycles modes)"
              onKeyDown={(ev) => {
                if (ev.key === "ArrowDown" && !compareOpen) {
                  ev.preventDefault(); setCompareOpen(true);
                  requestAnimationFrame(() =>
                    compareWrapRef.current?.querySelector<HTMLElement>("[role='menuitemradio']")?.focus());
                }
              }}
              onClick={() => setCompareOpen(!compareOpen)}>
              <I d={icon.compare} size={15} /><span className="ct-label">Compare</span></button>
            {compareOpen && (
              <span className="compare-menu" role="menu" aria-label="Compare" onKeyDown={menuKeys}>
                <button role="menuitemradio" aria-checked={baMode === "off" && !pinned}
                  className={baMode === "off" && !pinned ? "on" : ""}
                  onClick={() => { applyBaMode("off"); setCompareOpen(false); compareBtnRef.current?.focus(); }}>Single photo</button>
                <button role="menuitemradio" aria-checked={baMode === "toggle"}
                  className={baMode === "toggle" ? "on" : ""}
                  onClick={() => { if (baMode === "toggle") setToggleOriginal(!toggleOriginal); else applyBaMode("toggle"); setCompareOpen(false); compareBtnRef.current?.focus(); }}>Toggle</button>
                <button role="menuitemradio" aria-checked={baMode === "split"}
                  className={baMode === "split" ? "on" : ""}
                  onClick={() => { applyBaMode(baMode === "split" ? "off" : "split"); setCompareOpen(false); compareBtnRef.current?.focus(); }}>Split</button>
                <button role="menuitemradio" aria-checked={baMode === "side"}
                  className={baMode === "side" ? "on" : ""}
                  onClick={() => { applyBaMode(baMode === "side" ? "off" : "side"); setCompareOpen(false); compareBtnRef.current?.focus(); }}>Side by side</button>
                <button role="menuitem" className={showOriginal ? "on" : ""}
                  title="Hold to show original (\\ key)"
                  onPointerDown={() => setShowOriginal(true)} onPointerUp={() => setShowOriginal(false)}
                  onPointerCancel={() => setShowOriginal(false)}
                  onBlur={() => setShowOriginal(false)}
                  onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") setShowOriginal(true); }}
                  onKeyUp={(ev) => { if (ev.key === "Enter" || ev.key === " ") setShowOriginal(false); }}
                  onPointerLeave={() => setShowOriginal(false)}>Original (hold)</button>
                <button role="menuitemcheckbox" aria-checked={Boolean(pinned)} className={pinned ? "on" : ""}
                  onClick={() => { if (pinned) { setPinned(null); say("Reference unpinned."); }
                    else { setPinned(JSON.parse(JSON.stringify(photo))); say(`Pinned ${photo.name} as the reference.`); }
                    setCompareOpen(false); }}>{pinned ? "Unpin reference" : "Pin reference"}</button>
              </span>)}
          </span>
          <span className="ct-sep" />
          <span className="ct-group" role="group" aria-label="Flag">
            <button aria-pressed={photo.flag === "pick"} aria-label="Pick"
              className={photo.flag === "pick" ? "on" : ""} title="Pick (P)"
              onClick={() => onPatch({ flag: photo.flag === "pick" ? "none" : "pick" })}><I d={icon.flag} size={15} /></button>
            <button aria-pressed={photo.flag === "reject"} aria-label="Reject"
              className={photo.flag === "reject" ? "on" : ""} title="Reject (X)"
              onClick={() => onPatch({ flag: photo.flag === "reject" ? "none" : "reject" })}><I d={icon.x} size={15} /></button>
          </span>
          <span className="ct-group" role="group" aria-label="Rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} aria-pressed={photo.rating === n}
                className={photo.rating >= n ? "on" : ""} aria-label={`${n} star${n === 1 ? "" : "s"}`}
                title={`${n} star${n === 1 ? "" : "s"} (${n})`}
                onClick={() => onPatch({ rating: photo.rating === n ? 0 : n })}>
                <I d={icon.star} size={14} fill={photo.rating >= n} /></button>
            ))}
          </span>
          <span className="ct-group" role="group" aria-label="Color label">
            {LABELS.map(([name, color]) => (
              <button key={name} className={`label-btn ${labelOf(photo) === name ? "on" : ""}`}
                aria-label={`${name} label`} aria-pressed={labelOf(photo) === name} title={`${name} label`}
                onClick={() => onPatch({ colorLabel: labelOf(photo) === name ? "" : name } as any)}>
                <span className="label-swatch" style={{ background: color }} /></button>
            ))}
          </span>
          <span className="ct-sep" />
          <span className="zoom-seg ct-zoomseg" role="group" aria-label="Photo zoom">
            {(["fit", "50", "100"] as const).map((z) => (
              <button key={z} aria-pressed={zoomMode === z}
                className={zoomMode === z ? "on" : ""} onClick={() => setZoomMode(z)}>{z === "fit" ? "Fit" : z + "%"}</button>))}
          </span>
        </div>
      </main>

      {rightInlineE && <div className="resize-handle vertical handle-right" role="separator" tabIndex={0}
        aria-orientation="vertical" aria-valuemin={260} aria-valuemax={480}
        aria-valuenow={layout.rightW} aria-valuetext={`${layout.rightW} pixels`}
        aria-label="Resize right panel" title="Drag or use arrow keys to resize · double-click to hide/show"
        onKeyDown={resizeKeys("rightW", 260, 480, true)}
        onPointerDown={dragLayout("rightW", 260, 480, true)}
        onDoubleClick={() => setLayout((l) => ({ ...l, rightHide: !l.rightHide }))}><span>{layout.rightHide ? "‹" : "›"}</span></div>}
      <div className="develop-right-wrap panel-right"
        style={rightOverlayE ? { position: "fixed", right: 0, top: 44, bottom: 0, zIndex: 56,
          width: "min(340px,88vw)", boxShadow: "0 18px 50px rgba(0,0,0,.5)" } : undefined}>
      {(rightInlineE || rightOverlayE || isMobile) && (
      <aside ref={editorRightRef} className="develop-right" aria-label="Edit adjustments"
        {...(rightOverlayE ? { role: "dialog", "aria-modal": true, tabIndex: -1 } : {})}
        style={isMobile ? { maxHeight: `${sheetH}dvh` } : undefined}>
        {isMobile && <div className="sheet-drag" role="slider" tabIndex={0}
          aria-label="Resize adjustments sheet" aria-orientation="vertical"
          aria-valuemin={30} aria-valuemax={58} aria-valuenow={Math.round(sheetH)}
          aria-valuetext={`${Math.round(sheetH)} percent of screen height`}
          onKeyDown={(ev) => {
            const dir = ev.key === "ArrowUp" ? 1 : ev.key === "ArrowDown" ? -1 : 0;
            if (!dir && ev.key !== "Home" && ev.key !== "End") return;
            ev.preventDefault(); ev.stopPropagation();
            setSheetH((h) => ev.key === "Home" ? 32 : ev.key === "End" ? 56
              : Math.min(58, Math.max(30, h + dir * (ev.shiftKey ? 10 : 4))));
          }}
          onPointerDown={(ev) => { ev.preventDefault(); const y0 = ev.clientY, h0 = sheetH;
            const move = (e2: PointerEvent) => setSheetH(Math.min(58, Math.max(30, h0 + (y0 - e2.clientY) / window.innerHeight * 100)));
            const up = () => { window.removeEventListener("pointermove", move);
              window.removeEventListener("pointerup", up);
              window.removeEventListener("pointercancel", up);
              setSheetH((h) => h < 36 ? 32 : h < 50 ? 42 : 56); };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
            window.addEventListener("pointercancel", up); }}><span aria-hidden="true" /></div>}
        {rightOverlayE && <button className="icon-btn sheet-close" onClick={() => setRightOpen(false)}>
          <I d={icon.x} size={15} /> Close</button>}
        <div className="edit-head"><span>Edit</span>
          <span className="edit-head-actions">
            <button className="auto-btn presets-pill" title="Open presets"
              onClick={() => { setLeftOpen(true); setRightOpen(false); }}>
              <I d={icon.bookmark} size={13} /> Presets</button>
            <button className={`auto-btn ${showClipping ? "on" : ""}`} aria-pressed={showClipping}
              title="Show clipped shadows (blue) and highlights (red) on the photo"
              onClick={() => setShowClipping(!showClipping)}>Clipping</button>
            <button className={`auto-btn ${soloSections ? "on" : ""}`} aria-pressed={soloSections}
              title="Keep only one adjustment section open at a time"
              onClick={() => { const v = !soloSections; setSoloSections(v);
                try { localStorage.setItem("darkroom-solo-sections", v ? "1" : "0"); } catch { /* private mode */ } }}>Solo</button>
            <button className="auto-btn" disabled={autoBusy} title="Analyse this photo and set exposure, white balance, tone and colour automatically"
              onClick={runAutoGrade}>{autoBusy ? "Grading…" : "Auto grade"}</button>
            <button className={`auto-btn ${e.saturation <= -100 ? "on" : ""}`} aria-pressed={e.saturation <= -100}
              title="Black and white (Saturation -100)"
              onClick={() => setEdit({ saturation: e.saturation <= -100 ? 0 : -100 })}>B&amp;W</button>
          </span>
        </div>
        {winW < 1200 && !histOpen
          ? <button className="histogram-toggle" aria-expanded={false} onClick={() => setHistOpen(true)}>
              Histogram</button>
          : <>
              <Histogram photo={{ ...photo, edits: e }} />
              {winW < 1200 && <button className="mini-link" onClick={() => setHistOpen(false)}>Hide histogram</button>}
            </>}
        <div className="tool-strip" role="group" aria-label="Edit tools" onKeyDown={groupKeys}>
          {([["focal", "Focal", icon.focal], ["crop", "Crop", icon.crop],
             ["brush", "Mask", icon.brush], ["heal", "Heal", icon.heal], ["redeye", "Red-eye", icon.redeye]] as const).map(([t, label, ic]) => (
            <button key={t} aria-pressed={tool === t} title={label}
              className={`tool-btn ${tool === t ? "on" : ""}`}
              onClick={() => activateTool(t)}>
              <I d={ic} size={18} /><span>{label}</span>
            </button>
          ))}
        </div>
        <div className="profile-row">
          <label htmlFor="camera-profile">Profile</label>
          <select id="camera-profile" aria-label="Camera profile"
            value={(photo as any).cameraProfileId || "standard"}
            onChange={(ev) => {
              const prof = CAMERA_PROFILES.find((x) => x.id === ev.target.value);
              if (prof) applyLook(prof.id, prof.name, applyCameraProfile(e, prof.id),
                { cameraProfileId: prof.id });
            }}>
            {CAMERA_PROFILES.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </div>
        <SectionGroup solo={soloSections} initialOpenId="Light">
        <Section title="Light" defaultOpen={true} changed={e.exposure !== 0 || e.contrast !== 0 || e.basic.highlights !== 0 || e.basic.shadows !== 0 || e.basic.whites !== 0 || e.basic.blacks !== 0} onReset={() => setEdit({ exposure: 0, contrast: 0, basic: { ...e.basic, highlights: 0, shadows: 0, whites: 0, blacks: 0 } })}>
        {slider("Exposure", e.exposure, -100, 100, 1, stops, (v) => setEdit({ exposure: v }))}
        {slider("Contrast", e.contrast, -100, 100, 1, signed, (v) => setEdit({ contrast: v }))}
        {slider("Highlights", e.basic.highlights, -100, 100, 1, signed, (v) => setEdit({ basic: { ...e.basic, highlights: v } }))}
        {slider("Shadows", e.basic.shadows, -100, 100, 1, signed, (v) => setEdit({ basic: { ...e.basic, shadows: v } }))}
        {slider("Whites", e.basic.whites, -100, 100, 1, signed, (v) => setEdit({ basic: { ...e.basic, whites: v } }))}
        {slider("Blacks", e.basic.blacks, -100, 100, 1, signed, (v) => setEdit({ basic: { ...e.basic, blacks: v } }))}
</Section>
<Section title="Point Curve" defaultOpen={false} changed={differs(e.curves, dflt.curves)} onReset={() => setEdit({ curves: defaultEdits().curves })}>
        <ToneCurve curves={e.curves} onChange={(curves) => setEdit({ curves })} />
</Section>
<Section title="Color" defaultOpen={true} changed={e.basic.temp !== 0 || e.basic.tint !== 0 || e.basic.texture !== 0 || e.basic.clarity !== 0 || e.basic.dehaze !== 0 || e.basic.vibrance !== 0 || e.saturation !== 0} onReset={() => setEdit({ saturation: 0, basic: { ...e.basic, temp: 0, tint: 0, texture: 0, clarity: 0, dehaze: 0, vibrance: 0 } })}>
        <div className="wb-row"><span>White Balance</span>
          <span className="wb-value">{e.basic.temp === 0 && e.basic.tint === 0 ? "As Shot" : "Custom"}</span>
          <button className={`aspect-btn ${tool === "wb" ? "on" : ""}`} aria-pressed={tool === "wb"}
            title="Click a neutral area on the photo to set white balance"
            onClick={() => setTool(tool === "wb" ? "none" : "wb")}>
            <I d={icon.dropper} size={13} /></button>
        </div>
        {slider("Temp", e.basic.temp, -100, 100, 1, signed, (v) => setEdit({ basic: { ...e.basic, temp: v } }))}
        {slider("Tint", e.basic.tint, -100, 100, 1, signed, (v) => setEdit({ basic: { ...e.basic, tint: v } }))}
        {slider("Vibrance", e.basic.vibrance, -100, 100, 1, signed, (v) => setEdit({ basic: { ...e.basic, vibrance: v } }))}
        {slider("Saturation", e.saturation, -100, 100, 1, signed, (v) => setEdit({ saturation: v }))}
        <div className="subhead-row"><span>Presence</span></div>
        {slider("Texture", e.basic.texture, -100, 100, 1, signed, (v) => setEdit({ basic: { ...e.basic, texture: v } }))}
        {slider("Clarity", e.basic.clarity, -100, 100, 1, signed, (v) => setEdit({ basic: { ...e.basic, clarity: v } }))}
        {slider("Dehaze", e.basic.dehaze, -100, 100, 1, signed, (v) => setEdit({ basic: { ...e.basic, dehaze: v } }))}
</Section>
<Section title="Color mixer" defaultOpen={false} changed={differs(e.grading.hsl, dflt.grading.hsl)}
  onReset={() => setEdit({ grading: { ...e.grading, hsl: defaultEdits().grading.hsl } })}>
        <div className="chip-row" style={{ marginBottom: 12 }}>
          {HSL_BANDS.map((band) => (
            <button key={band} aria-pressed={hslBand === band} className={`aspect-btn ${hslBand === band ? "on" : ""}`} onClick={() => setHslBand(band)}>
              <span className="band-dot" style={{ background: `hsl(${band === "red" ? 0 : band === "orange" ? 30 : band === "yellow" ? 55 : band === "green" ? 120 : band === "aqua" ? 180 : band === "blue" ? 240 : band === "purple" ? 275 : 315} 70% 50%)` }} />
              {band[0].toUpperCase() + band.slice(1)}</button>
          ))}
        </div>
        {slider(`${hslBand} hue`, e.grading.hsl[hslBand].hue, -100, 100, 1, signed,
          (v) => setEdit({ grading: { ...e.grading, hsl: { ...e.grading.hsl, [hslBand]: { ...e.grading.hsl[hslBand], hue: v } } } }))}
        {slider(`${hslBand} saturation`, e.grading.hsl[hslBand].saturation, -100, 100, 1, signed,
          (v) => setEdit({ grading: { ...e.grading, hsl: { ...e.grading.hsl, [hslBand]: { ...e.grading.hsl[hslBand], saturation: v } } } }))}
        {slider(`${hslBand} luminance`, e.grading.hsl[hslBand].luminance, -100, 100, 1, signed,
          (v) => setEdit({ grading: { ...e.grading, hsl: { ...e.grading.hsl, [hslBand]: { ...e.grading.hsl[hslBand], luminance: v } } } }))}
</Section>
<Section title="Color grading" defaultOpen={false}
  changed={differs(e.grading.shadows, dflt.grading.shadows) || differs(e.grading.midtones, dflt.grading.midtones)
    || differs(e.grading.highlights, dflt.grading.highlights)
    || e.grading.blending !== dflt.grading.blending || e.grading.balance !== dflt.grading.balance}
  onReset={() => { const d = defaultEdits().grading;
    setEdit({ grading: { ...e.grading, shadows: d.shadows, midtones: d.midtones, highlights: d.highlights, blending: d.blending, balance: d.balance } }); }}>
        <div className="wheels">
          {(["shadows", "midtones", "highlights"] as const).map((zone) => (
            <ColorWheel key={zone} label={zone[0].toUpperCase() + zone.slice(1)}
              hue={e.grading[zone].hue} saturation={e.grading[zone].saturation}
              onChange={(hue, saturation) => setEdit({ grading: { ...e.grading, [zone]: { hue, saturation } } })} />
          ))}
        </div>
        {slider("Blending", e.grading.blending, 0, 100, 1, (v) => String(v),
          (v) => setEdit({ grading: { ...e.grading, blending: v } }), 50)}
        {slider("Balance", e.grading.balance, -100, 100, 1, signed,
          (v) => setEdit({ grading: { ...e.grading, balance: v } }))}
</Section>
<Section title="Detail" defaultOpen={false} changed={differs(e.detail, dflt.detail)} onReset={() => setEdit({ detail: defaultEdits().detail })}>

        {slider("Sharpening", e.detail.sharpen, 0, 150, 1, (v) => String(v), (v) => setEdit({ detail: { ...e.detail, sharpen: v } }))}
        {slider("Radius", e.detail.radius, 0.5, 3, 0.1, (v) => v.toFixed(1), (v) => setEdit({ detail: { ...e.detail, radius: v } }), 1)}
        {slider("Noise reduction", e.detail.noise, 0, 100, 1, (v) => String(v), (v) => setEdit({ detail: { ...e.detail, noise: v } }))}
        {slider("Color noise", e.detail.noiseColor, 0, 100, 1, (v) => String(v), (v) => setEdit({ detail: { ...e.detail, noiseColor: v } }))}

</Section>
<Section title="Lens" defaultOpen={false} changed={differs(e.lens, dflt.lens)} onReset={() => setEdit({ lens: defaultEdits().lens })}>
        {slider("Distortion", e.lens.distortion, -100, 100, 1, signed, (v) => setEdit({ lens: { ...e.lens, distortion: v } }))}
        {slider("Vignette", e.lens.vignette, -100, 100, 1, signed, (v) => setEdit({ lens: { ...e.lens, vignette: v } }))}
        {slider("Chromatic fringe", e.lens.chromatic, -100, 100, 1, signed, (v) => setEdit({ lens: { ...e.lens, chromatic: v } }))}
</Section>
<Section title="Geometry" defaultOpen={false} changed={differs(e.transform, dflt.transform) || e.straighten !== 0 || e.flipH || e.flipV || e.rotate !== 0} onReset={() => setEdit({ transform: defaultEdits().transform, straighten: 0, flipH: false, flipV: false, rotate: 0 })}>

        {slider("Vertical", e.transform.vertical, -100, 100, 1, signed, (v) => setEdit({ transform: { ...e.transform, vertical: v } }))}
        {slider("Horizontal", e.transform.horizontal, -100, 100, 1, signed, (v) => setEdit({ transform: { ...e.transform, horizontal: v } }))}
        {slider("Scale", e.transform.scale, 50, 150, 1, (v) => v + "%", (v) => setEdit({ transform: { ...e.transform, scale: v } }), 100)}
        {slider("Straighten", e.straighten, -45, 45, 0.1, (v) => v.toFixed(1) + "°", (v) => setEdit({ straighten: v }))}
        <div className="chip-row">
          <button aria-pressed={e.flipH} className={`aspect-btn ${e.flipH ? "on" : ""}`} onClick={() => setEdit({ flipH: !e.flipH })}><I d={icon.flip} size={14} /> Flip horizontal</button>
          <button aria-pressed={e.flipV} className={`aspect-btn ${e.flipV ? "on" : ""}`} onClick={() => setEdit({ flipV: !e.flipV })}>Flip vertical</button>
          <button className="aspect-btn" onClick={() => setEdit({ rotate: (e.rotate + 90) % 360 })}><I d={icon.rotate} size={14} /> Rotate 90°</button>
        </div>

</Section>
<Section title="Effects" defaultOpen={false} changed={differs(e.effects, dflt.effects)} onReset={() => setEdit({ effects: defaultEdits().effects })}>

        {slider("Grain", e.effects.grain, 0, 100, 1, (v) => String(v), (v) => setEdit({ effects: { ...e.effects, grain: v } }))}
        {slider("Grain size", e.effects.grainSize, 0, 100, 1, (v) => String(v), (v) => setEdit({ effects: { ...e.effects, grainSize: v } }), 25)}
        {slider("Grain roughness", e.effects.grainRoughness, 0, 100, 1, (v) => String(v), (v) => setEdit({ effects: { ...e.effects, grainRoughness: v } }), 50)}
        {slider("Vignette", e.effects.vignette, -100, 100, 1, signed, (v) => setEdit({ effects: { ...e.effects, vignette: v } }))}
        {slider("Vignette midpoint", e.effects.vignetteMidpoint, 0, 100, 1, (v) => String(v), (v) => setEdit({ effects: { ...e.effects, vignetteMidpoint: v } }), 50)}
        {slider("Vignette feather", e.effects.vignetteFeather, 0, 100, 1, (v) => String(v), (v) => setEdit({ effects: { ...e.effects, vignetteFeather: v } }), 50)}

</Section>
<Section title="Calibration" defaultOpen={false} changed={differs(e.calibration, dflt.calibration)} onReset={() => setEdit({ calibration: defaultEdits().calibration })}>

        {slider("Shadow tint", e.calibration.shadowTint, -100, 100, 1, signed, (v) => setEdit({ calibration: { ...e.calibration, shadowTint: v } }))}
        {slider("Red primary hue", e.calibration.redHue, -100, 100, 1, signed, (v) => setEdit({ calibration: { ...e.calibration, redHue: v } }))}
        {slider("Red primary sat", e.calibration.redSat, -100, 100, 1, signed, (v) => setEdit({ calibration: { ...e.calibration, redSat: v } }))}
        {slider("Green primary hue", e.calibration.greenHue, -100, 100, 1, signed, (v) => setEdit({ calibration: { ...e.calibration, greenHue: v } }))}
        {slider("Green primary sat", e.calibration.greenSat, -100, 100, 1, signed, (v) => setEdit({ calibration: { ...e.calibration, greenSat: v } }))}
        {slider("Blue primary hue", e.calibration.blueHue, -100, 100, 1, signed, (v) => setEdit({ calibration: { ...e.calibration, blueHue: v } }))}
        {slider("Blue primary sat", e.calibration.blueSat, -100, 100, 1, signed, (v) => setEdit({ calibration: { ...e.calibration, blueSat: v } }))}

</Section>
{rightExtra}
<Section title="Masking" defaultOpen={false} changed={e.masks.length > 0} onReset={() => setEdit({ masks: [] })}>
        <p className="hint-text" style={{ marginTop: 0 }}>Smart masks — real segmentation on this device; your photo is not uploaded</p>
        <div className="chip-row" style={{ marginBottom: 8 }}>
          <button className="aspect-btn" disabled={Boolean(segBusy)} onClick={() => runSegmentation("subject")}><I d={icon.sparkle} size={13} /> Subject</button>
          <button className="aspect-btn" disabled={Boolean(segBusy)} onClick={() => runSegmentation("sky")}><I d={icon.sparkle} size={13} /> Sky</button>
          <button className="aspect-btn" disabled={Boolean(segBusy)} onClick={() => runSegmentation("background")}><I d={icon.sparkle} size={13} /> Background</button>
          <button className="aspect-btn" disabled={Boolean(segBusy)} onClick={() => runSegmentation("people")}><I d={icon.sparkle} size={13} /> People</button>
        </div>
        {segBusy && <p className="hint-text" role="status">{segBusy}{" "}
          <button className="btn small" onClick={() => segAbortRef.current?.abort()}>Cancel</button>
          <span> Cancelling works while queued or loading; a running detection finishes first.</span></p>}
        {!segBusy && !segmenterLoaded() && (
          <p className="hint-text">First use downloads the segmentation model (about {SEG_DOWNLOAD_MB} MB) and caches it in this browser.</p>)}
        {segChoices && segChoices.labels.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <p className="hint-text">Detected regions — tap one to mask it{segChoices.kind === "background" ? " (mask covers everything else)" : ""}:</p>
            <div className="chip-row">
              {segChoices.labels.slice(0, 8).map((l) => (
                <button key={l.label} className="aspect-btn"
                  onClick={() => addSegMask(segChoices.kind, l, "SegFormer ADE20K (in-browser)", segChoices.kind === "background")}>
                  {l.label} · {Math.round(l.coverage * 100)}%</button>
              ))}
            </div>
          </div>
        )}
        {segChoices && (
          <p className="hint-text" style={{ marginBottom: 12 }}>
            No model? <button className="mini-link" onClick={() => { addMask(segChoices.kind); setSegChoices(null); }}>
              Use the {segChoices.kind} approximation instead</button> (color/position guess, not segmentation).
          </p>
        )}
        <p className="hint-text">Manual masks</p>
        <div className="chip-row" style={{ marginBottom: 12 }}>
          <button className="aspect-btn" onClick={() => addMask("brush")}><I d={icon.plus} size={13} /> Brush</button>
          <button className="aspect-btn" onClick={() => addMask("radial")}><I d={icon.plus} size={13} /> Radial</button>
          <button className="aspect-btn" onClick={() => addMask("linear")}><I d={icon.plus} size={13} /> Linear</button>
          <button className="aspect-btn" onClick={() => addMask("luminance")}><I d={icon.plus} size={13} /> Luminance</button>
          <button className="aspect-btn" onClick={() => addMask("color")}><I d={icon.plus} size={13} /> Color range</button>
        </div>
        {e.masks.length > 0 && (
          <div className="chip-row" style={{ marginBottom: 12 }}>
            {e.masks.map((m) => (
              <button key={m.id} aria-pressed={activeMask?.id === m.id} className={`aspect-btn ${activeMask?.id === m.id ? "on" : ""}`}
                onClick={() => { setActiveMaskId(m.id); setActiveComponentId(null); setShowMaskOverlay(true);
                  if (m.type === "brush") activateTool("brush"); }}>{m.name}</button>
            ))}
          </div>
        )}
        {activeMask && (
          <div className="sub-panel">
            <div className="row wrap">
              <input className="text-input grow" value={activeMask.name} aria-label="Mask name"
                onChange={(ev) => patchMask(activeMask.id, { name: ev.target.value })} />
              <button className="btn danger small" onClick={() => {
                setEdit({ masks: e.masks.filter((m) => m.id !== activeMask.id) }); setActiveMaskId(null);
              }}><I d={icon.trash} size={14} /> Delete mask</button>
            </div>
            {slider("Mask exposure", activeMask.exposure, -100, 100, 1, stops, (v) => patchMask(activeMask.id, { exposure: v }))}
            {slider("Mask contrast", activeMask.contrast, -100, 100, 1, signed, (v) => patchMask(activeMask.id, { contrast: v }))}
            {slider("Mask saturation", activeMask.saturation, -100, 100, 1, signed, (v) => patchMask(activeMask.id, { saturation: v }))}
            {slider("Feather", activeMask.feather, 0, 100, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { feather: v }), 50)}
            {activeMask.seg && (
              <p className="hint-text">Segmented region: {activeMask.seg.label} · {activeMask.seg.model}. Feather softens its edge.</p>)}
            {!activeMask.seg && ["subject", "sky", "background", "people"].includes(activeMask.type) && (<>
              <p className="hint-text">Approximation mask (color/position guess, not segmentation).</p>
              {slider("Threshold", (activeMask as any).threshold ?? 50, 0, 100, 1, (v) => String(v),
                (v) => patchMask(activeMask.id, { threshold: v } as any), 50)}
            </>)}
            {activeMask.type === "luminance" && (<>
              {slider("Target brightness", activeMask.cx, 0, 100, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { cx: v }), 50)}
              {slider("Brightness range", activeMask.rx, 2, 90, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { rx: v }), 35)}
            </>)}
            {activeMask.type === "color" && (<>
              {slider("Target hue", activeMask.angle, 0, 360, 1, (v) => v + "°", (v) => patchMask(activeMask.id, { angle: v }), 240)}
              {slider("Hue range", activeMask.rx, 2, 90, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { rx: v }), 25)}
            </>)}
            {activeMask.type === "people" && !activeMask.seg && (<>
              {slider("Zone across", activeMask.cx, 0, 100, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { cx: v, zones: [{ x: v, y: activeMask.cy, rx: activeMask.rx, ry: activeMask.ry }] } as any))}
              {slider("Zone down", activeMask.cy, 0, 100, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { cy: v, zones: [{ x: activeMask.cx, y: v, rx: activeMask.rx, ry: activeMask.ry }] } as any))}
              {slider("Zone width", activeMask.rx, 2, 90, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { rx: v, zones: [{ x: activeMask.cx, y: activeMask.cy, rx: v, ry: activeMask.ry }] } as any))}
              {slider("Zone height", activeMask.ry, 2, 90, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { ry: v, zones: [{ x: activeMask.cx, y: activeMask.cy, rx: activeMask.rx, ry: v }] } as any))}
            </>)}
            {activeMask.type === "brush" && (
              <div className="row wrap">
                <span className="hint-text grow">{activeMask.points.length ? `${activeMask.points.length} brush dabs painted.` : "Nothing painted yet."}</span>
                {activeMask.points.length > 0 && (
                  <button className="mini-link" onClick={() => patchMask(activeMask.id, { points: activeMask.points.slice(0, -12) })}>Undo last strokes</button>
                )}
                {activeMask.points.length > 0 && (
                  <button className="mini-link" onClick={() => patchMask(activeMask.id, { points: [] })}>Clear painting</button>
                )}
              </div>
            )}
            {activeMask.type === "radial" && (<>
              {slider("Centre across", activeMask.cx, 0, 100, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { cx: v }), 50)}
              {slider("Centre down", activeMask.cy, 0, 100, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { cy: v }), 50)}
              {slider("Width", activeMask.rx, 2, 90, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { rx: v }), 32)}
              {slider("Height", activeMask.ry, 2, 90, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { ry: v }), 32)}
            </>)}
            {activeMask.type === "linear" && (<>
              {slider("Centre across", activeMask.cx, 0, 100, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { cx: v }), 50)}
              {slider("Centre down", activeMask.cy, 0, 100, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { cy: v }), 50)}
              {slider("Gradient length", activeMask.rx, 2, 90, 1, (v) => v + "%", (v) => patchMask(activeMask.id, { rx: v }), 32)}
              {slider("Angle", activeMask.angle, 0, 360, 1, (v) => v + "°", (v) => patchMask(activeMask.id, { angle: v }), 90)}
            </>)}
            <div className="subhead-row"><span>Add to mask</span></div>
            <div className="chip-row" style={{ marginBottom: 8 }}>
              {(["brush", "radial", "linear"] as const).map((t) => (
                <button key={"add-" + t} className="aspect-btn" onClick={() => addComponent("add", t)}>
                  <I d={icon.plus} size={13} /> {t[0].toUpperCase() + t.slice(1)}</button>
              ))}
            </div>
            <div className="subhead-row"><span>Subtract from mask</span></div>
            <div className="chip-row" style={{ marginBottom: 8 }}>
              {(["brush", "radial", "linear"] as const).map((t) => (
                <button key={"sub-" + t} className="aspect-btn" onClick={() => addComponent("subtract", t)}>
                  − {t[0].toUpperCase() + t.slice(1)}</button>
              ))}
            </div>
            {(activeMask.components?.length || 0) > 0 && (
              <div className="chip-row" style={{ marginBottom: 8 }}>
                <button aria-pressed={!activeComponent} className={`aspect-btn ${!activeComponent ? "on" : ""}`}
                  onClick={() => setActiveComponentId(null)}>Base shape</button>
                {activeMask.components!.map((c, i) => (
                  <button key={c.id} aria-pressed={activeComponent?.id === c.id} className={`aspect-btn ${activeComponent?.id === c.id ? "on" : ""}`}
                    onClick={() => { setActiveComponentId(c.id); setShowMaskOverlay(true);
                      if (c.type === "brush") activateTool("brush"); }}>
                    {c.mode === "add" ? "+" : "−"} {c.type} {i + 1}</button>
                ))}
              </div>
            )}
            {activeComponent && (
              <div className="sub-panel" style={{ marginBottom: 10 }}>
                <div className="row wrap">
                  <span className="hint-text grow">{activeComponent.mode === "add" ? "Added" : "Subtracted"} {activeComponent.type} shape</span>
                  <button className="mini-link" onClick={() => {
                    patchMask(activeMask.id, { components: (activeMask.components || []).filter((c) => c.id !== activeComponent.id) });
                    setActiveComponentId(null);
                  }}>Delete shape</button>
                </div>
                {activeComponent.type === "brush" && (
                  <div className="row wrap">
                    <span className="hint-text grow">{activeComponent.points.length
                      ? `${activeComponent.points.length} brush dabs painted.` : "Paint on the photo."}</span>
                    {activeComponent.points.length > 0 && (
                      <button className="mini-link" onClick={() => patchComponent(activeComponent.id, { points: [] })}>Clear painting</button>)}
                  </div>
                )}
                {activeComponent.type !== "brush" && (<>
                  {slider("Shape across", activeComponent.cx, 0, 100, 1, (v) => v + "%", (v) => patchComponent(activeComponent.id, { cx: v }), 50)}
                  {slider("Shape down", activeComponent.cy, 0, 100, 1, (v) => v + "%", (v) => patchComponent(activeComponent.id, { cy: v }), 50)}
                  {slider(activeComponent.type === "linear" ? "Gradient length" : "Shape width", activeComponent.rx, 2, 90, 1, (v) => v + "%", (v) => patchComponent(activeComponent.id, { rx: v }), 28)}
                  {activeComponent.type === "radial" &&
                    slider("Shape height", activeComponent.ry, 2, 90, 1, (v) => v + "%", (v) => patchComponent(activeComponent.id, { ry: v }), 28)}
                  {activeComponent.type === "linear" &&
                    slider("Shape angle", activeComponent.angle, 0, 360, 1, (v) => v + "°", (v) => patchComponent(activeComponent.id, { angle: v }), 90)}
                </>)}
              </div>
            )}
            <div className="chip-row">
              <button className={`aspect-btn ${showMaskOverlay ? "on" : ""}`} aria-pressed={showMaskOverlay}
                title="Show the mask as a red overlay on the photo"
                onClick={() => setShowMaskOverlay(!showMaskOverlay)}>Overlay</button>
              <button className={`aspect-btn ${activeMask.invert ? "on" : ""}`} aria-pressed={Boolean(activeMask.invert)}
                onClick={() => patchMask(activeMask.id, { invert: !activeMask.invert })}>
                Invert mask</button>
            </div>
          </div>
        )}
</Section>
<Section title="Healing and Clone" defaultOpen={false} changed={e.heals.length > 0 || e.redeye.length > 0} onReset={() => setEdit({ heals: [], redeye: [] })}>
        {e.heals.length === 0
          ? <p className="hint-text">No spots removed yet.</p>
          : (<>
            <div className="chip-row" style={{ marginBottom: 10 }}>
              {e.heals.map((h, i) => (
                <button key={h.id} aria-pressed={activeHeal?.id === h.id} className={`aspect-btn ${activeHeal?.id === h.id ? "on" : ""}`}
                  onClick={() => { setActiveHealId(h.id); activateTool("heal"); }}>
                  {h.mode === "heal" ? "Heal" : h.mode === "content" ? "Content-aware" : "Clone"}</button>
              ))}
            </div>
            {activeHeal && (
              <div className="sub-panel">
                {slider("Spot radius", activeHeal.r, 0.5, 20, 0.5, (v) => v + "%",
                  (v) => setEdit({ heals: e.heals.map((h) => h.id === activeHeal.id ? { ...h, r: v } : h) }))}
                {slider("Source across", activeHeal.sx, 0, 100, 1, (v) => v + "%",
                  (v) => setEdit({ heals: e.heals.map((h) => h.id === activeHeal.id ? { ...h, sx: v } : h) }))}
                {slider("Source down", activeHeal.sy, 0, 100, 1, (v) => v + "%",
                  (v) => setEdit({ heals: e.heals.map((h) => h.id === activeHeal.id ? { ...h, sy: v } : h) }))}
                {slider("Feather", activeHeal.feather, 0, 100, 1, (v) => v + "%",
                  (v) => setEdit({ heals: e.heals.map((h) => h.id === activeHeal.id ? { ...h, feather: v } : h) }))}
                <div className="row wrap">
                  <button className="mini-link" onClick={() => setEdit({ heals: e.heals.slice(0, -1) })}>Undo last spot</button>
                  <button className="mini-link" onClick={() => {
                    setEdit({ heals: e.heals.filter((h) => h.id !== activeHeal.id) }); setActiveHealId(null);
                  }}>Delete this spot</button>
                  <button className="mini-link" onClick={() => { setEdit({ heals: [] }); setActiveHealId(null); }}>Clear all spots</button>
                </div>
              </div>
            )}
          </>)}
</Section>
<Section title="Crop and Straighten" defaultOpen={false} changed={e.aspect !== "original" || e.zoom !== 1 || e.focalX !== 50 || e.focalY !== 50 || Boolean(e.cropRect) || e.straighten !== 0} onReset={() => setEdit({ aspect: 'original', zoom: 1, focalX: 50, focalY: 50, cropRect: null, straighten: 0 })}>
<div className="chip-row" style={{ marginBottom: 14 }}>
          {(["free", "original", "1:1", "4:5", "3:2", "16:9"] as Aspect[]).map((a) => (
            <button key={a} aria-pressed={e.aspect === a} className={`aspect-btn ${e.aspect === a ? "on" : ""}`} onClick={() => setEdit({ aspect: a })}>
              {a === "original" ? "Original shape" : a === "free" ? "Free (drag handles)" : a}</button>
          ))}
        </div>
        {slider("Crop zoom", e.zoom, 1, 3, 0.01, (v) => v.toFixed(2) + "x", (v) => setEdit({ zoom: v }), 1)}
        {slider("Focal across", e.focalX, 0, 100, 1, (v) => v + "%", (v) => setEdit({ focalX: v }), 50)}
        {slider("Focal down", e.focalY, 0, 100, 1, (v) => v + "%", (v) => setEdit({ focalY: v }), 50)}
        {slider("Straighten", e.straighten, -45, 45, 0.1, (v) => v.toFixed(1) + "°", (v) => setEdit({ straighten: v }))}
        <div className="chip-row">
          <button className="aspect-btn" onClick={() => activateTool("crop")}><I d={icon.crop} size={14} /> Crop overlay and handles</button>
          <button aria-pressed={e.flipH} className={`aspect-btn ${e.flipH ? "on" : ""}`} onClick={() => setEdit({ flipH: !e.flipH })}>Flip</button>
          <button className="aspect-btn" onClick={() => setEdit({ rotate: (e.rotate + 90) % 360 })}>Rotate 90°</button>
        </div>

</Section>
<Section title="Presets" defaultOpen={false}>
        <div className="row wrap">
          <input className="text-input grow" value={presetName} onChange={(ev) => setPresetName(ev.target.value)}
            placeholder="Preset name, e.g. Warm coast" aria-label="Preset name" />
          <button className="btn small" onClick={() => { onSavePreset(presetName, e); setPresetName(""); }}>Save preset</button>
        </div>
        <p className="hint-text">Apply or delete presets from the left panel.</p>
        <div className="row wrap" style={{ marginTop: 10 }}>
          <button className="btn ghost small" onClick={exportPresets} disabled={!presets.length}>
            <I d={icon.download} size={14} /> Export presets (JSON)</button>
          <button className="btn ghost small" onClick={() => importRef.current?.click()}>
            <I d={icon.upload} size={14} /> Import presets (JSON)</button>
          <input ref={importRef} type="file" accept="application/json,.json" hidden
            onChange={(ev) => { if (ev.target.files?.[0]) importFile(ev.target.files[0]); ev.target.value = ""; }} />
        </div>
</Section>
      </SectionGroup>
      </aside>)}
      {(rightInlineE || rightOverlayE || isMobile) && (
        <div className="settings-row" role="toolbar" aria-label="Settings">
          <button onClick={() => onCopySettings(e)} title="Copy this photo's settings">
            <I d={icon.copy} size={14} /> Copy</button>
          <button disabled={!settingsClipboard} title="Paste copied settings onto this photo"
            onClick={() => {
              if (!settingsClipboard) return;
              onPatch({ edits: normalizeEdits({ ...settingsClipboard, focalX: e.focalX, focalY: e.focalY, cropRect: e.cropRect, masks: e.masks, heals: e.heals, redeye: e.redeye }) });
              say("Settings pasted onto this photo. Masks, healing and crop position stayed with this photo.");
            }}><I d={icon.paste} size={14} /> Paste</button>
          <button title={syncCount
              ? `Choose which settings to sync to ${syncCount} selected photo${syncCount === 1 ? "" : "s"}`
              : "Select photos in Cull first, then Sync applies this photo's settings to them"}
            onClick={() => {
              if (!syncCount) { say("Select photos in Cull first, then Sync applies this photo's settings to them."); return; }
              setSyncOpen(true);
            }}>
            <I d={icon.layers} size={14} /> Sync{syncCount ? ` (${syncCount})` : ""}</button>
          <button disabled={!edited(e)} title="Reset all edits on this photo"
            onClick={() => { nextHistoryLabel = "Reset all edits";
              onPatch({ edits: defaultEdits() }); setActiveMaskId(null); setActiveHealId(null); say("All edits reset."); }}>
            <I d={icon.undo} size={14} /> Reset</button>
        </div>
      )}
      </div>
      {syncOpen && (
        <div className="shortcuts-scrim" onClick={() => setSyncOpen(false)}>
          <div ref={syncRef} className="shortcuts-card sync-card" role="dialog" aria-modal="true"
            aria-labelledby="sync-title" tabIndex={-1} onClick={(ev) => ev.stopPropagation()}>
            <h2 id="sync-title">Sync settings</h2>
            <p className="hint-text" style={{ marginTop: 0 }}>
              Copy the ticked groups from {photo.name} to {syncCount} selected
              photo{syncCount === 1 ? "" : "s"}. Unticked groups stay as they are on each photo.</p>
            <div className="row" style={{ marginBottom: 10 }}>
              <button className="filter-btn" onClick={() =>
                setSyncChecked(new Set(SYNC_GROUPS.map((g) => g.id)))}>Check all</button>
              <button className="filter-btn" onClick={() => setSyncChecked(new Set())}>Check none</button>
            </div>
            <div className="sync-groups">
              {SYNC_GROUPS.map((g, i) => (
                <label key={g.id} className={`sync-group ${syncChecked.has(g.id) ? "on" : ""}`}>
                  <input type="checkbox" checked={syncChecked.has(g.id)}
                    data-autofocus={i === 0 ? true : undefined}
                    onChange={() => setSyncChecked((prev) => {
                      const next = new Set(prev);
                      if (next.has(g.id)) next.delete(g.id); else next.add(g.id);
                      return next;
                    })} />
                  <span className="grow"><strong>{g.label}</strong>
                    <span className="sync-hint">{g.hint}</span></span>
                </label>
              ))}
            </div>
            <div className="row" style={{ marginTop: 14 }}>
              <button className="btn ghost grow" onClick={() => setSyncOpen(false)}>Cancel</button>
              <button className="btn grow" disabled={!syncChecked.size}
                onClick={() => { setSyncOpen(false); onSyncSettings(e, [...syncChecked]); }}>
                Sync {syncChecked.size} group{syncChecked.size === 1 ? "" : "s"} to {syncCount} photo{syncCount === 1 ? "" : "s"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
