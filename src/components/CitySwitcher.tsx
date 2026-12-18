"use client";

import { useEffect, useState } from "react";
import { MapPin } from "lucide-react";
import { cachedFetchJson } from "@/lib/client-api-cache";
import {
  CITIES,
  CITY_ORDER,
  type CityAvailability,
  type CityId,
} from "@/lib/cities";

interface CitySwitcherProps {
  selectedCity: CityId;
  onSelectCity: (city: CityId) => void;
}

export default function CitySwitcher({
  selectedCity,
  onSelectCity,
}: CitySwitcherProps) {
  const [availability, setAvailability] = useState<
    Record<CityId, CityAvailability> | null
  >(null);

  useEffect(() => {
    const controller = new AbortController();
    cachedFetchJson<{ cities?: CityAvailability[] }>("/api/cities", {
      signal: controller.signal,
    })
      .then((payload) => {
        if (!payload?.cities) return;
        const map = {} as Record<CityId, CityAvailability>;
        for (const c of payload.cities) {
          map[c.id] = c;
        }
        setAvailability(map);
      })
      .catch(() => {
        // Fallback silently to static city list
      });
    return () => controller.abort();
  }, []);

  return (
    <div
      data-onboarding="city"
      className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100/80 p-0.5"
      role="group"
      aria-label="Sélection de la ville"
    >
      {CITY_ORDER.map((cityId) => {
        const cfg = CITIES[cityId];
        const info = availability?.[cityId];
        const active = selectedCity === cityId;
        const emptyData = info ? info.rowsCount === 0 : false;
        const titleText = info
          ? emptyData
            ? `${cfg.name} (${cfg.country}) — ${info.lastEtlWarning ?? "Aucune mesure disponible"}`
            : `${cfg.name} (${cfg.country}) — ${info.sensorsCount} capteurs · ${info.minDate ?? ""} → ${info.maxDate ?? ""}`
          : `${cfg.name} (${cfg.country})`;

        return (
          <button
            key={cityId}
            type="button"
            onClick={() => onSelectCity(cityId)}
            title={titleText}
            className={`inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition ${
              active
                ? "bg-zinc-900 text-white shadow-xs"
                : emptyData
                  ? "text-zinc-400 hover:bg-white/70 hover:text-zinc-700"
                  : "text-zinc-700 hover:bg-white hover:text-zinc-900"
            }`}
          >
            <MapPin className="h-3 w-3 shrink-0" />
            <span>{cfg.name}</span>
            {emptyData && (
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  active ? "bg-amber-400" : "bg-amber-500/80"
                }`}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
