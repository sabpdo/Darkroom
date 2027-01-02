/* Darkroom service worker: installable + offline shell.
 *
 * Cache discipline (private photo app):
 * - Only the app shell and static assets are cached: navigations
 *   (network-first, cached shell as offline fallback), /_next/static,
 *   icons, manifest.
 * - /api/* is NEVER cached or intercepted: catalog, photos, sessions
 *   and uploads always go to the network, so signing out or switching
 *   accounts can never leak another account's data from cache.
 * - Cross-origin requests (segmentation CDN, blob hosts) pass through.
 * Bump CACHE_VERSION whenever the shell strategy changes; old caches
 * are deleted on activate. */
const CACHE_VERSION = "darkroom-shell-v2";
const SHELL = ["/", "/manifest.webmanifest", "/icon.svg?v=2", "/icons/192?v=2", "/icons/512?v=2", "/icons/maskable-512?v=2"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(SHELL).catch(() => undefined))
      .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return; // private data: network only

  if (req.mode === "navigate") {
    // Network-first so deploys land immediately; cached shell offline.
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((c) => c.put("/", copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match("/").then((hit) => hit || Response.error())));
    return;
  }

  const cacheable = url.pathname.startsWith("/_next/static/")
    || url.pathname.startsWith("/icons/")
    || url.pathname === "/icon.svg"
    || url.pathname === "/manifest.webmanifest"
    || url.pathname === "/favicon-32.png"
    || url.pathname === "/apple-touch-icon.png";
  if (!cacheable) return;
  event.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE_VERSION).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    })));
});
