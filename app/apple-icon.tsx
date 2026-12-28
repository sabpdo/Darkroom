import { ImageResponse } from "next/og";
export const size = { width: 180, height: 180 };
export const contentType = "image/png";
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#181818", alignItems: "center", justifyContent: "center" }}>
        <svg width="150" height="150" viewBox="0 0 64 64">
          <path d="M32 30 20 50h24z" fill="#D08B5B" />
          <g fill="none" stroke="#F1E8D8" strokeWidth="3.8" strokeLinecap="square">
            <path d="M14 12h36M20 12l4 10h16l4-10M32 22v4" /><path d="M10 50h44M14 57h36" />
          </g>
        </svg>
      </div>
    ),
    { ...size },
  );
}
