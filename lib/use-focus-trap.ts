import { useEffect } from "react";

/* Dialog focus trap + restore, extracted from page.tsx. */
export const modalOpen = (): boolean =>
  typeof document !== "undefined"
  && Boolean(document.querySelector("[aria-modal='true']"));
const FOCUSABLE = "a[href],button:not([disabled]),input:not([disabled]):not([type='hidden']),"
  + "select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])";
/* Focus trap + restore for dialogs and overlay sheets. On open, focus
   moves to the first control (or the container); Tab/Shift+Tab cycle
   inside; on close, focus returns to whatever opened it. */
export function useFocusTrap(ref: React.RefObject<HTMLElement | null>, active: boolean) {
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
