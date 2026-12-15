import { Suspense } from "react";
import type { Metadata } from "next";
import MelbourneAnalyticsMap from "@/components/MelbourneAnalyticsMap";

export const metadata: Metadata = {
  title: "Fréquentation Piétonne — Carte Analytique",
  description:
    "Exploration analytique des réseaux piétons (Melbourne, Lyon, Toulouse) : évolution historique, profils semaine/week-end, flux directionnels et vie nocturne.",
};

export default function AnalyticsPage() {
  return (
    <Suspense fallback={null}>
      <MelbourneAnalyticsMap />
    </Suspense>
  );
}
