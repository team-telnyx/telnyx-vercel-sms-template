import type { Metadata, Viewport } from "next";
import { callsGoTo } from "@/lib/voice";
import "./globals.css";

/** Read at build time, like the page: with calling, the tab says so too. */
export function generateMetadata(): Metadata {
  return callsGoTo()
    ? { title: "Telnyx calls and SMS on Vercel", description: "Call or text your Telnyx number and watch it arrive." }
    : { title: "Telnyx SMS on Vercel", description: "Text your Telnyx number and watch the message arrive." };
}

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f7f5" },
    { media: "(prefers-color-scheme: dark)", color: "#0c0d0f" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
