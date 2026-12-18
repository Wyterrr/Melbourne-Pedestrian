import { Suspense } from "react";
import type { Metadata } from "next";
import CityAnalystReport from "@/components/CityAnalystReport";

export const metadata: Metadata = {
  title: "Fréquentation Piétonne — Rapport Data Analyste",
  description:
    "Rapport complet de Data Analyste sur la fréquentation piétonne (Melbourne, Lyon, Toulouse) : carte 2D, concentration Pareto/Gini, profils temporels, benchmark et audit qualité.",
};

export default function ReportPage() {
  return (
    <Suspense fallback={null}>
      <CityAnalystReport />
    </Suspense>
  );
}
