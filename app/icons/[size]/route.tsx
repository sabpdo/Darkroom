import { ImageResponse } from "next/og";
export async function GET(_req: Request, { params }: { params: Promise<{ size: string }> }) {
  const { size: raw } = await params;
  const size = raw === "512" ? 512 : 192;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#181818", borderRadius: size * 0.22, alignItems: "center", justifyContent: "center" }}>
        <svg width={size * 0.84} height={size * 0.84} viewBox="0 0 64 64">
          <path d="M32 32 27.09 23.5h9.82z" fill="#D9A05B" />
          <g fill="none" stroke="#F1E8D8" strokeWidth="3.8" strokeLinecap="round">
            <circle cx="32" cy="32" r="19" />
            <path d="M36.91 40.5 30.86 50.97M27.09 40.5H15.01M22.19 32l-6.05-10.47M27.09 23.5l6.05-10.47M36.91 23.5h12.08M41.81 32l6.05 10.47" />
          </g>
        </svg>
      </div>
    ),
    { width: size, height: size },
  );
}
