// Some browsers and link previews request /favicon.ico directly even when
// an SVG icon is declared. Serve the same Darkroom mark instead of a 404.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#1B1B1B"/><path d="M32 30 20 50h24z" fill="#D08B5B"/><g fill="none" stroke="#F1E8D8" stroke-width="3.6" stroke-linecap="square"><path d="M14 12h36M20 12l4 10h16l4-10M32 22v4"/><path d="M10 50h44M14 57h36"/></g></svg>`;

export function GET() {
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
