"use client";
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Collection, CoverCrop, Photo, QueueItem } from "@/lib/types";
import { filterCss, hasAdvancedEdits, normalizeEdits } from "@/lib/types";
import { histogramData, renderEdited } from "@/lib/render";
import { previewCacheKey, thumbSrc } from "@/lib/preview";
export { previewCacheKey, thumbSrc };

/* Shared edited-preview renderer: every thumbnail/preview (grid, filmstrip,
   Map, Book, Print, Slideshow, queue, cover) goes through renderEdited --
   the same renderer export/publish/PDF use -- so edits look identical
   everywhere. Unedited photos skip the canvas pass. Renders are cached by
   photo + edit stack and capped at 3 concurrent canvas jobs. */
/* Byte-capped LRU: data URLs for 720px previews are hundreds of KB, so
 * an entry-count cap alone could retain >100MB. */
const PREVIEW_CACHE_MAX_BYTES = 24_000_000;
type PreviewEntry = { job: Promise<string | null>; bytes: number;
  refs: number; settled: boolean; controller: AbortController };
const previewCache = new Map<string, PreviewEntry>();
let previewCacheBytes = 0;
function previewCacheSet(key: string, job: Promise<string | null>,
  controller: AbortController) {
  const entry: PreviewEntry = { job, bytes: 0, refs: 0, settled: false, controller };
  previewCache.set(key, entry);
  job.then((url) => {
    entry.settled = true;
    entry.bytes = url ? url.length : 0;
    previewCacheBytes += entry.bytes;
    while ((previewCache.size > 120 || previewCacheBytes > PREVIEW_CACHE_MAX_BYTES)
        && previewCache.size > 1) {
      const oldest = previewCache.keys().next().value as string;
      if (oldest === key) break;
      previewCacheBytes -= previewCache.get(oldest)?.bytes || 0;
      previewCache.delete(oldest);
    }
  }).catch(() => {});
}
function previewCacheDelete(key: string) {
  const entry = previewCache.get(key);
  if (entry) { previewCacheBytes -= entry.bytes; previewCache.delete(key); }
}

