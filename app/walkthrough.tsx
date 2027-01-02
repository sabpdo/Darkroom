"use client";
import { useEffect, useRef, useState } from "react";
import { useFocusTrap } from "@/lib/use-focus-trap";

/* Click-through intro tour, extracted from page.tsx (monolith split).
 * Self-contained: own icon paths, focus handling via the dialog
 * semantics below; page.tsx owns when it opens. */
const I = ({ d, size = 17 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
const icon = {

};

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
export function Walkthrough({ onClose, onTrySample }: { onClose: () => void; onTrySample?: () => void }) {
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
