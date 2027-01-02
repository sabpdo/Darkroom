import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Darkroom",
    short_name: "Darkroom",
    description: "Your private darkroom: cull, edit and deliver photos.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    categories: ["photo", "productivity"],
    background_color: "#181818",
    theme_color: "#181818",
    icons: [
      { src: "/icons/192", sizes: "192x192", type: "image/png" },
      { src: "/icons/512", sizes: "512x512", type: "image/png" },
      { src: "/icons/512", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
