import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Inter } from "next/font/google";
import SwRegister from "./sw-register";
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
export const metadata: Metadata = {
  metadataBase: new URL("https://photo-darkroom.vercel.app"),
  title: "Darkroom",
  description: "Sort, edit and publish photos from your browser.",
  icons: {
    icon: [
      { url: "/icon.svg?v=2", type: "image/svg+xml" },
      { url: "/favicon-32.png?v=2", sizes: "32x32", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png?v=2", sizes: "180x180", type: "image/png" }],
  },
  openGraph: {
    title: "Darkroom",
    description: "Sort, edit and publish photos from your browser.",
    url: "https://photo-darkroom.vercel.app",
    siteName: "Darkroom",
    type: "website",
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: "Darkroom" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Darkroom",
    description: "Sort, edit and publish photos from your browser.",
    images: ["/opengraph-image"],
  },
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "Darkroom", statusBarStyle: "black-translucent" },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FAF6EF" },
    { media: "(prefers-color-scheme: dark)", color: "#181818" },
  ],
};
/* Runs before first paint: saved theme choice wins, otherwise Dark
   (photo editing default). "system" follows the OS setting. */
const themeInit = `(function(){try{var p=localStorage.getItem("lr-theme")||"dark";var dark=p==="dark"||(p==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=dark?"dark":"light";document.documentElement.style.colorScheme=dark?"dark":"light";}catch(e){document.documentElement.dataset.theme="dark";}})();`;
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable} data-theme="dark" suppressHydrationWarning>
      <body>
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
        {children}
        <SwRegister />
      </body>
    </html>
  );
}
