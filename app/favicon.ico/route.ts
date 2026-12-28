// Some browsers and link previews request /favicon.ico directly even when
// an SVG icon is declared. Serve the same aperture mark instead of a 404.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#181818"/><path d="M32 32 27.09 23.5h9.82z" fill="#D9A05B"/><g fill="none" stroke="#F1E8D8" stroke-width="3.8" stroke-linecap="round"><circle cx="32" cy="32" r="19"/><path d="M36.91 40.5 30.86 50.97M27.09 40.5H15.01M22.19 32l-6.05-10.47M27.09 23.5l6.05-10.47M36.91 23.5h12.08M41.81 32l6.05 10.47"/></g></svg>`;

export function GET() {
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
