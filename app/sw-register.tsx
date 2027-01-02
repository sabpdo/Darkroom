"use client";
import { useEffect } from "react";

/* Register the offline-shell service worker (production only, so local
 * development never serves a stale shell). Registration failure is
 * non-fatal: Darkroom works without it, just not installable/offline. */
export default function SwRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  }, []);
  return null;
}
