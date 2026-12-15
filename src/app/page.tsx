import { Suspense } from "react";
import MelbournePedestrianMap from "@/components/MelbournePedestrianMap";

export default function Home() {
  return (
    <Suspense fallback={null}>
      <MelbournePedestrianMap />
    </Suspense>
  );
}
