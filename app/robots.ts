import type { MetadataRoute } from "next";

// Private library: keep crawlers out entirely (pages also send noindex).
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: "/" } };
}