let previewJobs = 0;
type PreviewWaiter = { resolve: () => void; cancelled: boolean };
const previewWaiters: PreviewWaiter[] = [];
async function renderPreview(
  photo: Photo, maxDim: number, signal: AbortSignal,
): Promise<string | null> {
  // Queued jobs for unmounted thumbnails are dropped, not rendered:
  // the waiter is cancelled and skipped when its turn comes.
  while (previewJobs >= 3) {
    if (signal.aborted) return null;
    const waiter: PreviewWaiter = { resolve: () => {}, cancelled: false };
    await new Promise<void>((r) => {
      waiter.resolve = r;
      previewWaiters.push(waiter);
      signal.addEventListener("abort", () => { waiter.cancelled = true; r(); },
        { once: true });
    });
    if (waiter.cancelled || signal.aborted) return null;
  }
  previewJobs++;
  try { return (await renderEdited(photo, maxDim, { signal })).dataUrl; }
  catch { return null; }
  finally {
    previewJobs--;
    let next = previewWaiters.shift();
    while (next?.cancelled) next = previewWaiters.shift();
    next?.resolve();
  }
}
export function EditedPreview({ photo, alt = "", className, style, fit = "contain", maxDim = 720, srcOverride, eager = false }: {
  photo: Photo; alt?: string; className?: string; style?: React.CSSProperties;
  fit?: "contain" | "cover"; maxDim?: number; srcOverride?: string;
  /** Single/compare/reference panes: load now, not lazily, so
   *  auto-advance never lands on a blank frame. */
  eager?: boolean;
}) {
  const rawSrc = srcOverride || photo.src;
  const src = thumbSrc(rawSrc, maxDim);
  // Memoised by edits identity: grid re-renders do not re-normalise and
  // re-stringify every photo's edit stack on every frame.
  const edits = useMemo(() => normalizeEdits(photo.edits), [photo.edits]);
  const editsKey = useMemo(() => JSON.stringify(edits), [edits]);
  const isEdited = edits.exposure !== 0 || edits.contrast !== 0 || edits.saturation !== 0
    || edits.zoom !== 1 || edits.aspect !== "original" || hasAdvancedEdits(edits);
  const key = previewCacheKey(photo, rawSrc, maxDim, editsKey);
  const [rendered, setRendered] =
    useState<{ key: string; url: string; failed: boolean }>({ key: "", url: "", failed: false });
  useEffect(() => {
    if (!isEdited || !src) return;
    let alive = true;
    let entry = previewCache.get(key);
    if (entry) {
      /* LRU: refresh recency instead of clearing the whole cache. */
      previewCache.delete(key); previewCache.set(key, entry);
    } else {
      const controller = new AbortController();
      const job = renderPreview({ ...photo, src, edits: JSON.parse(editsKey) },
        maxDim, controller.signal);
      previewCacheSet(key, job, controller);
      entry = previewCache.get(key);
    }
    /* Refcounted: one thumbnail unmounting must not abort a shared
     * job other mounts still need, nor poison the cache with the
     * aborted null. Abort+evict only when the last user leaves. */
    entry!.refs++;
    const mine = entry!;
    mine.job.then((u) => {
      if (!u && previewCache.get(key) === mine) previewCacheDelete(key);
      if (alive) setRendered({ key, url: u || "", failed: !u });
    });
    return () => {
      alive = false;
      mine.refs--;
      if (mine.refs <= 0 && !mine.settled) {
        mine.controller.abort();
        if (previewCache.get(key) === mine) previewCacheDelete(key);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, isEdited]);
  /* Only the render for the current key may show; anything else is the
     CSS-filtered original placeholder, never a stale edit. */
  const url = rendered.key === key ? rendered.url : "";
  const failed = rendered.key === key && rendered.failed;
  const srcSetWidths = [320, 640, 1024].filter((w) => w <= Math.max(320, maxDim * 2));
  const srcSet = !url && rawSrc.startsWith("/api/photo?") && maxDim <= 1024
    ? srcSetWidths.map((w) => `${rawSrc}&w=${w} ${w}w`).join(", ")
    : undefined;
  return (
    <img src={url || src} srcSet={srcSet}
      sizes={srcSet ? `${Math.min(maxDim, 1024)}px` : undefined}
      alt={alt} loading={eager ? "eager" : "lazy"} decoding="async" fetchPriority={eager ? "high" : "low"} draggable={false} className={className}
      data-preview-failed={failed || undefined}
      style={{ objectFit: fit, ...(url ? {} : { filter: filterCss(edits) }), ...style }} />
  );
}

const I = ({ d, size = 16 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
const ic = {
  send: "M4 12 20 4l-5 16-3.5-6.5zM11.5 13.5 20 4",
  queue: "M4 6h13M4 12h13M4 18h8M19 15l3 3-3 3",
  cover: "M4 5h16v14H4zM4 5l8 7 8-7",
  x: "M6 6l12 12M18 6L6 18",
  check: "M4.5 12.5 10 18 19.5 6.5",
  refresh: "M20 12a8 8 0 1 1-2.3-5.6M20 3v5h-5",
};
export type Section = { id: string; title: string; coverX?: number; coverY?: number; coverZoom?: number };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now());

export function Range({ label, value, min, max, step = 1, fmt, onChange, defaultValue, editText, parseText }: {
  label: string; value: number; min: number; max: number; step?: number;
  fmt: (v: number) => string; onChange: (v: number) => void; defaultValue?: number;
  /* editText/parseText let the typed value use display units (e.g. stops). */
  editText?: (v: number) => string; parseText?: (t: string) => number | null;
}) {
  const reset = defaultValue ?? (min <= 0 && max >= 0 ? 0 : min);
  const changed = Math.abs(value - reset) > 1e-9;
  const [editing, setEditing] = useState<string | null>(null);
  const clampStep = (v: number) =>
    Math.round(Math.min(max, Math.max(min, v)) / step) * step;
  const commit = () => {
    if (editing === null) return;
    const parsed = parseText ? parseText(editing) : parseFloat(editing);
    setEditing(null);
    if (parsed !== null && Number.isFinite(parsed)) onChange(clampStep(parsed));
  };
  const openTypeIn = () =>
    setEditing(editText ? editText(value) : String(Math.round(value * 100) / 100));
  const scrubbedAt = useRef(0);
  /* Drag the value to scrub; a plain click (no drag) opens type-in. */
  const scrub = (ev: React.PointerEvent) => {
    ev.preventDefault();
    const startX = ev.clientX, startV = value, span = max - min;
    let moved = false;
    const move = (e: PointerEvent) => {
      if (Math.abs(e.clientX - startX) > 3) moved = true;
      if (!moved) return;
      const fine = e.shiftKey ? 0.1 : 1;
      onChange(clampStep(startV + ((e.clientX - startX) / 120) * span * fine));
    };
    const done = (cancelled: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      scrubbedAt.current = Date.now();
      if (!cancelled && !moved) openTypeIn();
    };
    const up = () => done(false);
    const cancel = () => done(true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };
  /* Own the drag instead of relying on the native range gesture.
     Inside the scrolling adjustments sheet the native control loses
     touch drags: the browser claims the gesture for panning as soon
     as the finger drifts vertically and cancels the slider, so on a
     phone the circle does not move (and tapping the track never
     jumps the value on iOS, while on Android it jumps even when the
     intent was to scroll the sheet). So: touch-action:none in CSS
     plus a non-passive touchstart preventDefault stop the browser
     and the native control from taking the gesture, and pointer
     events here decide by direction -- horizontal moves the value,
     clearly vertical scrolls the sheet by hand (with momentum).
     Mouse keeps native-feeling behaviour: click the track to jump,
     grab the circle to drag relative, Shift for fine. */
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const stop = (e: TouchEvent) => e.preventDefault();
    input.addEventListener("touchstart", stop, { passive: false });
    return () => input.removeEventListener("touchstart", stop);
  }, []);
  const dragRef = useRef<null | {
    id: number; startX: number; startY: number; lastX: number; lastY: number;
    startValue: number; current: number; touch: boolean;
    mode: "pending" | "slider" | "scroll";
    scroller: HTMLElement | null; velY: number; lastT: number;
  }>(null);
  const valueAtX = (input: HTMLInputElement, clientX: number) => {
    const r = input.getBoundingClientRect();
    const inset = 8; /* half the circle, so the ends stay reachable */
    const frac = (clientX - r.left - inset) / Math.max(1, r.width - inset * 2);
    return clampStep(min + Math.min(1, Math.max(0, frac)) * (max - min));
  };
  const findScroller = (el: HTMLElement) => {
    for (let n = el.parentElement; n; n = n.parentElement) {
      const oy = getComputedStyle(n).overflowY;
      if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight) return n;
    }
    return null;
  };
  const dragStart = (ev: React.PointerEvent<HTMLInputElement>) => {
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    ev.preventDefault();
    const input = ev.currentTarget;
    try { input.setPointerCapture(ev.pointerId); } catch { /* already released */ }
    input.focus({ preventScroll: true });
    const r = input.getBoundingClientRect();
    const thumbX = r.left + 8 + ((value - min) / (max - min)) * (r.width - 16);
    const nearThumb = Math.abs(ev.clientX - thumbX) <= 26;
    const touch = ev.pointerType !== "mouse";
    dragRef.current = {
      id: ev.pointerId, startX: ev.clientX, startY: ev.clientY,
      lastX: ev.clientX, lastY: ev.clientY,
      startValue: value, current: value, touch,
      mode: touch ? "pending" : "slider",
      scroller: touch ? findScroller(input) : null, velY: 0, lastT: ev.timeStamp,
    };
    /* Mouse: jump to the clicked point at once, like the native
       control. Touch: wait for horizontal intent (see dragMove) so a
       sheet scroll starting on the track does not change the value. */
    if (!touch && !nearThumb) { dragRef.current.current = valueAtX(input, ev.clientX); onChange(dragRef.current.current); }
  };
  const dragMove = (ev: React.PointerEvent<HTMLInputElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== ev.pointerId) return;
    const dx = ev.clientX - d.startX, dy = ev.clientY - d.startY;
    if (d.mode === "pending") {
      /* Bias toward the slider -- the finger started on it -- but a
         clearly vertical drag is a sheet scroll. */
      if (Math.abs(dy) > 20 && Math.abs(dy) > 2.5 * Math.abs(dx)) {
        d.mode = "scroll";
      } else if (Math.abs(dx) > 5 && Math.abs(dx) > 0.5 * Math.abs(dy)) {
        d.mode = "slider";
        /* Grabbed away from the circle: jump to the finger first. */
        const r = ev.currentTarget.getBoundingClientRect();
        const thumbX = r.left + 8 + ((d.startValue - min) / (max - min)) * (r.width - 16);
        if (Math.abs(d.startX - thumbX) > 26) { d.current = valueAtX(ev.currentTarget, ev.clientX); onChange(d.current); }
        else { /* count the movement that proved intent, too */
          d.current = Math.min(max, Math.max(min,
            d.startValue + dx * (max - min) / Math.max(1, r.width - 16)));
          onChange(clampStep(d.current));
        }
        d.lastX = ev.clientX; d.lastY = ev.clientY;
        return;
      } else return;
    }
    if (d.mode === "scroll") {
      const dt = Math.max(1, ev.timeStamp - d.lastT);
      d.velY = 0.7 * d.velY + 0.3 * ((ev.clientY - d.lastY) / dt);
      if (d.scroller) d.scroller.scrollTop -= ev.clientY - d.lastY;
      d.lastX = ev.clientX; d.lastY = ev.clientY; d.lastT = ev.timeStamp;
      return;
    }
    const r = ev.currentTarget.getBoundingClientRect();
    const perPx = (max - min) / Math.max(1, r.width - 16);
    const fine = ev.shiftKey ? 0.1 : 1;
    /* Keep current unrounded: rounding every move to the step
       would eat several units over one drag (and all of a
       Shift-fine drag, whose moves are fractions of a step). */
    d.current = Math.min(max, Math.max(min,
      d.current + (ev.clientX - d.lastX) * perPx * fine));
    d.lastX = ev.clientX; d.lastY = ev.clientY;
    onChange(clampStep(d.current));
  };
  const dragEnd = (ev: React.PointerEvent<HTMLInputElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d || d.id !== ev.pointerId) return;
    if (d.mode === "scroll" && d.scroller && Math.abs(d.velY) > 0.25) {
      /* Hand the flick back to the sheet with a little momentum. */
      const el = d.scroller;
      let v = -d.velY * 16;
      const glide = () => {
        el.scrollTop += v; v *= 0.94;
        if (Math.abs(v) > 0.5) requestAnimationFrame(glide);
      };
      requestAnimationFrame(glide);
      return;
    }
    /* A plain tap on the track sets the value (native iOS range
       does not); a tap on the circle leaves it where it is. */
    if (d.touch && d.mode === "pending"
      && Math.hypot(ev.clientX - d.startX, ev.clientY - d.startY) < 10) {
      onChange(valueAtX(ev.currentTarget, ev.clientX));
    }
  };
  const sliderId = useId();
  return (
    <div className={`slider-row ${changed ? "changed" : ""}`}>
      <label htmlFor={sliderId} title="Double-click to reset" onDoubleClick={() => onChange(reset)}>
        {changed && <span className="changed-dot" aria-hidden="true" />}{label}
        {changed && <span className="sr-only"> (changed)</span>}</label>
      <input ref={inputRef} id={sliderId} type="range" min={min} max={max} step={step} value={value}
        aria-valuetext={fmt(value)} data-label={label}
        title="Arrow keys nudge · Shift for larger steps · double-click label to reset"
        style={{ ["--fill" as any]: `${((value - min) / (max - min)) * 100}%` }}
        onKeyDown={(ev) => {
          const dir = ev.key === "ArrowRight" || ev.key === "ArrowUp" ? 1
            : ev.key === "ArrowLeft" || ev.key === "ArrowDown" ? -1 : 0;
          if (ev.key === "Home" || ev.key === "End") {
            ev.preventDefault(); ev.stopPropagation();
            onChange(ev.key === "Home" ? min : max); return;
          }
          if (ev.key === "PageUp" || ev.key === "PageDown") {
            ev.preventDefault(); ev.stopPropagation();
            onChange(clampStep(value + (ev.key === "PageUp" ? 1 : -1) * step * 10)); return;
          }
          if (!dir) return;
          ev.preventDefault(); ev.stopPropagation();
          onChange(clampStep(value + dir * step * (ev.shiftKey ? 10 : 1)));
        }}
        onPointerDown={dragStart} onPointerMove={dragMove}
        onPointerUp={dragEnd}
        onPointerCancel={() => { dragRef.current = null; }}
        onChange={(ev) => onChange(Number(ev.target.value))} />
      {editing !== null ? (
        <input className="slider-value-input" autoFocus value={editing} aria-label={`${label} value`}
          inputMode="decimal" onChange={(ev) => setEditing(ev.target.value)}
          onFocus={(ev) => ev.target.select()}
          onBlur={commit}
          onKeyDown={(ev) => {
            if (ev.key === "Enter") commit();
            if (ev.key === "Escape") setEditing(null);
            ev.stopPropagation();
          }} />
      ) : (
        <button type="button" className="scrub-value"
          title="Click to type a value · drag to scrub"
          aria-label={`${label} value ${fmt(value)}. Activate to type a value.`}
          onPointerDown={scrub}
          onClick={() => { if (Date.now() - scrubbedAt.current > 350) openTypeIn(); }}>
          {fmt(value)}</button>
      )}
      <button type="button" className="slider-reset" disabled={!changed}
        aria-label={`Reset ${label}`} title={`Reset ${label}`}
        style={{ visibility: changed ? "visible" : "hidden" }}
        onClick={() => onChange(reset)}>
        <I d={ic.refresh} size={12} /></button>
    </div>
  );
}

