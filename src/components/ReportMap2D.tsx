"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import { Compass } from "lucide-react";
import { getCityConfig, type CityId } from "@/lib/cities";
import { REPORT_2D_STYLE } from "@/lib/map-style";
import type { ReportScope, ReportSensorRow } from "@/types/report";

export type ReportMapMode = "intensity" | "heatmap" | "usage" | "recovery";

interface ReportMap2DProps {
  city: CityId;
  scope: ReportScope;
  sensors: ReportSensorRow[];
  selectedSensorId: number | null;
  onSelectSensor: (locationId: number | null) => void;
}

function tierColor(tier: ReportSensorRow["tier"]): string {
  if (tier === "top20") return "#b91c1c";
  if (tier === "mid") return "#ea580c";
  if (tier === "low") return "#0284c7";
  return "#a1a1aa";
}

function categoryColor(cat: ReportSensorRow["category"]): string {
  if (cat === "office") return "#2563eb";
  if (cat === "leisure") return "#7c3aed";
  return "#d97706";
}

function recoveryColor(pct: number | null): string {
  if (pct === null) return "#a1a1aa";
  if (pct >= 10) return "#0f766e";
  if (pct >= 0) return "#0d9488";
  if (pct > -15) return "#ea580c";
  return "#c2410c";
}

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString("fr-FR");
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export default function ReportMap2D({
  city,
  scope,
  sensors,
  selectedSensorId,
  onSelectSensor,
}: ReportMap2DProps) {
  const cityCfg = getCityConfig(city);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const fittedCityRef = useRef<CityId | null>(null);
  const initialCenterRef = useRef<[number, number]>(cityCfg.view.center);

  const [mapReady, setMapReady] = useState(false);
  const [mapMode, setMapMode] = useState<ReportMapMode>("intensity");
  const [showSilent, setShowSilent] = useState<boolean>(true);

  const effectiveMode: ReportMapMode =
    mapMode === "usage" && !scope.hasWeekendData
      ? "intensity"
      : mapMode === "recovery" && !scope.hasBaseline2019
        ? "intensity"
        : mapMode;

  const fitCitySensors = useCallback(
    (map: maplibregl.Map, list: ReportSensorRow[], animate: boolean) => {
      const valid = list.filter(
        (s) =>
          Number.isFinite(s.lat) &&
          Number.isFinite(s.lon) &&
          Math.abs(s.lat) > 0.1 &&
          Math.abs(s.lon) > 0.1
      );
      if (valid.length < 2) {
        map.jumpTo({
          center: cityCfg.view.center,
          zoom: Math.min(14.8, cityCfg.view.zoom),
          pitch: 0,
          bearing: 0,
        });
        return;
      }

      const activeFirst = valid.filter((s) => s.avgHourly > 0);
      const target = activeFirst.length >= 2 ? activeFirst : valid;

      let minLon = Infinity;
      let maxLon = -Infinity;
      let minLat = Infinity;
      let maxLat = -Infinity;
      for (const s of target) {
        if (s.lon < minLon) minLon = s.lon;
        if (s.lon > maxLon) maxLon = s.lon;
        if (s.lat < minLat) minLat = s.lat;
        if (s.lat > maxLat) maxLat = s.lat;
      }

      map.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat],
        ],
        {
          padding: 44,
          maxZoom: 15.6,
          duration: animate ? 500 : 0,
        }
      );
    },
    [cityCfg]
  );

  // Initialize strictly 2D MapLibre instance
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: REPORT_2D_STYLE,
      center: initialCenterRef.current,
      zoom: 13.8,
      pitch: 0,
      maxPitch: 0,
      bearing: 0,
      dragRotate: false,
      touchPitch: false,
      pitchWithRotate: false,
      minZoom: 10.5,
      maxZoom: 18,
    });

    map.addControl(
      new maplibregl.NavigationControl({ showCompass: false, showZoom: true }),
      "bottom-right"
    );
    map.addControl(
      new maplibregl.ScaleControl({ maxWidth: 100, unit: "metric" }),
      "bottom-left"
    );

    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 12,
    });
    popupRef.current = popup;

    map.on("load", () => {
      map.addSource("report-sensors", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer({
        id: "report-heatmap-2d",
        type: "heatmap",
        source: "report-sensors",
        layout: { visibility: "none" },
        paint: {
          "heatmap-weight": ["get", "heatWeight"],
          "heatmap-intensity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            11,
            1.1,
            14,
            1.9,
            17,
            2.8,
          ],
          "heatmap-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            11,
            24,
            14,
            52,
            17,
            95,
          ],
          "heatmap-opacity": 0.82,
          "heatmap-color": [
            "interpolate",
            ["linear"],
            ["heatmap-density"],
            0,
            "rgba(254, 243, 199, 0)",
            0.2,
            "rgba(252, 211, 77, 0.58)",
            0.45,
            "rgba(249, 115, 22, 0.8)",
            0.72,
            "rgba(220, 38, 38, 0.9)",
            1,
            "rgba(127, 29, 29, 0.96)",
          ],
        },
      });

      map.addLayer({
        id: "report-selected-ring",
        type: "circle",
        source: "report-sensors",
        filter: ["==", ["get", "selected"], 1],
        paint: {
          "circle-radius": ["+", ["get", "radius"], 6],
          "circle-color": "rgba(9, 9, 11, 0.12)",
          "circle-stroke-width": 2.5,
          "circle-stroke-color": "#09090b",
        },
      });

      map.addLayer({
        id: "report-sensor-circles",
        type: "circle",
        source: "report-sensors",
        paint: {
          "circle-radius": ["get", "radius"],
          "circle-color": ["get", "fillColor"],
          "circle-opacity": ["get", "opacity"],
          "circle-stroke-width": 1.6,
          "circle-stroke-color": "#ffffff",
        },
      });

      map.addLayer({
        id: "report-top-rank-labels",
        type: "symbol",
        source: "report-sensors",
        filter: ["all", ["!=", ["get", "rank"], 0], ["<=", ["get", "rank"], 5]],
        layout: {
          "text-field": ["to-string", ["get", "rank"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": 10,
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: {
          "text-color": "#ffffff",
        },
      });

      map.on("mouseenter", "report-sensor-circles", (e) => {
        map.getCanvas().style.cursor = "pointer";
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== "Point") return;
        const p = feat.properties ?? {};
        const coords = feat.geometry.coordinates as [number, number];
        const rankStr = Number(p.rank) > 0 ? `#${Number(p.rank)} · ` : "";
        const disamb = p.disambiguator
          ? `<div style="color:#52525b;font-size:10px;margin-top:1px;">${escapeHtml(String(p.disambiguator))}</div>`
          : "";
        const ratioHtml = p.ratioLabel
          ? ` · <span style="color:#0f766e;font-weight:600;">${escapeHtml(String(p.ratioLabel))}</span>`
          : "";
        popup
          .setLngLat(coords)
          .setHTML(
            `<div style="font-family:var(--font-sans);font-size:12px;line-height:1.35;">
              <div style="font-weight:700;color:#09090b;">${rankStr}${escapeHtml(String(p.displayName ?? p.sensor_description ?? ""))}</div>
              ${disamb}
              <div style="color:#52525b;font-size:11px;margin-top:2px;">
                <strong style="color:#09090b;">${escapeHtml(String(p.avgLabel ?? ""))}</strong> · Part ${escapeHtml(String(p.sharePct ?? 0))} %${ratioHtml}
              </div>
              <div style="color:#71717a;font-size:10px;">${escapeHtml(String(p.subLabel ?? ""))}</div>
            </div>`
          )
          .addTo(map);
      });

      map.on("mouseleave", "report-sensor-circles", () => {
        map.getCanvas().style.cursor = "";
        popup.remove();
      });

      map.on("click", (e) => {
        if (!map.getLayer("report-sensor-circles")) return;
        const hits = map.queryRenderedFeatures(e.point, {
          layers: ["report-sensor-circles"],
        });
        const rawId = hits[0]?.properties?.location_id;
        const numId = Number(rawId);
        if (Number.isFinite(numId) && numId > 0) {
          onSelectSensor(numId);
        } else {
          onSelectSensor(null);
        }
      });

      setMapReady(true);
    });

    mapRef.current = map;

    return () => {
      popup.remove();
      map.remove();
      mapRef.current = null;
    };
  }, [onSelectSensor]);

  const geoJson = useMemo<GeoJSON.FeatureCollection>(() => {
    const maxAvg = Math.max(1, ...sensors.map((s) => s.avgHourly));
    const visibleSensors = sensors.filter(
      (s) => showSilent || s.tier !== "silent" || s.location_id === selectedSensorId
    );
    return {
      type: "FeatureCollection",
      features: visibleSensors.map((s) => {
        const ratio = Math.sqrt(Math.max(0, s.avgHourly) / maxAvg);
        const radius =
          effectiveMode === "heatmap"
            ? s.avgHourly > 0
              ? 3.8
              : 2.5
            : s.avgHourly > 0
              ? 5.5 + ratio * 12
              : 3.8;

        let fillColor = tierColor(s.tier);
        let subLabel = s.sensor_name;
        if (effectiveMode === "usage") {
          fillColor = s.avgHourly > 0 ? categoryColor(s.category) : "#a1a1aa";
          subLabel =
            s.weekendDiffPct !== null
              ? `WE/Sem ${s.weekendDiffPct > 0 ? "+" : ""}${Math.round(s.weekendDiffPct)} %`
              : s.sensor_name;
        } else if (effectiveMode === "recovery") {
          fillColor = recoveryColor(s.recoveryPct);
          subLabel =
            s.recoveryPct !== null
              ? `vs 2019 : ${s.recoveryPct > 0 ? "+" : ""}${Math.round(s.recoveryPct)} %`
              : "Post-2019 / Sans réf.";
        } else if (effectiveMode === "heatmap") {
          fillColor = s.avgHourly > 0 ? "#18181b" : "#a1a1aa";
        }

        return {
          type: "Feature",
          geometry: { type: "Point", coordinates: [s.lon, s.lat] },
          properties: {
            location_id: s.location_id,
            sensor_description: s.sensor_description,
            displayName: s.displayName,
            disambiguator: s.disambiguator ?? "",
            ratioLabel:
              s.vsMedianRatio !== null
                ? `×${s.vsMedianRatio.toFixed(s.vsMedianRatio < 0.1 ? 2 : 1).replace(".", ",")} vs rue typique`
                : "",
            rank: s.rank ?? 0,
            avgLabel:
              s.avgHourly > 0
                ? `${formatNumber(s.avgHourly)} piétons/h`
                : "Silencieux",
            sharePct: s.shareOfNetworkPct,
            subLabel,
            radius,
            fillColor,
            opacity: s.avgHourly > 0 ? 0.9 : 0.45,
            heatWeight: s.avgHourly > 0 ? Math.max(0.08, s.avgHourly / maxAvg) : 0,
            selected: s.location_id === selectedSensorId ? 1 : 0,
          },
        };
      }),
    };
  }, [sensors, effectiveMode, selectedSensorId, showSilent]);

  // Sync GeoJSON + layers + fit bounds on city change
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const src = map.getSource("report-sensors") as
      | maplibregl.GeoJSONSource
      | undefined;
    src?.setData(geoJson);

    if (map.getLayer("report-heatmap-2d")) {
      map.setLayoutProperty(
        "report-heatmap-2d",
        "visibility",
        effectiveMode === "heatmap" ? "visible" : "none"
      );
    }
    if (map.getLayer("report-top-rank-labels")) {
      map.setLayoutProperty(
        "report-top-rank-labels",
        "visibility",
        effectiveMode === "heatmap" ? "none" : "visible"
      );
    }

    if (fittedCityRef.current !== city && sensors.length > 0) {
      fittedCityRef.current = city;
      fitCitySensors(map, sensors, false);
    }
  }, [mapReady, geoJson, effectiveMode, city, sensors, fitCitySensors]);

  // Gently pan to externally selected sensor in 2D
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || selectedSensorId === null) return;
    const found = sensors.find((s) => s.location_id === selectedSensorId);
    if (!found) return;
    map.easeTo({
      center: [found.lon, found.lat],
      zoom: Math.max(map.getZoom(), 15.0),
      pitch: 0,
      bearing: 0,
      duration: 450,
    });
  }, [mapReady, selectedSensorId, sensors]);

  const modeTabs: Array<{
    id: ReportMapMode;
    label: string;
    disabled: boolean;
    title?: string;
  }> = [
    { id: "intensity", label: "Intensité & Pareto", disabled: false },
    { id: "heatmap", label: "Heatmap 2D", disabled: false },
    {
      id: "usage",
      label: "Bureaux / Loisirs",
      disabled: !scope.hasWeekendData,
      title: !scope.hasWeekendData
        ? "Nécessite des mesures semaine et week-end"
        : undefined,
    },
    {
      id: "recovery",
      label: "Évolution vs 2019",
      disabled: !scope.hasBaseline2019,
      title: !scope.hasBaseline2019
        ? "Aucune référence historique 2019 disponible pour cette ville"
        : undefined,
    },
  ];

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xs">
      {/* 2D Map Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-50/70 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1">
          {modeTabs.map((t) => {
            const active = effectiveMode === t.id;
            return (
              <button
                key={t.id}
                type="button"
                disabled={t.disabled}
                title={t.title}
                onClick={() => setMapMode(t.id)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  t.disabled
                    ? "cursor-not-allowed text-zinc-400 opacity-60"
                    : active
                      ? "cursor-pointer bg-zinc-900 text-white shadow-xs"
                      : "cursor-pointer text-zinc-700 hover:bg-white hover:text-zinc-900"
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {scope.silentSensors > 0 && (
            <button
              type="button"
              onClick={() => setShowSilent((v) => !v)}
              aria-pressed={showSilent}
              title={
                showSilent
                  ? "Masquer les capteurs silencieux sur la carte"
                  : "Afficher les capteurs silencieux"
              }
              className={`cursor-pointer rounded-md border px-2 py-1 text-[10.5px] font-semibold transition ${
                showSilent
                  ? "border-zinc-300 bg-white text-zinc-700 hover:border-zinc-900"
                  : "border-zinc-200 bg-zinc-100 text-zinc-400"
              }`}
            >
              Silencieux ({scope.silentSensors})
            </button>
          )}
          <span className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-700">
            PLAN 2D STRICT
          </span>
          <button
            type="button"
            onClick={() =>
              mapRef.current && fitCitySensors(mapRef.current, sensors, true)
            }
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-[11px] font-semibold text-zinc-700 transition hover:border-zinc-900 hover:text-zinc-900"
          >
            <Compass className="h-3 w-3" />
            Recentrer
          </button>
        </div>
      </div>

      {/* Mode Reading Guide Strip */}
      <div className="border-b border-zinc-200 bg-zinc-50/40 px-3 py-1.5 text-[11px] text-zinc-600">
        {effectiveMode === "intensity" &&
          "Chaque cercle représente un capteur : plus il est grand et rouge, plus la rue est fréquentée. Les numéros 1 à 5 repèrent les pôles majeurs."}
        {effectiveMode === "heatmap" &&
          "Carte de chaleur 2D : les zones rouge foncé cumulent les plus fortes concentrations de passages piétons."}
        {effectiveMode === "usage" &&
          "Bleu = rues surtout actives en semaine (bureaux). Violet = plus fréquentées le week-end (loisirs / commerce). Ambre = profil mixte."}
        {effectiveMode === "recovery" &&
          "Vert = fréquentation en hausse par rapport à 2019 (à mois comparables). Orange = en retrait. Gris = capteur installé après 2019."}
      </div>

      {/* MapLibre 2D Canvas */}
      <div className="relative h-[430px] w-full">
        <div ref={containerRef} className="h-full w-full" />

        {/* 2D Legend Overlay */}
        <div className="pointer-events-auto absolute top-3 left-3 z-10 rounded-lg border border-zinc-200/90 bg-white/95 px-2.5 py-2 text-[10.5px] shadow-xs backdrop-blur-xs">
          {effectiveMode === "intensity" && (
            <div className="space-y-1">
              <div className="font-bold tracking-wide text-zinc-600 uppercase">
                Strates de fréquentation
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-zinc-700">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#b91c1c]" />
                  Top 20 % (pôles #1–5)
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#ea580c]" />
                  Actif
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#0284c7]" />
                  Modéré
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[#a1a1aa]" />
                  Silencieux
                </span>
              </div>
            </div>
          )}
          {effectiveMode === "heatmap" && (
            <div className="space-y-1">
              <div className="font-bold tracking-wide text-zinc-600 uppercase">
                Densité piétonne 2D
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-zinc-500">Faible</span>
                <span
                  className="h-2 w-24 rounded-full"
                  style={{
                    background:
                      "linear-gradient(90deg, #fcd34d 0%, #f97316 45%, #dc2626 75%, #7f1d1d 100%)",
                  }}
                />
                <span className="font-semibold text-zinc-800">Intense</span>
              </div>
            </div>
          )}
          {effectiveMode === "usage" && (
            <div className="flex items-center gap-3 text-zinc-700">
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-[#2563eb]" />
                Bureaux (semaine)
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-[#7c3aed]" />
                Loisirs (week-end)
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-[#d97706]" />
                Mixte
              </span>
            </div>
          )}
          {effectiveMode === "recovery" && (
            <div className="flex items-center gap-3 text-zinc-700">
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-[#0d9488]" />
                Hausse vs 2019
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-[#ea580c]" />
                Retrait vs 2019
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#a1a1aa]" />
                Post-2019
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
