import type { Metadata } from "next";
import MelbourneAnalyticsMap from "@/components/MelbourneAnalyticsMap";

export const metadata: Metadata = {
  title: "Melbourne — Carte Analytique (2009–2026)",
  description:
    "Exploration analytique du réseau piéton de Melbourne : rebond post-COVID, profils semaine/week-end, flux directionnels et évolution 2009–2026.",
};

export default function AnalyticsPage() {
  return <MelbourneAnalyticsMap />;
}