/* ---------------- histogram ---------------- */
export function Histogram({ photo }: { photo: Photo }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [clip, setClip] = useState<{ s: number; h: number } | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  useEffect(() => {
    const mo = new MutationObserver(() => setThemeTick((t) => t + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);
  const editsKey = JSON.stringify(photo.edits);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const d = await histogramData(photo);
        if (!alive || !canvasRef.current) return;
        setClip({ s: d.shadowClip, h: d.highlightClip });
        const c = canvasRef.current, x = c.getContext("2d")!;
        const W = c.width, H = c.height;
        x.clearRect(0, 0, W, H);
        x.fillStyle = document.documentElement.dataset.theme === "light" ? "#F3EDE0" : "#1a1a1a"; x.fillRect(0, 0, W, H);
        x.strokeStyle = document.documentElement.dataset.theme === "light" ? "#D8CDB6" : "#333";
        [0.25, 0.5, 0.75].forEach((f) => { x.beginPath(); x.moveTo(W * f, 0); x.lineTo(W * f, H); x.stroke(); });
        const peak = Math.max(1, ...d.lum.slice(3, 253));
        const draw = (arr: number[], fill: string) => {
          x.beginPath(); x.moveTo(0, H);
          for (let i = 0; i < 256; i++) {
            const v = Math.min(1, Math.sqrt(arr[i] / peak));
            x.lineTo((i / 255) * W, H - v * (H - 4));
          }
          x.lineTo(W, H); x.closePath(); x.fillStyle = fill; x.fill();
        };
        draw(d.r, "rgba(200,70,50,.45)");
        draw(d.g, "rgba(70,150,80,.45)");
        draw(d.b, "rgba(60,90,200,.45)");
        x.beginPath();
        for (let i = 0; i < 256; i++) {
          const v = Math.min(1, Math.sqrt(d.lum[i] / peak));
          const px = (i / 255) * W, py = H - v * (H - 4);
          i === 0 ? x.moveTo(px, py) : x.lineTo(px, py);
        }
        x.strokeStyle = document.documentElement.dataset.theme === "light" ? "rgba(43,38,32,.85)" : "rgba(240,240,240,.9)"; x.lineWidth = 1.4; x.stroke();
      } catch { /* histogram is advisory; editing still works */ }
    }, 180);
    return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo.src, editsKey, themeTick]);
  return (
    <div className="histogram">
      <canvas ref={canvasRef} width={512} height={150} role="img"
        aria-label={`Histogram of ${photo.name}${clip
          ? clip.s <= 0.5 && clip.h <= 0.5 ? ". No heavy clipping."
            : `. ${clip.s > 0.5 ? `${clip.s.toFixed(1)} percent crushed shadows. ` : ""}${clip.h > 0.5 ? `${clip.h.toFixed(1)} percent blown highlights.` : ""}`
          : ""}`} />
      <div className="histogram-meta">
        <span aria-hidden="true"><i className="sw r" />Red <i className="sw g" />Green <i className="sw b" />Blue <i className="sw l" />Brightness</span>
        {clip && <span>{clip.s > 0.5 ? `${clip.s.toFixed(1)}% crushed shadows. ` : ""}{clip.h > 0.5 ? `${clip.h.toFixed(1)}% blown highlights.` : ""}{clip.s <= 0.5 && clip.h <= 0.5 ? "No heavy clipping." : ""}</span>}
      </div>
    </div>
  );
}

