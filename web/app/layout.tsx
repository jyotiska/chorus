import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { HarnessSelectProvider } from "@/components/harness/select";
import "@xterm/xterm/css/xterm.css";
import "./globals.css";
import "./harness.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  fallback: ["monospace"],
  adjustFontFallback: false,
});

export const metadata: Metadata = {
  title: "Chorus",
  description:
    "A shared workspace for multi-agent discussions and canvas deliverables.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`dark ${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <HarnessSelectProvider>{children}</HarnessSelectProvider>
      </body>
    </html>
  );
}
