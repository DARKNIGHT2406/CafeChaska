import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

function resolveMetadataBase() {
  const raw = process.env.NEXT_PUBLIC_SITE_URL || process.env.FRONTEND_URL || "https://cafechaska.vercel.app";
  try {
    return new URL(raw);
  } catch {
    return new URL("https://cafechaska.vercel.app");
  }
}

export const metadata = {
  metadataBase: resolveMetadataBase(),
  title: {
    default: "Cafe Chaska",
    template: "%s | Cafe Chaska",
  },
  description: "QR Table Ordering, UPI Verification, and Multi-Cafe Operations Platform",
  openGraph: {
    title: "Cafe Chaska",
    description: "QR Table Ordering, UPI Verification, and Multi-Cafe Operations Platform",
    type: "website",
    siteName: "Cafe Chaska",
  },
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
