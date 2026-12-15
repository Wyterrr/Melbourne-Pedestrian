import type { Metadata } from "next";
import { Suspense } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import "maplibre-gl/dist/maplibre-gl.css";
import AppTabNav from "@/components/AppTabNav";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Fréquentation Piétonne 3D — Melbourne, Lyon & Toulouse",
  description:
    "Carte interactive 3D monochrome des flux piétons (Melbourne, Lyon, Toulouse) à partir des données ouvertes et du Schéma national des mobilités.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="fr"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="h-full w-full overflow-hidden bg-[#f4f5f6] text-zinc-900 font-sans">
        <Suspense fallback={null}>
          <AppTabNav />
        </Suspense>
        {children}
      </body>
    </html>
  );
}
