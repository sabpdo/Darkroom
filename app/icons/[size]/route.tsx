import { ICON_192_PNG_BASE64, ICON_512_PNG_BASE64, ICON_MASKABLE_512_PNG_BASE64 } from "@/lib/brand-assets";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ size: string }> },
) {
  const { size } = await params;
  const data = size === "maskable-512" ? ICON_MASKABLE_512_PNG_BASE64
    : size === "512" ? ICON_512_PNG_BASE64 : ICON_192_PNG_BASE64;
  return new Response(Buffer.from(data, "base64"), {
    headers: {
      "content-type": "image/png",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}
