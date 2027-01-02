import type { NextConfig } from "next";

/* Security headers + a locked-down image optimizer.
 * - CSP allows only this origin, the segmentation model CDN
 *   (cdn.jsdelivr.net) and its model host (huggingface), blob/data
 *   images for the editor, and public Vercel Blob hosts for published
 *   photos. Inline script/style stay allowed because Next.js and the
 *   theme bootstrap need them; wasm-unsafe-eval covers LibRaw/ONNX.
 * - The image optimizer only proxies known Blob/portfolio hosts, never
 *   arbitrary URLs, and never SVG. */
const isProduction = process.env.NODE_ENV === "production";
const csp = [
  "default-src 'self'",
  // blob: lets the SRI-verified segmentation bundle execute from the
  // exact bytes that were hashed (lib/segment.ts); nothing else loads
  // blob scripts.
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https://cdn.jsdelivr.net${isProduction ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.public.blob.vercel-storage.com https://*.blob.vercel-storage.com",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data: https://cdn.jsdelivr.net https://huggingface.co https://*.huggingface.co https://*.hf.co https://blob.vercel-storage.com https://*.blob.vercel-storage.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "manifest-src 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ...(isProduction
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
    : []),
];

const c: NextConfig = {
  poweredByHeader: false,
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "*.public.blob.vercel-storage.com" },
      { protocol: "https", hostname: "*.blob.vercel-storage.com" },
      { protocol: "https", hostname: "sabrina-photography.vercel.app" },
      { protocol: "https", hostname: "photo-darkroom.vercel.app" },
    ],
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 86400,
    dangerouslyAllowSVG: false,
    contentDispositionType: "attachment",
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox",
    deviceSizes: [320, 640, 828, 1080, 1200, 1920, 2400],
    imageSizes: [64, 128, 256, 384],
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        source: "/api/:path*",
        // No Cache-Control here: /api/photo sets its own private
        // immutable caching; JSON routes are dynamic/no-store.
        headers: [{ key: "Cross-Origin-Resource-Policy", value: "same-origin" }],
      },
      { source: "/icon.svg", headers: [{ key: "Cache-Control", value: "public, max-age=86400" }] },
      { source: "/manifest.webmanifest", headers: [{ key: "Cache-Control", value: "public, max-age=3600" }] },
      // Service worker must never be cached stale; it versions its own caches.
      { source: "/sw.js", headers: [
        { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        { key: "Service-Worker-Allowed", value: "/" },
      ] },
    ];
  },
};
export default c;