/* ---------------- color wheel (hue + saturation) ---------------- */
export function ColorWheel({ label, hue, saturation, onChange }: {
  label: string; hue: number; saturation: number;
  onChange: (hue: number, saturation: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pick = (ev: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const dx = (ev.clientX - r.left) / r.width - 0.5, dy = (ev.clientY - r.top) / r.height - 0.5;
    const dist = Math.min(0.5, Math.hypot(dx, dy));
    const angle = ((Math.atan2(-dy, dx) * 180) / Math.PI + 360) % 360;
    onChange(Math.round(angle), Math.round((dist / 0.5) * 100));
  };
  const rad = (hue * Math.PI) / 180, dist = (saturation / 100) * 50;
  return (
    <div className="wheel-wrap">
      <div ref={ref} className="wheel" role="slider" aria-label={`${label} color wheel`}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={saturation}
        aria-valuetext={`hue ${hue} degrees, saturation ${saturation} percent`} tabIndex={0}
        onPointerDown={(ev) => { ev.currentTarget.setPointerCapture(ev.pointerId); pick(ev); }}
        onPointerMove={(ev) => { if (ev.buttons) pick(ev); }}
        onPointerCancel={() => { /* capture release ends the gesture */ }}
        onKeyDown={(ev) => {
          const step = ev.shiftKey ? 15 : 5;
          if (ev.key === "ArrowLeft") onChange((hue - step + 360) % 360, saturation);
          else if (ev.key === "ArrowRight") onChange((hue + step) % 360, saturation);
          else if (ev.key === "ArrowUp") onChange(hue, Math.min(100, saturation + step));
          else if (ev.key === "ArrowDown") onChange(hue, Math.max(0, saturation - step));
          else if (ev.key === "Home") onChange(hue, 0);
          else if (ev.key === "End") onChange(hue, 100);
          else if (ev.key === "Delete" || ev.key === "Backspace") onChange(hue, 0);
          else return;
          ev.preventDefault(); ev.stopPropagation();
        }}>
        <span className="wheel-dot" style={{
          left: `${50 + Math.cos(rad) * dist}%`, top: `${50 - Math.sin(rad) * dist}%`,
        }} />
      </div>
      <div className="wheel-label">{label}<small>{saturation === 0 ? "No tint" : `Hue ${hue} · ${saturation}%`}</small></div>
      {saturation > 0 && <button className="mini-link" aria-label={`Clear ${label} tint`}
        onClick={() => onChange(hue, 0)}>Clear</button>}
    </div>
  );
}

/* ---------------- cover crop controls (shared) ---------------- */
function CoverControls({ photo, crop, onChange }: {
  photo: Photo | null; crop: CoverCrop; onChange: (c: CoverCrop) => void;
}) {
  return (
    <div className="cover-controls">
      <div className="cover-preview">
        {photo
          ? <EditedPreview photo={photo} alt={photo.name} fit="cover" style={{
              width: "100%", height: "100%",
              objectPosition: `${crop.focalX}% ${crop.focalY}%`,
              transform: `scale(${crop.zoom})`, transformOrigin: `${crop.focalX}% ${crop.focalY}%`,
            }} />
          : <span>No cover photo yet</span>}
        <span className="cover-frame-label">Cover frame</span>
      </div>
      <div className="cover-sliders">
        <Range label="Focal across" value={crop.focalX} min={0} max={100} fmt={(v) => v + "%"}
          onChange={(v) => onChange({ ...crop, focalX: v, updatedAt: Date.now() })} />
        <Range label="Focal down" value={crop.focalY} min={0} max={100} fmt={(v) => v + "%"}
          onChange={(v) => onChange({ ...crop, focalY: v, updatedAt: Date.now() })} />
        <Range label="Cover zoom" value={crop.zoom} min={1} max={2.5} step={0.01} fmt={(v) => v.toFixed(2) + "×"}
          onChange={(v) => onChange({ ...crop, zoom: v, updatedAt: Date.now() })} />
      </div>
    </div>
  );
}

export function CollectionCoverPanel({ collection, photos, cover, mode, onSave, onOpenPhoto }: {
  collection: Collection; photos: Photo[]; cover: CoverCrop | null;
  mode: "device" | "cloud"; onSave: (c: CoverCrop) => void; onOpenPhoto: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const photo = photos.find((p) => p.id === cover?.photoId) || photos[0] || null;
  const crop: CoverCrop = cover || {
    targetType: "collection", targetId: collection.id, targetName: collection.name,
    photoId: photo?.id || "", focalX: 50, focalY: 50, zoom: 1, syncState: "local", updatedAt: Date.now(),
  };
  return (
    <section className="panel-box">
      <button className="panel-head" onClick={() => setOpen(!open)} aria-expanded={open}
        aria-controls={bodyId}>
        <I d={ic.cover} /><span className="grow">Collection cover — {collection.name}</span>
        <span className="status-chip local">{cover ? (mode === "cloud" ? "Stored in Darkroom" : "Stored on this device") : "Not set"}</span>
        <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="panel-body" id={bodyId}>

          {photos.length > 0 && (
            <div className="row wrap">
              <div className="select-wrap grow"><select value={photo?.id || ""} aria-label="Cover photo"
                onChange={(e) => onSave({ ...crop, photoId: e.target.value, updatedAt: Date.now() })}>
                {photos.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></div>
              {photo && <button className="btn ghost small" onClick={() => onOpenPhoto(photo.id)}>Open cover photo</button>}
            </div>
          )}
          <CoverControls photo={photo} crop={crop}
            onChange={(c) => onSave({ ...c, photoId: photo?.id || c.photoId, syncState: "local" })} />
        </div>
      )}
    </section>
  );
}

/* ---------------- publish queue ---------------- */
const STATUS_LABEL: Record<QueueItem["status"], string> = {
  queued: "Queued", "waiting-setup": "Waiting for setup", publishing: "Publishing",
  published: "Published", failed: "Needs retry",
};
export function PublishQueuePanel({ candidates, candidateLabel, queue, publishInfo, mode, busy, photos,
  coverFor, onSaveCover, onQueue, onProcess, onSyncCover, onRemove, onClearPublished, say, compact }: {
  candidates: Photo[]; candidateLabel: string; queue: QueueItem[];
  publishInfo: { configured: boolean; sections: Section[]; reason?: string; portfolio?: { total: number; pool: number; hidden: number } } | null;
  mode: "device" | "cloud"; busy: string; photos: Photo[];
  coverFor: (t: "collection" | "section", id: string, name: string) => CoverCrop | null;
  onSaveCover: (c: CoverCrop) => void;
  onQueue: (photos: Photo[], sectionId: string, sectionTitle: string) => void;
  onProcess: () => void; onSyncCover: (c: CoverCrop) => void;
  onRemove: (id: string) => void; onClearPublished: () => void;
  say: (m: string) => void; compact?: boolean;
}) {
  const [open, setOpen] = useState(Boolean(compact));
  const bodyId = useId();
  const [sectionId, setSectionId] = useState("");
  const [sectionName, setSectionName] = useState("");
  const [showCover, setShowCover] = useState(false);
  const sections = publishInfo?.sections || [];
  const configured = Boolean(publishInfo?.configured);
  useEffect(() => { if (!sectionId && sections[0]) setSectionId(sections[0].id); }, [sections, sectionId]);
  const chosen = sectionId === "pool" ? { id: "pool", title: "Pool (private)" } : sections.find((s) => s.id === sectionId) || null;
  const targetTitle = configured ? (chosen?.title || "") : sectionName.trim();
  const waiting = queue.filter((q) => q.status !== "published").length;
  const coverTargetId = configured ? (chosen?.id || "") : "";
  const existingCover = targetTitle ? coverFor("section", coverTargetId, targetTitle) : null;
  const cover: CoverCrop | null = targetTitle ? (existingCover || {
    targetType: "section", targetId: coverTargetId, targetName: targetTitle,
    photoId: candidates[0]?.id || "",
    focalX: chosen?.coverX ?? 50, focalY: chosen?.coverY ?? 50, zoom: chosen?.coverZoom ?? 1,
    syncState: configured ? "local" : "waiting-setup", updatedAt: Date.now(),
  }) : null;
  const coverPhoto = photos.find((p) => p.id === cover?.photoId) || candidates[0] || null;

  /* Hidden entirely until the portfolio connection is configured. */
  if (!configured) return null;

  return (
    <section className="panel-box">
      <button className="panel-head" onClick={() => setOpen(!open)} aria-expanded={open}
        aria-controls={bodyId}>
        <I d={ic.queue} /><span className="grow">Publish queue</span>
        {waiting > 0 && <span className="status-chip queued">{waiting} waiting</span>}
        <span className={`status-chip ${configured ? "published" : "waiting-setup"}`}>
          {publishInfo === null ? "Checking…" : configured ? "Portfolio connected" : "Not connected"}
        </span>
        <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="panel-body" id={bodyId}>
          <p>{publishInfo === null ? "Checking your portfolio…"
            : configured
              ? `Queue ${candidateLabel}, then process the queue to publish.`
              : "Could not reach your portfolio. You can still queue photos here and publish later."}
          </p>
          {publishInfo?.portfolio && <p className="hint-text">Portfolio: {publishInfo.portfolio.total} {publishInfo.portfolio.total === 1 ? "photo" : "photos"} · {publishInfo.portfolio.pool} in pool · {publishInfo.portfolio.hidden} hidden.{" "}
            <a href="https://sabrina-photography.vercel.app/admin" target="_blank" rel="noreferrer">Open portfolio admin</a></p>}
          <div className="row wrap">
            {configured ? (
              <div className="select-wrap grow"><select value={sectionId} onChange={(e) => setSectionId(e.target.value)} aria-label="Portfolio section">
                <option value="pool">Pool (private, unassigned)</option>
                {sections.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
              </select></div>
            ) : (
              <input className="text-input grow" value={sectionName} onChange={(e) => setSectionName(e.target.value)}
                placeholder="Portfolio section name, e.g. Travel" aria-label="Portfolio section name" />
            )}
            <button className="btn small" disabled={!candidates.length || !targetTitle}
              onClick={() => onQueue(candidates, configured ? sectionId : "", targetTitle)}>
              <I d={ic.queue} size={14} /> Queue {candidateLabel}</button>
            <button className="btn ghost small" disabled={Boolean(busy) || !waiting} onClick={onProcess}>
              <I d={ic.send} size={14} /> {busy.startsWith("Publishing") ? "Publishing…" : "Process queue"}</button>
          </div>

          {targetTitle && (
            <div className="cover-block">
              <div className="row wrap">
                <strong className="grow" style={{ fontSize: 13.5 }}>Cover crop for “{targetTitle}”</strong>
                <span className={`status-chip ${existingCover?.syncState === "synced" ? "published" : existingCover ? "local" : "waiting-setup"}`}>
                  {existingCover?.syncState === "synced" ? "Synced to portfolio"
                    : existingCover ? (configured ? "Stored here — syncs on publish" : "Stored here")
                    : "Not set"}
                </span>
                <button className="mini-link" aria-expanded={showCover}
                  onClick={() => setShowCover(!showCover)}>{showCover ? "Hide" : "Set cover crop"}</button>
              </div>
              {showCover && cover && (
                <>
                  <CoverControls photo={coverPhoto} crop={cover} onChange={(c) => onSaveCover({
                    ...c, targetId: coverTargetId, targetName: targetTitle,
                    photoId: coverPhoto?.id || c.photoId,
                    syncState: configured ? "local" : "waiting-setup",
                  })} />
                  <div className="row wrap">
                    <button className="btn ghost small" onClick={() => {
                      const c = { ...cover, targetId: coverTargetId, targetName: targetTitle, photoId: coverPhoto?.id || cover.photoId };
                      onSaveCover(c); onSyncCover(c);
                    }}><I d={ic.refresh} size={14} /> {configured ? "Sync cover crop now" : "Store cover crop"}</button>

                  </div>
                </>
              )}
            </div>
          )}

          {queue.length === 0
            ? <p className="hint-text">The queue is empty.</p>
            : (
              <ul className="queue-list">
                {[...queue].reverse().slice(0, 50).map((q) => {
                  const ph = photos.find((p) => p.id === q.photoId);
                  return (
                    <li key={q.id}>
                      {ph ? <EditedPreview photo={ph} maxDim={240} /> : <span className="queue-thumb-empty" />}
                      <span className="grow">
                        <strong>{q.photoName}</strong>
                        <small>to {q.sectionTitle}{q.message ? ` — ${q.message}` : ""}</small>
                      </span>
                      <span className={`status-chip ${q.status}`}>{STATUS_LABEL[q.status]}</span>
                      {q.status !== "publishing" && (
                        <button className="mini-btn" aria-label={`Remove ${q.photoName} from queue`} onClick={() => onRemove(q.id)}>
                          <I d={ic.x} size={14} /></button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          {queue.length > 50 && <p className="hint-text">
            Showing the latest 50 of {queue.length} queue items.</p>}
          {queue.some((q) => q.status === "published") && (
            <button className="mini-link" onClick={onClearPublished}>Clear published from queue</button>
          )}
        </div>
      )}
    </section>
  );
}
export { uid as panelUid };

/* ---------------- collapsible Edit section ---------------- */
/* Solo mode: opening one section in the group closes the others. */
const SectionCtx = createContext<{
  solo: boolean; openId: string | null; setOpenId: (id: string | null) => void;
} | null>(null);
export function SectionGroup({ solo, initialOpenId, children }: {
  solo: boolean; initialOpenId?: string; children: React.ReactNode;
}) {
  const [openId, setOpenId] = useState<string | null>(initialOpenId ?? null);
  return <SectionCtx.Provider value={{ solo, openId, setOpenId }}>{children}</SectionCtx.Provider>;
}
export function Section({ title, children, onReset, defaultOpen = false, changed, sectionId }: {
  title: string; children: React.ReactNode; onReset?: () => void; defaultOpen?: boolean;
  /* Reset renders only when the section differs from its defaults. */
  changed?: boolean; sectionId?: string;
}) {
  const ctx = useContext(SectionCtx);
  const bodyId = useId();
  const id = sectionId || title;
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const open = ctx?.solo ? ctx.openId === id : localOpen;
  const toggle = () => {
    if (ctx?.solo) ctx.setOpenId(open ? null : id);
    else { setLocalOpen(!localOpen); if (!localOpen) ctx?.setOpenId(id); }
  };
  return (
    <section className="dev-section">
      <div className="dev-section-head">
        <button className="dev-section-toggle" onClick={toggle} aria-expanded={open}
          aria-controls={bodyId}>
          <span aria-hidden="true">{open ? "▾" : "▸"}</span> {title}
          {changed && <span className="changed-dot" aria-hidden="true" />}
          {changed && <span className="sr-only"> (changed)</span>}
        </button>
        {onReset && changed && <button className="mini-link"
          aria-label={`Reset ${title}`} onClick={onReset}>Reset</button>}
      </div>
      <div id={bodyId} role="group" aria-label={title}
        className={`dev-section-collapse ${open ? "open" : ""}`} aria-hidden={!open} inert={!open}>
        <div className="dev-section-inner"><div className="dev-section-body">{children}</div></div>
      </div>
    </section>
  );
}

/* ---------------- tone curve (point curve canvas) ---------------- */
export function ToneCurve({ curves, onChange }: {
  curves: Record<"rgb" | "r" | "g" | "b", { x: number; y: number }[]>;
  onChange: (c: Record<"rgb" | "r" | "g" | "b", { x: number; y: number }[]>) => void;
}) {
  const [channel, setChannel] = useState<"rgb" | "r" | "g" | "b">("rgb");
  const ref = useRef<HTMLDivElement>(null);
  const dragIdx = useRef<number | null>(null);
  const pts = curves[channel];
  const pos = (ev: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return {
      x: Math.round(Math.min(255, Math.max(0, ((ev.clientX - r.left) / r.width) * 255))),
      y: Math.round(Math.min(255, Math.max(0, (1 - (ev.clientY - r.top) / r.height) * 255))),
    };
  };
  const setPts = (next: { x: number; y: number }[]) =>
    onChange({ ...curves, [channel]: [...next].sort((a, b) => a.x - b.x) });
  const path = pts.map((p, i) => `${i === 0 ? "M" : "L"}${(p.x / 255) * 100},${100 - (p.y / 255) * 100}`).join(" ");
  return (
    <div>
      <div className="chip-row" style={{ marginBottom: 10 }}>
        {(["rgb", "r", "g", "b"] as const).map((ch) => (
          <button key={ch} aria-pressed={channel === ch}
            aria-label={`${ch === "rgb" ? "RGB" : ch.toUpperCase()} channel`}
            className={`aspect-btn ${channel === ch ? "on" : ""}`} onClick={() => setChannel(ch)}>
            {ch === "rgb" ? "RGB" : ch.toUpperCase()}</button>
        ))}
        <button className="mini-link" aria-label={`Reset ${channel} curve`}
          onClick={() => setPts([{ x: 0, y: 0 }, { x: 255, y: 255 }])}>Reset curve</button>
        <button className="mini-link" aria-label={`Add point to ${channel} curve`}
          onClick={() => setPts([...pts, { x: 128, y: 128 }])}>Add point</button>
      </div>
      <div ref={ref} className="curve-box" role="group" aria-label={`${channel} tone curve. Click to add a point, drag points, double-click a point to remove it. Points are focusable sliders.`}
        onPointerDown={(ev) => {
          const p = pos(ev);
          const near = pts.findIndex((pt) => Math.hypot(pt.x - p.x, pt.y - p.y) < 18);
          if (near >= 0) { dragIdx.current = near; }
          else { const next = [...pts, p]; setPts(next); dragIdx.current = next.sort((a, b) => a.x - b.x).indexOf(p); }
          ev.currentTarget.setPointerCapture(ev.pointerId);
        }}
        onPointerMove={(ev) => {
          if (dragIdx.current === null || !ev.buttons) return;
          const p = pos(ev), next = pts.map((pt, i) => i === dragIdx.current ? p : pt);
          setPts(next);
          dragIdx.current = [...next].sort((a, b) => a.x - b.x).findIndex((pt) => pt.x === p.x && pt.y === p.y);
        }}
        onPointerUp={() => { dragIdx.current = null; }}
        onPointerCancel={() => { dragIdx.current = null; }}
        onDoubleClick={(ev) => {
          const p = pos(ev);
          const near = pts.findIndex((pt) => Math.hypot(pt.x - p.x, pt.y - p.y) < 18);
          if (near > 0 && near < pts.length - 1) setPts(pts.filter((_, i) => i !== near));
        }}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {[25, 50, 75].map((v) => <line key={"v" + v} x1={v} y1="0" x2={v} y2="100" />)}
          {[25, 50, 75].map((v) => <line key={"h" + v} x1="0" y1={v} x2="100" y2={v} />)}
          <line x1="0" y1="100" x2="100" y2="0" className="curve-diagonal" />
          <path d={path} className={`curve-line ch-${channel}`} />
        </svg>
        {pts.map((p, i) => (
          <span key={i} className="curve-point" role="slider" tabIndex={0}
            aria-label={`${channel} curve point ${i + 1} of ${pts.length}. Arrow keys move it${i > 0 && i < pts.length - 1 ? ", Delete removes it" : ""}.`}
            aria-valuemin={0} aria-valuemax={255} aria-valuenow={p.y}
            aria-valuetext={`input ${p.x}, output ${p.y}`}
            style={{ left: `${(p.x / 255) * 100}%`, top: `${100 - (p.y / 255) * 100}%` }}
            onPointerDown={(ev) => ev.stopPropagation()}
            onKeyDown={(ev) => {
              const step = ev.shiftKey ? 16 : 4;
              const dx = ev.key === "ArrowLeft" ? -step : ev.key === "ArrowRight" ? step : 0;
              const dy = ev.key === "ArrowUp" ? step : ev.key === "ArrowDown" ? -step : 0;
              if ((ev.key === "Delete" || ev.key === "Backspace")
                && i > 0 && i < pts.length - 1) {
                ev.preventDefault(); ev.stopPropagation();
                setPts(pts.filter((_, j) => j !== i)); return;
              }
              if (!dx && !dy) return;
              ev.preventDefault(); ev.stopPropagation();
              setPts(pts.map((pt, j) => j === i ? {
                x: i === 0 || i === pts.length - 1 ? pt.x
                  : Math.min(254, Math.max(1, pt.x + dx)),
                y: Math.min(255, Math.max(0, pt.y + dy)),
              } : pt));
            }} />
        ))}
      </div>
    </div>
  );
}

/* =====================================================================
   Classic module panels. Props are intentionally simple / any-typed so
   page.tsx can wire its own state shapes. Callback conventions:
   - value panels call onChange(key, value) (onAdjust is an alias)
   - list panels call onSelect/onRestore(item), onDelete(item)
   - action panels call their named callback with a plain settings object
   Icons are drawn SVG; approximation limits are labelled in the UI.
   ===================================================================== */
const ic2 = {
  chevron: "M9 5l7 7-7 7",
  tag: "M4 4h7l9 9-7 7-9-9zM8 8h.01",
  info: "M12 11v6M12 7.5h.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  history: "M4 12a8 8 0 1 1 2.3 5.6M4 21v-5h5M12 8v4l3 2",
  snapshot: "M4 8h3l2-3h6l2 3h3v11H4zM12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  sliders: "M5 7h9M18 7h1M5 17h3M12 17h7M16 4v6M10 14v6",
  spark: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z",
  download: "M12 4v11m0 0 4-4m-4 4-4-4M4 20h16",
  share: "M12 15V4m0 0L8 8m4-4 4 4M5 12v8h14v-8",
  plus: "M12 5v14M5 12h14",
  trash: "M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13",
  link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 1 0-6-6l-1.5 1.5M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 1 0 6 6L12.5 17.5",
  wand: "M5 19 16 8M14 4l.7 1.8L16.5 6.5l-1.8.7L14 9l-.7-1.8L11.5 6.5l1.8-.7zM19 11l.5 1.3 1.3.5-1.3.5L19 15l-.5-1.7-1.3-.5 1.3-.5z",
};
const asArray = (v: any): any[] => (Array.isArray(v) ? v : []);
const itemLabel = (it: any, fallback: string) =>
  typeof it === "string" ? it : it?.label || it?.title || it?.name || it?.action || fallback;
const itemDetail = (it: any) => {
  if (!it || typeof it === "string") return "";
  if (it.detail || it.subtitle || it.description) return it.detail || it.subtitle || it.description;
  const t = it.createdAt || it.time || it.at || it.timestamp;
  if (t) {
    const d = new Date(t);
    if (!Number.isNaN(d.getTime()))
      return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return String(t);
  }
  return "";
};

/* ---------------- PanelHead ---------------- */
export function PanelHead(props: any) {
  const { title, subtitle, badge, icon, open, onToggle, action, children } = props || {};
  const titleInner = (
    <>
      {icon ? <span className="panel-head-icon"><I d={icon} size={14} /></span> : null}
      <span className="grow">{title}{subtitle ? <span className="stage-subtitle"> — {subtitle}</span> : null}</span>
      {badge != null && badge !== "" ? <span className="panel-badge">{badge}</span> : null}
      {onToggle ? <span className="panel-chevron" aria-hidden="true"><I d={ic2.chevron} size={13} /></span> : null}
    </>
  );
  /* Action/children may contain buttons: they sit beside the toggle,
     never nested inside it. */
  if (onToggle && (action || children))
    return (
      <div className="panel-head panel-head-split">
        <button type="button" className="panel-head-toggle grow" onClick={onToggle}
          aria-expanded={open == null ? undefined : Boolean(open)}>{titleInner}</button>
        {action || null}
        {children || null}
      </div>
    );
  if (onToggle)
    return (
      <button type="button" className="panel-head" onClick={onToggle}
        aria-expanded={open == null ? undefined : Boolean(open)}>{titleInner}</button>
    );
  return (
    <div className="panel-head">
      {titleInner}
      {action || null}
      {children || null}
    </div>
  );
}

/* ---------------- KeywordEditor ---------------- */
export function KeywordEditor(props: any) {
  const keywords: string[] = asArray(props?.keywords || props?.value).map(String);
  const suggestions: string[] = asArray(props?.suggestions)
    .map(String).filter((s) => !keywords.some((k) => k.toLowerCase() === s.toLowerCase()));
  const [draft, setDraft] = useState("");
  const emit = (next: string[]) => {
    props?.onChange?.(next);
    props?.onKeywordsChange?.(next);
  };
  const add = (raw: string) => {
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    const next = [...keywords];
    for (const p of parts)
      if (!next.some((k) => k.toLowerCase() === p.toLowerCase())) next.push(p);
    emit(next);
    parts.forEach((p) => props?.onAdd?.(p));
    setDraft("");
  };
  const remove = (kw: string) => {
    emit(keywords.filter((k) => k !== kw));
    props?.onRemove?.(kw);
  };
  return (
    <div className="keyword-editor">
      {keywords.length ? (
        <div className="keyword-chips">
          {keywords.map((kw) => (
            <span key={kw} className="keyword-chip"><span>{kw}</span>
              <button type="button" aria-label={`Remove keyword ${kw}`}
                disabled={props?.disabled} onClick={() => remove(kw)}>
                <I d={ic.x} size={11} /></button>
            </span>
          ))}
        </div>
      ) : <p className="keyword-empty">No keywords yet. Add a few so this photo is findable later.</p>}
      <div className="keyword-input-row">
        <input className="compact-input" value={draft} disabled={props?.disabled}
          placeholder={props?.placeholder || "Add keywords, comma separated"}
          aria-label="Add keywords"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(draft); } }} />
        <button type="button" className="compact-btn" disabled={props?.disabled || !draft.trim()}
          onClick={() => add(draft)}><I d={ic2.plus} size={13} /> Add</button>
      </div>
      {suggestions.length > 0 && (
        <div className="keyword-suggestions" aria-label="Suggested keywords">
          {suggestions.slice(0, 12).map((s) => (
            <button key={s} type="button" className="keyword-chip suggestion"
              disabled={props?.disabled} onClick={() => add(s)}>{s}</button>
          ))}
        </div>
      )}
      {props?.note ? <p className="hint-text" style={{ marginTop: 8 }}>{props.note}</p> : null}
    </div>
  );
}

/* ---------------- MetadataPanel ---------------- */
export function MetadataPanel(props: any) {
  const photo = props?.photo || {};
  const meta = props?.metadata || photo.metadata || {};
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = meta?.[k] ?? photo?.[k];
      if (v != null && v !== "") return v;
    }
    return "";
  };
  const gps = pick("gps", "locationGps") ||
    (pick("latitude", "lat") !== "" && pick("longitude", "lng", "lon") !== ""
      ? `${pick("latitude", "lat")}, ${pick("longitude", "lng", "lon")}` : "");
  const defaults = [
    { key: "name", label: "File name", value: pick("name", "fileName", "filename") },
    { key: "title", label: "Title", value: pick("title"), editable: true },
    { key: "caption", label: "Caption", value: pick("caption", "description"), editable: true },
    { key: "creator", label: "Creator", value: pick("creator", "artist", "author"), editable: true },
    { key: "copyright", label: "Copyright", value: pick("copyright"), editable: true },
    { key: "capturedAt", label: "Date captured", value: pick("capturedAt", "dateTaken", "takenAt") },
    { key: "camera", label: "Camera", value: pick("camera", "cameraModel", "model") },
    { key: "lens", label: "Lens", value: pick("lens", "lensModel") },
    { key: "iso", label: "ISO", value: pick("iso") },
    { key: "aperture", label: "Aperture", value: pick("aperture", "fNumber") },
    { key: "shutter", label: "Shutter", value: pick("shutter", "shutterSpeed", "exposureTime") },
    { key: "focalLength", label: "Focal length", value: pick("focalLength") },
    { key: "dimensions", label: "Dimensions", value: pick("dimensions") ||
      (photo.width && photo.height ? `${photo.width} × ${photo.height}` : "") },
    { key: "location", label: "Location", value: pick("location", "place"), editable: true },
    { key: "gps", label: "GPS", value: gps },
  ];
  const fields = asArray(props?.fields).length ? props.fields
    : defaults.filter((f) => f.editable || f.value !== "");
  const change = (key: string, value: string) => {
    props?.onChange?.(key, value);
    props?.onFieldChange?.(key, value);
  };
  if (!fields.length)
    return <p className="list-empty">No metadata recorded for this photo yet.</p>;
  return (
    <div className="metadata-panel">
      <dl className="metadata-grid">
        {fields.map((f: any, i: number) => {
          const key = f.key || f.label || String(i);
          const editable = Boolean(f.editable && (props?.onChange || props?.onFieldChange) && !props?.readOnly);
          return (
            <div key={key} className="metadata-row">
              <dt className="metadata-label">{f.label || key}</dt>
              <dd className="metadata-value">
                {editable ? (
                  f.multiline || key === "caption"
                    ? <textarea rows={2} value={String(f.value ?? "")} aria-label={f.label || key}
                        placeholder={f.placeholder || "—"}
                        onChange={(e) => change(key, e.target.value)} />
                    : <input value={String(f.value ?? "")} aria-label={f.label || key}
                        placeholder={f.placeholder || "—"}
                        onChange={(e) => change(key, e.target.value)} />
                ) : (f.value == null || f.value === "" ? "—" : String(f.value))}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="hint-text" style={{ marginTop: 8 }}>
        {props?.note || "Camera fields come from the file when present; blank fields were not in the upload. Edits here change library metadata, not the original file."}
      </p>
      {props?.onSave ? (
        <button type="button" className="compact-btn" style={{ marginTop: 8 }}
          onClick={() => props.onSave()}><I d={ic.check} size={13} /> Save metadata</button>
      ) : null}
    </div>
  );
}

/* ---------------- HistoryPanel ---------------- */
export function HistoryPanel(props: any) {
  const items = asArray(props?.items || props?.entries || props?.history);
  const activeId = props?.activeId ?? props?.currentId;
  const select = (it: any, i: number) => {
    props?.onSelect?.(it, i);
    props?.onRestore?.(it, i);
  };
  if (!items.length)
    return <p className="list-empty">No history yet. Edits you make in Edit will be listed here, newest last.</p>;
  return (
    <div>
      <ol className="history-list">
        {items.map((it: any, i: number) => {
          const id = typeof it === "string" ? i : it?.id ?? i;
          const active = activeId != null ? String(id) === String(activeId) : Boolean(it?.active || it?.current);
          return (
            <li key={String(id)}>
              <button type="button" className={`history-item ${active ? "active" : ""}`}
                aria-current={active || undefined} onClick={() => select(it, i)}>
                <span className="history-dot" aria-hidden="true" />
                <span className="grow"><strong>{itemLabel(it, `Step ${i + 1}`)}</strong>
                  {itemDetail(it) ? <small>{itemDetail(it)}</small> : null}</span>
                {active ? <span className="panel-badge">Current</span> : null}
              </button>
            </li>
          );
        })}
      </ol>
      <div className="panel-row wrap" style={{ marginTop: 9 }}>
        {props?.onUndo ? <button type="button" className="compact-btn" onClick={() => props.onUndo()}>Undo</button> : null}
        {props?.onRedo ? <button type="button" className="compact-btn" onClick={() => props.onRedo()}>Redo</button> : null}
        {props?.onClear ? <button type="button" className="compact-btn danger" onClick={() => props.onClear()}>Clear history</button> : null}
      </div>
      {props?.note ? <p className="hint-text">{props.note}</p> : null}
    </div>
  );
}

/* ---------------- SnapshotPanel ---------------- */
export function SnapshotPanel(props: any) {
  const items = asArray(props?.snapshots || props?.items);
  const [name, setName] = useState("");
  const create = () => {
    props?.onCreate?.(name.trim() || undefined);
    props?.onAdd?.(name.trim() || undefined);
    setName("");
  };
  return (
    <div>
      {items.length ? (
        <ul className="snapshot-list">
          {items.map((it: any, i: number) => {
            const id = typeof it === "string" ? i : it?.id ?? i;
            const active = props?.activeId != null
              ? String(id) === String(props.activeId) : Boolean(it?.active);
            return (
              <li key={String(id)} className={`snapshot-item ${active ? "active" : ""}`}>
                <span className="panel-head-icon"><I d={ic2.snapshot} size={14} /></span>
                <span className="grow"><strong>{itemLabel(it, `Snapshot ${i + 1}`)}</strong>
                  {itemDetail(it) ? <small>{itemDetail(it)}</small> : null}</span>
                <span className="snapshot-actions">
                  <button type="button" className="compact-btn"
                    aria-label={`Restore ${itemLabel(it, `snapshot ${i + 1}`)}`}
                    onClick={() => { props?.onRestore?.(it, i); props?.onSelect?.(it, i); }}>Restore</button>
                  {props?.onDelete ? (
                    <button type="button" className="mini-btn" aria-label={`Delete ${itemLabel(it, "snapshot")}`}
                      onClick={() => props.onDelete(it, i)}><I d={ic2.trash} size={14} /></button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : <p className="list-empty">No snapshots yet. Save the current Edit settings as a named snapshot to return to them later.</p>}
      {(props?.onCreate || props?.onAdd) && (
        <div className="keyword-input-row" style={{ marginTop: 9 }}>
          <input className="compact-input" value={name} placeholder="Snapshot name (optional)"
            aria-label="Snapshot name" onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); create(); } }} />
          <button type="button" className="compact-btn" onClick={create}>
            <I d={ic2.plus} size={13} /> Snapshot</button>
        </div>
      )}
    </div>
  );
}

/* ---------------- Quick Edit panel ---------------- */
const QD_SLIDERS: [string, string, number, number][] = [
  ["temp", "Temp", -100, 100], ["tint", "Tint", -100, 100],
  ["exposure", "Exposure", -100, 100], ["contrast", "Contrast", -100, 100],
  ["highlights", "Highlights", -100, 100], ["shadows", "Shadows", -100, 100],
  ["clarity", "Clarity", -100, 100], ["vibrance", "Vibrance", -100, 100],
  ["saturation", "Saturation", -100, 100],
];
export function QuickDevelopPanel(props: any) {
  const values = props?.values || props?.edits || props?.settings || {};
  const get = (k: string) => {
    const v = values?.[k] ?? values?.basic?.[k];
    return typeof v === "number" ? v : 0;
  };
  const change = (k: string, v: number) => {
    props?.onChange?.(k, v);
    props?.onAdjust?.(k, v);
  };
  const presets = asArray(props?.presets);
  const presetId = useId();
  return (
    <div className="quick-develop">
      {props?.count != null ? (
        <p className="hint-text" style={{ marginBottom: 9 }}>
          Applies to {props.count} selected photo{props.count === 1 ? "" : "s"} without opening Edit.</p>
      ) : null}
      {presets.length > 0 && (
        <>
          <label className="compact-label" htmlFor={presetId}>Preset</label>
          <select id={presetId} className="compact-select" defaultValue=""
            onChange={(e) => {
              const p = presets.find((x: any) => String(x?.id ?? x?.name ?? x) === e.target.value);
              if (p) { props?.onApplyPreset?.(p); props?.onPreset?.(p); }
              e.target.value = "";
            }}>
            <option value="">Apply a preset…</option>
            {presets.map((p: any, i: number) => (
              <option key={String(p?.id ?? i)} value={String(p?.id ?? p?.name ?? p)}>
                {itemLabel(p, `Preset ${i + 1}`)}</option>
            ))}
          </select>
        </>
      )}
      <div style={{ marginTop: presets.length ? 10 : 0 }}>
        {(props?.sliders ? asArray(props.sliders) : QD_SLIDERS).map((s: any) => {
          const [key, label, min, max] = Array.isArray(s) ? s : [s.key, s.label || s.key, s.min ?? -100, s.max ?? 100];
          return (
            <Range key={key} label={label} value={get(key)} min={min} max={max}
              fmt={(v) => (v > 0 ? `+${v}` : String(v))}
              onChange={(v) => change(key, v)} />
          );
        })}
      </div>
      <div className="panel-row wrap" style={{ marginTop: 9 }}>
        {props?.onAuto ? (
          <button type="button" className="compact-btn" onClick={() => props.onAuto()}>
            <I d={ic2.wand} size={13} /> Auto tone</button>
        ) : null}
        {props?.onReset && props?.changed ? (
          <button type="button" className="compact-btn" onClick={() => props.onReset()}>Reset</button>
        ) : null}
        {props?.onSync ? (
          <button type="button" className="compact-btn" onClick={() => props.onSync()}>Sync settings</button>
        ) : null}
        {props?.onOpenDevelop ? (
          <button type="button" className="compact-btn primary" onClick={() => props.onOpenDevelop()}>
            <I d={ic2.sliders} size={13} /> Open in Edit</button>
        ) : null}
      </div>
    </div>
  );
}

/* ---------------- EnhancePanel ---------------- */
export function EnhancePanel(props: any) {
  const values = props?.values || props?.settings || {};
  const [denoise, setDenoise] = useState<number>(values.denoise ?? props?.denoise ?? 40);
  const [upscale, setUpscale] = useState<number>(values.upscale ?? props?.upscale ?? 2);
  const [sharpen, setSharpen] = useState<number>(values.sharpen ?? props?.sharpen ?? 25);
  const busy = Boolean(props?.busy);
  const upscaleId = useId();
  const run = (action: string) => {
    const settings = { denoise, upscale, sharpen };
    props?.onEnhance?.(action, settings);
    if (action === "denoise") props?.onDenoise?.(settings);
    if (action === "upscale") props?.onUpscale?.(settings);
    if (action === "content-aware") props?.onContentAware?.(settings);
    if (action === "mask-subject") props?.onMask?.("subject", settings);
    if (action === "mask-sky") props?.onMask?.("sky", settings);
  };
  return (
    <div className="enhance-panel">
      <Range label="Denoise" value={denoise} min={0} max={100} fmt={(v) => `${v}%`}
        onChange={(v) => { setDenoise(v); props?.onChange?.("denoise", v); }} />
      <Range label="Sharpen" value={sharpen} min={0} max={100} fmt={(v) => `${v}%`}
        onChange={(v) => { setSharpen(v); props?.onChange?.("sharpen", v); }} />
      <label className="compact-label" htmlFor={upscaleId}>Upscale</label>
      <select id={upscaleId} className="compact-select" value={upscale}
        onChange={(e) => { const v = Number(e.target.value); setUpscale(v); props?.onChange?.("upscale", v); }}>
        <option value={1}>No upscale (1×)</option>
        <option value={2}>2× canvas upscale</option>
        <option value={4}>4× canvas upscale</option>
      </select>
      <div className="enhance-row" style={{ marginTop: 10 }}>
        <span className="grow"><strong>Denoise + upscale</strong>
</span>
        <button type="button" className="compact-btn primary" disabled={busy}
          onClick={() => run("enhance")}>
          <I d={ic2.spark} size={13} /> {busy ? "Working…" : "Enhance"}</button>
      </div>
      <div className="enhance-row">
        <span className="grow"><strong>Subject / sky mask</strong>
</span>
        <button type="button" className="compact-btn" disabled={busy}
          onClick={() => run("mask-subject")}>Subject</button>
        <button type="button" className="compact-btn" disabled={busy}
          onClick={() => run("mask-sky")}>Sky</button>
      </div>
      <div className="enhance-row">
        <span className="grow"><strong>Content-aware fill</strong>
</span>
        <button type="button" className="compact-btn" disabled={busy}
          onClick={() => run("content-aware")}>Fill</button>
      </div>
      {props?.status ? <p className="status-line ok"><span className="dot" />{props.status}</p> : null}
    </div>
  );
}

/* ---------------- BatchExportPanel ---------------- */
export function BatchExportPanel(props: any) {
  const count = props?.count ?? asArray(props?.photos).length ?? 0;
  const [format, setFormat] = useState<string>(props?.format || "jpeg");
  const [quality, setQuality] = useState<number>(props?.quality ?? 88);
  const [longEdge, setLongEdge] = useState<number>(props?.longEdge ?? 3000);
  const [colorSpace, setColorSpace] = useState<string>(props?.colorSpace || "srgb");
  const [watermark, setWatermark] = useState<boolean>(Boolean(props?.watermark));
  const [watermarkText, setWatermarkText] = useState<string>(props?.watermarkText || "");
  const busy = Boolean(props?.busy);
  const progress = typeof props?.progress === "number"
    ? Math.max(0, Math.min(100, props.progress)) : null;
  const formatId = useId(), sizeId = useId(), spaceId = useId();
  const settings = () => ({ format, quality, longEdge, colorSpace, watermark, watermarkText });
  const change = (k: string, v: any) => props?.onChange?.(k, v, { ...settings(), [k]: v });
  return (
    <div className="batch-export">
      <p className="hint-text" style={{ marginBottom: 9 }}>
        Export {count} photo{count === 1 ? "" : "s"} with the full edit stack baked in.
        Originals are never modified.</p>
      <label className="compact-label" htmlFor={formatId}>Format</label>
      <select id={formatId} className="compact-select" value={format}
        onChange={(e) => { setFormat(e.target.value); change("format", e.target.value); }}>
        <option value="jpeg">JPEG</option>
        <option value="png">PNG</option>
        <option value="webp">WebP</option>
      </select>
      <label className="compact-label" htmlFor={sizeId}>Long edge</label>
      <select id={sizeId} className="compact-select" value={longEdge}
        onChange={(e) => { const v = Number(e.target.value); setLongEdge(v); change("longEdge", v); }}>
        <option value={1200}>1200 px — web</option>
        <option value={2048}>2048 px — sharing</option>
        <option value={3000}>3000 px — large</option>
        <option value={4000}>4000 px — maximum</option>
        <option value={0}>Original size (canvas permitting)</option>
      </select>
      <label className="compact-label" htmlFor={spaceId}>Color space</label>
      <select id={spaceId} className="compact-select" value={colorSpace}
        onChange={(e) => { setColorSpace(e.target.value); change("colorSpace", e.target.value); }}>
        <option value="srgb">sRGB</option>
        <option value="p3">Display P3</option>
      </select>
      {format !== "png" && (
        <Range label="Quality" value={quality} min={40} max={100} fmt={(v) => `${v}%`}
          onChange={(v) => { setQuality(v); change("quality", v); }} />
      )}
      <button type="button" className={`toggle-row ${watermark ? "on" : ""}`}
        aria-pressed={watermark}
        onClick={() => { const v = !watermark; setWatermark(v); change("watermark", v); }}>
        <span className="box">{watermark ? <I d={ic.check} size={12} /> : null}</span>
        Watermark
      </button>
      {watermark && (
        <input className="compact-input" value={watermarkText} placeholder="Watermark text"
          aria-label="Watermark text"
          onChange={(e) => { setWatermarkText(e.target.value); change("watermarkText", e.target.value); }} />
      )}
      {progress != null && (
        <div className="export-progress" role="progressbar" aria-valuenow={Math.round(progress)}
          aria-valuemin={0} aria-valuemax={100} aria-label="Export progress">
          <i style={{ width: `${progress}%` }} /></div>
      )}
      {props?.status ? <p className="status-line"><span className="dot" />{props.status}</p> : null}
      <button type="button" className="compact-btn primary block" style={{ marginTop: 9 }}
        disabled={busy || !count}
        onClick={() => { props?.onExport?.(settings()); props?.onBatchExport?.(settings()); }}>
        <I d={ic2.download} size={14} /> {busy ? "Exporting…" : `Export ${count} photo${count === 1 ? "" : "s"}`}
      </button>
    </div>
  );
}

/* ---------------- SharedAlbumPanel ---------------- */
export function SharedAlbumPanel(props: any) {
  const album = props?.album || {};
  const link = props?.link || props?.url || album.link || album.url || "";
  const shared = Boolean(props?.shared ?? props?.enabled ?? album.shared ?? link);
  const configured = props?.configured ?? props?.mode === "cloud";
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (props?.onCopy) { props.onCopy(link); }
    else if (link && navigator?.clipboard) {
      try { await navigator.clipboard.writeText(link); } catch { /* link stays visible to copy by hand */ }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };
  return (
    <div className="shared-album">
      <p className={`status-line ${configured ? "ok" : "off"}`} style={{ marginTop: 0 }}>
        <span className="dot" />
        {configured
          ? (shared ? "Shared album is live. Anyone with the link can view it."
                    : "Cloud storage is connected, so a shared album link can be created.")
          : "Sync is off: sharing needs the storage env vars connected first. Nothing is public."}
      </p>
      {props?.title || album.title || album.name ? (
        <p className="hint-text">{props?.title || album.title || album.name}
          {props?.count != null ? ` · ${props.count} ${props.count === 1 ? "photo" : "photos"}` : ""}</p>
      ) : null}
      {shared && link ? (
        <div className="shared-link-row">
          <input className="compact-input" value={link} readOnly aria-label="Shared album link"
            onFocus={(e) => e.target.select()} />
          <button type="button" className="compact-btn" onClick={copy}>
            <I d={ic2.link} size={13} /> {copied ? "Copied" : "Copy"}</button>
        </div>
      ) : null}
      <div className="panel-row wrap">
        {!shared && (props?.onCreate || props?.onShare || props?.onToggle) ? (
          <button type="button" className="compact-btn primary" disabled={!configured && !props?.allowLocal}
            onClick={() => { props?.onCreate?.(); props?.onShare?.(); props?.onToggle?.(true); }}>
            <I d={ic2.share} size={13} /> Create shared album</button>
        ) : null}
        {shared && (props?.onRevoke || props?.onToggle) ? (
          <button type="button" className="compact-btn danger"
            onClick={() => { props?.onRevoke?.(); props?.onToggle?.(false); }}>
            Stop sharing</button>
        ) : null}
        {props?.onOpen && link ? (
          <button type="button" className="compact-btn" onClick={() => props.onOpen(link)}>Open album</button>
        ) : null}
      </div>
    </div>
  );
}
