import { ImageResponse } from "next/og";
export const size = { width: 180, height: 180 };
export const contentType = "image/png";
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#181818", borderRadius: 40, alignItems: "center", justifyContent: "center" }}>
        <svg width="150" height="150" viewBox="0 0 64 64">
          <path d="M32 32 27.09 23.5h9.82z" fill="#D9A05B" />
          <g fill="none" stroke="#F1E8D8" strokeWidth="3.8" strokeLinecap="round">
            <circle cx="32" cy="32" r="19" />
            <path d="M36.91 40.5 30.86 50.97M27.09 40.5H15.01M22.19 32l-6.05-10.47M27.09 23.5l6.05-10.47M36.91 23.5h12.08M41.81 32l6.05 10.47" />
          </g>
        </svg>
      </div>
    ),
    { ...size },
  );
}
