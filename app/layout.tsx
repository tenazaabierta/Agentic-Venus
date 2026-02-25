import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";
import { VersionBadge } from "./components/VersionBadge";
import { WebVitalsReporter } from "./components/WebVitalsReporter";

export const metadata: Metadata = {
  title: "Cashbridge",
  description: "Cash-to-crypto bridge for LYBI fund participation.",
};

export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  headers();

  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <WebVitalsReporter />
        {children}
        <VersionBadge />
      </body>
    </html>
  );
}
