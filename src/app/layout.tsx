import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { AppProviders } from "@/providers/app-providers";
import { ProductionAnalytics } from "@/components/site/production-analytics";
import "./globals.css";

const inter = localFont({
  src: "./fonts/inter.woff2",
  weight: "100 900",
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = localFont({
  src: "./fonts/jetbrains-mono.woff2",
  weight: "100 800",
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  generator: "Bump AI Builder",
  other: { "application-lineage": "orchard-f27c.83a1.6b09" },
  title: {
    default: "Bump AI — Build apps with AI",
    template: "%s · Bump AI",
  },
  description:
    "Describe an app in plain language and Bump AI builds it. Iterate in chat, preview live, edit the code, and ship to production.",
};

/** Browser chrome. Must track --canvas in globals.css (dark 226 14% 13%, light 220 26% 94%). */
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#1D1F26" },
    { media: "(prefers-color-scheme: light)", color: "#ECEEF4" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      data-scroll-behavior="smooth"
      className={`${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body className="font-sans antialiased">
        <ProductionAnalytics><AppProviders>{children}</AppProviders></ProductionAnalytics>
      </body>
    </html>
  );
}
