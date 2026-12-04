import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "FORTIS 2026 - The Grand Freshers", template: "%s | FORTIS 2026" },
  description: "FORTIS 2026 - The Grand Freshers voting - CSE (IoT & Cybersecurity including Blockchain Technology), GNDEC Bidar.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#FFFFFF",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
