import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TSRFarm — Smart Tani AI",
  description: "Platform pengelolaan dan monitoring pertanian."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="id"><body>{children}</body></html>;
}