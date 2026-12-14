"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import {
  ArrowLeft,
  ArrowLeftRight,
  Building2,
  Calendar,
  Compass,
  Loader2,
  Pause,
  Play,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { createCartoonBuildingsLayer } from "@/lib/cartoon-buildings-layer";
import { MELBOURNE_CBD_VIEW, MONOCHROME_3D_STYLE } from "@/lib/map-style";
import type {
  AnalyticsMapResponse,
  AnalyticsMode,
  AnalyticsSensorPoint,
  HeatmapCell,
  SensorDetailAnalyticsResponse,
} from "@/types/analytics";

const MODE_OPTIONS: {
  id: AnalyticsMode;
  label: string;
  shortDesc: string;
}[] = [
  {
    id: "recovery",
    label: "Rebond COVID",
    shortDesc: "2025–2026 vs niveau de référence 2019",
  },
  {
    id: "profile",
    label: "Semaine / WE",
    shortDesc: "Zones de bureaux vs zones de loisirs",
  },
  {
    id: "direction",
    label: "Flux Direction",
    shortDesc: "Sens dominant (Dir. 1 vs Dir. 2) par heure",
  },
  {
    id: "timeline",
    label: "Historique 09–26",
    shortDesc: "Évolution annuelle vs moyenne du capteur",
  },
];

const DAY_LABELS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString("fr-FR");
}

function formatHour(h: number): string {
  return `${String(h).padStart(2, "0")}:00`;
}

function getMetricColor(
  mode: AnalyticsMode,
  value: number | null,
  hasData: boolean
): string {
  if (!hasData || value === null) return "#cbd5e1";

  if (mode === "recovery" || mode === "timeline") {
    if (value >= 20) return "#059669";
    if (value >= 5) return "#10b981";
    if (value > -5) return "#64748b";
    if (value > -20) return "#f59e0b";
    return "#dc2626";
  }

  if (mode === "profile") {
    if (value <= -25) return "#1d4ed8";
    if (value <= -8) return "#3b82f6";
    if (value < 8) return "#64748b";
    if (value < 25) return "#8b5cf6";
    return "#6d28d9";
  }

  // direction mode: value in [-100, +100] (positive = Dir 1, negative = Dir 2)
  if (value >= 18) return "#0f766e";
  if (value >= 6) return "#14b8a6";
  if (value > -6) return "#64748b";
  if (value > -18) return "#f43f5e";
  return "#be123c";
}

function getLegendStops(mode: AnalyticsMode): {
  title: string;
  stops: { color: string; label: string }[];
} {
  if (mode === "recovery") {
    return {
      title: "Variation 2025–2026 vs 2019",
      stops: [
        { color: "#dc2626", label: "≤ -20%" },
        { color: "#f59e0b", label: "-20 à -5%" },
        { color: "#64748b", label: "Stable" },
        { color: "#10b981", label: "+5 à +20%" },
        { color: "#059669", label: "≥ +20%" },
        { color: "#cbd5e1", label: "Post-2019" },
      ],
    };
  }
  if (mode === "profile") {
    return {
      title: "Écart Week-end vs Semaine",
      stops: [
        { color: "#1d4ed8", label: "Bureaux fort" },
        { color: "#3b82f6", label: "Pendulaire" },
        { color: "#64748b", label: "Équilibré" },
        { color: "#8b5cf6", label: "Loisirs" },
        { color: "#6d28d9", label: "WE dominant" },
      ],
    };
  }
  if (mode === "direction") {
    return {
      title: "Flux directionnel dominant",
      stops: [
        { color: "#0f766e", label: "Dir. 1 fort" },
        { color: "#14b8a6", label: "Dir. 1 +" },
        { color: "#64748b", label: "50 / 50" },
        { color: "#f43f5e", label: "Dir. 2 +" },
        { color: "#be123c", label: "Dir. 2 fort" },
      ],
    };
  }
  return {
    title: "Écart à la moyenne historique du capteur",
    stops: [
      { color: "#dc2626", label: "≤ -20%" },
      { color: "#f59e0b", label: "-20 à -5%" },
      { color: "#64748b", label: "Moyenne" },
      { color: "#10b981", label: "+5 à +20%" },
      { color: "#059669", label: "≥ +20%" },
      { color: "#cbd5e1", label: "Inactif" },
    ],
  };
}

function toAnalyticsGeoJson(
  sensors: AnalyticsSensorPoint[],
  mode: AnalyticsMode,
  selectedId: number | null
): GeoJSON.FeatureCollection {
  const maxVol = Math.max(1, ...sensors.map((s) => s.volumeAvg));
  return {
    type: "FeatureCollection",
    features: sensors.map((s) => {
      const volRatio = Math.sqrt(Math.max(0, s.volumeAvg) / maxVol);
      const radius = s.hasData ? 6 + volRatio * 10 : 5;
      return {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [s.lon, s.lat],
        },
        properties: {
          location_id: s.location_id,
          sensor_name: s.sensor_name,
          sensor_description: s.sensor_description,
          metricLabel: s.metricLabel,
          volumeAvg: Math.round(s.volumeAvg),
          color: getMetricColor(mode, s.metricValue, s.hasData),
          radius,
          hasData: s.hasData ? 1 : 0,
          selected: s.location_id === selectedId ? 1 : 0,
        },
      };
    }),
  };
}

function heatCellColor(ratio: number): string {
  if (ratio <= 0.02) return "#f4f4f5";
  if (ratio < 0.2) return "#e4e4e7";
  if (ratio < 0.4) return "#a1a1aa";
  if (ratio < 0.65) return "#52525b";
  if (ratio < 0.85) return "#27272a";
  return "#09090b";
}

export default function MelbourneAnalyticsMap() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const hoverPopupRef = useRef<maplibregl.Popup | null>(null);

  const [mode, setMode] = useState<AnalyticsMode>("recovery");
  const [year, setYear] = useState<number>(2026);
  const [hour, setHour] = useState<number>(8);
  const [isPlayingYears, setIsPlayingYears] = useState<boolean>(false);

  const [mapData, setMapData] = useState<AnalyticsMapResponse | null>(null);
  const [loadingMap, setLoadingMap] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState<boolean>(false);

  const [selectedSensorId, setSelectedSensorId] = useState<number | null>(null);
  const [sensorDetail, setSensorDetail] =
    useState<SensorDetailAnalyticsResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [hoveredCell, setHoveredCell] = useState<HeatmapCell | null>(null);

  // Fetch analytical map dataset whenever mode, year, or hour changes
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoadingMap(true);
      setErrorMsg(null);
      try {
        const params = new URLSearchParams({
          mode,
          year: String(year),
          hour: String(hour),
        });
        const res = await fetch(`/api/analytics?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload.error || `Erreur API (${res.status})`);
        }
        const json = (await res.json()) as AnalyticsMapResponse;
        setMapData(json);
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setErrorMsg(
          err instanceof Error ? err.message : "Erreur de chargement analytique"
        );
      } finally {
        if (!controller.signal.aborted) setLoadingMap(false);
      }
    }, 60);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [mode, year, hour]);

  // Fetch sensor deep-dive when a sensor is selected
  useEffect(() => {
    if (selectedSensorId === null) return;

    const controller = new AbortController();
    let active = true;

    (async () => {
      setLoadingDetail(true);
      setHoveredCell(null);
      try {
        const res = await fetch(`/api/analytics/sensor/${selectedSensorId}`, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Erreur (${res.status})`);
        const json = (await res.json()) as SensorDetailAnalyticsResponse;
        if (active) setSensorDetail(json);
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        if (active) setSensorDetail(null);
      } finally {
        if (active && !controller.signal.aborted) setLoadingDetail(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
  }, [selectedSensorId]);

  // Auto-play through 2009–2026 in timeline mode
  useEffect(() => {
    if (!isPlayingYears || mode !== "timeline") return;
    const years = mapData?.availableYears ?? [];
    if (years.length === 0) return;

    const timer = setInterval(() => {
      setYear((prev) => {
        const idx = years.indexOf(prev);
        return idx === -1 || idx === years.length - 1
          ? years[0]
          : years[idx + 1];
      });
    }, 1100);

    return () => clearInterval(timer);
  }, [isPlayingYears, mode, mapData?.availableYears]);

  const handleModeChange = useCallback((nextMode: AnalyticsMode) => {
    if (nextMode !== "timeline") setIsPlayingYears(false);
    setMode(nextMode);
  }, []);

  const handleClearSensor = useCallback(() => {
    setSelectedSensorId(null);
    setSensorDetail(null);
    setHoveredCell(null);
  }, []);

  const handleSelectSensor = useCallback(
    (locationId: number, lon?: number, lat?: number) => {
      setSelectedSensorId(locationId);
      if (lon !== undefined && lat !== undefined && mapRef.current) {
        mapRef.current.flyTo({
          center: [lon, lat],
          zoom: Math.max(mapRef.current.getZoom(), 16.2),
          duration: 650,
        });
      }
    },
    []
  );

  // Initialize base MapLibre + 3D Cartoon Buildings ONLY
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: MONOCHROME_3D_STYLE,
      center: MELBOURNE_CBD_VIEW.center,
      zoom: MELBOURNE_CBD_VIEW.zoom,
      pitch: MELBOURNE_CBD_VIEW.pitch,
      bearing: MELBOURNE_CBD_VIEW.bearing,
      maxPitch: 60,
      minZoom: 12.5,
      maxZoom: 18.5,
    });

    map.addControl(
      new maplibregl.NavigationControl({ visualizePitch: true }),
      "bottom-left"
    );

    const hoverPopup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 14,
      className: "analytics-map-popup",
    });
    hoverPopupRef.current = hoverPopup;

    let syncTimer: ReturnType<typeof setTimeout> | null = null;

    map.on("load", () => {
      const buildingsLayer = createCartoonBuildingsLayer();
      map.addLayer(buildingsLayer);

      const scheduleSync = () => {
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
          buildingsLayer.syncBuildings(map);
        }, 80);
      };

      map.on("sourcedata", (e) => {
        if (e.sourceId === "openmaptiles" && e.isSourceLoaded) {
          scheduleSync();
        }
      });
      map.on("moveend", () => buildingsLayer.syncBuildings(map));
      map.on("idle", () => buildingsLayer.syncBuildings(map));

      map.addSource("analytics-sensors", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer({
        id: "analytics-halo",
        type: "circle",
        source: "analytics-sensors",
        paint: {
          "circle-radius": ["+", ["get", "radius"], 10],
          "circle-color": ["get", "color"],
          "circle-opacity": 0.22,
          "circle-blur": 0.65,
        },
      });

      map.addLayer({
        id: "analytics-selected-ring",
        type: "circle",
        source: "analytics-sensors",
        filter: ["==", ["get", "selected"], 1],
        paint: {
          "circle-radius": ["+", ["get", "radius"], 7],
          "circle-color": "transparent",
          "circle-stroke-width": 3,
          "circle-stroke-color": "#09090b",
        },
      });

      map.addLayer({
        id: "analytics-dots",
        type: "circle",
        source: "analytics-sensors",
        paint: {
          "circle-radius": ["get", "radius"],
          "circle-color": ["get", "color"],
          "circle-opacity": [
            "case",
            ["==", ["get", "hasData"], 1],
            0.94,
            0.55,
          ],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
        },
      });

      map.addLayer({
        id: "analytics-labels",
        type: "symbol",
        source: "analytics-sensors",
        minzoom: 14.5,
        filter: ["==", ["get", "hasData"], 1],
        layout: {
          "text-field": ["get", "metricLabel"],
          "text-font": ["Noto Sans Bold"],
          "text-size": 10.5,
          "text-offset": [0, -1.65],
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#09090b",
          "text-halo-color": "#ffffff",
          "text-halo-width": 2,
        },
      });

      map.on("mouseenter", "analytics-dots", (e) => {
        map.getCanvas().style.cursor = "pointer";
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== "Point") return;
        const props = feat.properties ?? {};
        const coords = feat.geometry.coordinates as [number, number];
        hoverPopup
          .setLngLat(coords)
          .setHTML(
            `<div style="font-family:var(--font-sans);font-size:12px;line-height:1.35;">
              <div style="font-weight:700;color:#09090b;">${String(props.sensor_description ?? "")}</div>
              <div style="color:#71717a;font-size:11px;margin-top:2px;">
                ${String(props.sensor_name ?? "")} · <strong style="color:#09090b;">${String(props.metricLabel ?? "")}</strong>
              </div>
              <div style="color:#52525b;font-size:11px;">Moy. ${Number(props.volumeAvg ?? 0).toLocaleString("fr-FR")} piétons/h</div>
            </div>`
          )
          .addTo(map);
      });

      map.on("mouseleave", "analytics-dots", () => {
        map.getCanvas().style.cursor = "";
        hoverPopup.remove();
      });

      map.on("click", "analytics-dots", (e) => {
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== "Point") return;
        const id = Number(feat.properties?.location_id);
        const coords = feat.geometry.coordinates as [number, number];
        if (Number.isFinite(id)) {
          handleSelectSensor(id, coords[0], coords[1]);
        }
      });

      setMapReady(true);
    });

    mapRef.current = map;

    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      hoverPopup.remove();
      map.remove();
      mapRef.current = null;
    };
  }, [handleSelectSensor]);

  // Push updated analytical GeoJSON when data, mode, or selection changes
  useEffect(() => {
    if (!mapReady || !mapRef.current || !mapData) return;
    const source = mapRef.current.getSource("analytics-sensors") as
      | maplibregl.GeoJSONSource
      | undefined;
    if (!source) return;
    source.setData(
      toAnalyticsGeoJson(mapData.sensors, mapData.mode, selectedSensorId)
    );
  }, [mapReady, mapData, selectedSensorId]);

  const handleResetView = useCallback(() => {
    mapRef.current?.flyTo({
      center: MELBOURNE_CBD_VIEW.center,
      zoom: MELBOURNE_CBD_VIEW.zoom,
      pitch: MELBOURNE_CBD_VIEW.pitch,
      bearing: MELBOURNE_CBD_VIEW.bearing,
      duration: 750,
    });
  }, []);

  const legend = useMemo(() => getLegendStops(mode), [mode]);

  const rankedSensors = useMemo(() => {
    if (!mapData) return { top: [], bottom: [] };
    const withVal = mapData.sensors.filter(
      (s) => s.hasData && s.metricValue !== null
    );
    const sortedDesc = [...withVal].sort(
      (a, b) => (b.metricValue ?? 0) - (a.metricValue ?? 0)
    );
    const sortedAsc = [...withVal].sort(
      (a, b) => (a.metricValue ?? 0) - (b.metricValue ?? 0)
    );
    return {
      top: sortedDesc.slice(0, 5),
      bottom: sortedAsc.slice(0, 5),
    };
  }, [mapData]);

  const activeModeMeta =
    MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0];

  const heatmapMax = useMemo(() => {
    if (!sensorDetail) return 1;
    return Math.max(1, ...sensorDetail.heatmap.map((c) => c.avgCount));
  }, [sensorDetail]);

  const networkMaxAvg = useMemo(() => {
    if (!mapData) return 1;
    return Math.max(1, ...mapData.networkHistory.map((n) => n.avgPerSensor));
  }, [mapData]);

  const sensorMaxYearAvg = useMemo(() => {
    if (!sensorDetail || sensorDetail.yearlyHistory.length === 0) return 1;
    return Math.max(1, ...sensorDetail.yearlyHistory.map((y) => y.avgHourly));
  }, [sensorDetail]);

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#f4f4f5] select-none">
      {/* Base Map + 3D Cartoon Buildings */}
      <div ref={mapContainerRef} className="h-full w-full" />

      {/* Top-Left Analytical Mode & Filter Controls */}
      <aside className="pointer-events-auto absolute top-4 left-4 z-10 w-[350px] max-w-[calc(100vw-2rem)] rounded-xl border-2 border-zinc-900/85 bg-white/95 p-3.5 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-xs font-bold tracking-wider text-zinc-900 uppercase">
              MELBOURNE — CARTE ANALYTIQUE
            </h1>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              {activeModeMeta.shortDesc}
            </p>
          </div>
          {loadingMap && (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-zinc-600" />
          )}
        </div>

        {/* 4 Indicator Mode Buttons */}
        <div className="mt-3 grid grid-cols-2 gap-1.5">
          {MODE_OPTIONS.map((opt) => {
            const active = opt.id === mode;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleModeChange(opt.id)}
                className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-left text-[11px] font-semibold transition ${
                  active
                    ? "border-zinc-900 bg-zinc-900 text-white"
                    : "border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-400 hover:bg-white"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Contextual Control: Hour slider in Direction mode */}
        {mode === "direction" && (
          <div className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50/80 p-2.5">
            <div className="flex items-center justify-between text-xs font-semibold text-zinc-900">
              <span>Heure analysée</span>
              <span className="font-mono">{formatHour(hour)}</span>
            </div>
            <input
              type="range"
              min={0}
              max={23}
              value={hour}
              onChange={(e) => setHour(Number(e.target.value))}
              className="mono-slider mt-2 w-full"
            />
            <div className="mt-2 grid grid-cols-4 gap-1">
              {[8, 13, 17, 21].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setHour(preset)}
                  className={`cursor-pointer rounded border py-1 font-mono text-[10px] font-semibold transition ${
                    hour === preset
                      ? "border-zinc-900 bg-zinc-900 text-white"
                      : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400"
                  }`}
                >
                  {String(preset).padStart(2, "0")}h
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Contextual Control: Year slider in Timeline mode */}
        {mode === "timeline" && (
          <div className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50/80 p-2.5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-zinc-900">
                Année : <span className="font-mono text-sm">{year}</span>
              </div>
              <button
                type="button"
                onClick={() => setIsPlayingYears((p) => !p)}
                title={isPlayingYears ? "Mettre en pause" : "Animer 2009–2026"}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-zinc-900 bg-white text-zinc-900 transition hover:bg-zinc-900 hover:text-white"
              >
                {isPlayingYears ? (
                  <Pause className="h-3.5 w-3.5" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
            <input
              type="range"
              min={mapData?.availableYears[0] ?? 2009}
              max={
                mapData?.availableYears[mapData.availableYears.length - 1] ?? 2026
              }
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              className="mono-slider mt-2 w-full"
            />
            <div className="mt-1 flex justify-between font-mono text-[10px] text-zinc-500">
              <span>2009</span>
              <span>2015</span>
              <span>2020</span>
              <span>2026</span>
            </div>
          </div>
        )}

        {/* Color Scale Legend */}
        <div className="mt-3 border-t border-zinc-200 pt-2.5">
          <div className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
            {legend.title}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-1">
            {legend.stops.map((stop) => (
              <span
                key={stop.label}
                className="inline-flex items-center gap-1 text-[10px] font-medium text-zinc-700"
              >
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full border border-black/15"
                  style={{ backgroundColor: stop.color }}
                />
                {stop.label}
              </span>
            ))}
          </div>
        </div>

        {errorMsg && (
          <div className="mt-2 rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700">
            {errorMsg}
          </div>
        )}
      </aside>

      {/* Bottom-Left Reset View */}
      <button
        type="button"
        onClick={handleResetView}
        className="pointer-events-auto absolute bottom-4 left-16 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-xl border-2 border-zinc-900/85 bg-white/95 px-3 py-2 text-xs font-semibold text-zinc-900 shadow-[0_6px_18px_rgba(0,0,0,0.08)] backdrop-blur-md transition hover:bg-zinc-900 hover:text-white"
      >
        <Compass className="h-3.5 w-3.5" />
        Vue CBD
      </button>

      {/* Right Analytical Panel: Network Overview OR Selected Sensor Deep-Dive */}
      <section className="pointer-events-auto absolute top-4 right-4 bottom-4 z-10 flex w-[380px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border-2 border-zinc-900/85 bg-white/95 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md">
        {selectedSensorId !== null ? (
          <div className="flex h-full flex-col overflow-y-auto p-4">
            <div className="flex items-start justify-between gap-2 border-b border-zinc-200 pb-3">
              <div>
                <button
                  type="button"
                  onClick={handleClearSensor}
                  className="mb-1.5 inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-zinc-600 hover:text-zinc-900"
                >
                  <ArrowLeft className="h-3 w-3" />
                  Vue réseau
                </button>
                <h2 className="text-sm font-bold text-zinc-900">
                  {sensorDetail?.sensor.sensor_description ?? "Chargement…"}
                </h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
                  <span className="font-mono font-semibold text-zinc-700">
                    {sensorDetail?.sensor.sensor_name ?? `#${selectedSensorId}`}
                  </span>
                  {sensorDetail?.sensor.installation_date && (
                    <span>
                      · Installé en{" "}
                      {sensorDetail.sensor.installation_date.slice(0, 4)}
                    </span>
                  )}
                </div>
              </div>
              {loadingDetail && (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-zinc-500" />
              )}
            </div>

            {sensorDetail ? (
              <div className="mt-3 space-y-4">
                {/* 4 KPI Tiles */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5">
                    <div className="text-[10px] font-semibold text-zinc-500 uppercase">
                      Rebond vs 2019
                    </div>
                    <div className="mt-0.5 font-mono text-base font-bold text-zinc-900">
                      {sensorDetail.summary.recoveryPct !== null
                        ? `${sensorDetail.summary.recoveryPct > 0 ? "+" : ""}${Math.round(sensorDetail.summary.recoveryPct)}%`
                        : "Post-2019"}
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      {sensorDetail.summary.avg2019 !== null
                        ? `2019: ${formatNumber(sensorDetail.summary.avg2019)}/h`
                        : "Pas de réf. 2019"}
                    </div>
                  </div>

                  <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5">
                    <div className="text-[10px] font-semibold text-zinc-500 uppercase">
                      Profil WE / Sem.
                    </div>
                    <div className="mt-0.5 font-mono text-base font-bold text-zinc-900">
                      {sensorDetail.summary.weekendDiffPct !== null
                        ? `${sensorDetail.summary.weekendDiffPct > 0 ? "+" : ""}${Math.round(sensorDetail.summary.weekendDiffPct)}%`
                        : "—"}
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      {sensorDetail.summary.weekendDiffPct !== null
                        ? sensorDetail.summary.weekendDiffPct < -5
                          ? "Dominante bureaux"
                          : sensorDetail.summary.weekendDiffPct > 5
                            ? "Dominante loisirs"
                            : "Usage mixte"
                        : "—"}
                    </div>
                  </div>

                  <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5">
                    <div className="text-[10px] font-semibold text-zinc-500 uppercase">
                      Moy. historique
                    </div>
                    <div className="mt-0.5 font-mono text-base font-bold text-zinc-900">
                      {formatNumber(sensorDetail.summary.avgAllTime)}/h
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      Total : {formatNumber(sensorDetail.summary.totalAllTime)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5">
                    <div className="text-[10px] font-semibold text-zinc-500 uppercase">
                      Record / jour
                    </div>
                    <div className="mt-0.5 font-mono text-base font-bold text-zinc-900">
                      {sensorDetail.summary.recordDayTotal !== null
                        ? formatNumber(sensorDetail.summary.recordDayTotal)
                        : "—"}
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      {sensorDetail.summary.recordDayDate ?? "—"}
                    </div>
                  </div>
                </div>

                {/* 7x24 Heatmap */}
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
                      Rythme hebdomadaire (7j × 24h)
                    </h3>
                    <span className="font-mono text-[10px] text-zinc-500">
                      {hoveredCell
                        ? `${DAY_LABELS[hoveredCell.isodow - 1]} ${formatHour(hoveredCell.hour)} : ${formatNumber(hoveredCell.avgCount)}/h`
                        : "Survolez une case"}
                    </span>
                  </div>
                  <div className="mt-2 space-y-1 rounded-lg border border-zinc-200 bg-white p-2">
                    {DAY_LABELS.map((dayName, dayIdx) => {
                      const isodow = dayIdx + 1;
                      const rowCells = sensorDetail.heatmap.filter(
                        (c) => c.isodow === isodow
                      );
                      return (
                        <div
                          key={dayName}
                          className="flex items-center gap-1.5"
                        >
                          <span className="w-6 font-mono text-[10px] font-semibold text-zinc-500">
                            {dayName}
                          </span>
                          <div className="grid flex-1 grid-cols-24 gap-[1.5px]">
                            {rowCells.map((cell) => (
                              <div
                                key={`${cell.isodow}-${cell.hour}`}
                                onMouseEnter={() => setHoveredCell(cell)}
                                className="h-3.5 rounded-[2px] transition-transform hover:scale-125"
                                style={{
                                  backgroundColor: heatCellColor(
                                    cell.avgCount / heatmapMax
                                  ),
                                }}
                                title={`${dayName} ${formatHour(cell.hour)} — ${Math.round(cell.avgCount)} piétons/h`}
                              />
                            ))}
                          </div>
                        </div>
                      );
                    })}
                    <div className="flex justify-between pl-7 font-mono text-[9px] text-zinc-400">
                      <span>00h</span>
                      <span>06h</span>
                      <span>12h</span>
                      <span>18h</span>
                      <span>23h</span>
                    </div>
                  </div>
                </div>

                {/* Yearly History for this sensor */}
                <div>
                  <h3 className="text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
                    Évolution annuelle (moy. / heure)
                  </h3>
                  <div className="mt-2 rounded-lg border border-zinc-200 bg-white p-2.5">
                    <div className="flex h-24 items-end gap-1">
                      {sensorDetail.yearlyHistory.map((pt) => {
                        const heightPct = Math.max(
                          6,
                          (pt.avgHourly / sensorMaxYearAvg) * 100
                        );
                        const isCovid = pt.year === 2020 || pt.year === 2021;
                        return (
                          <button
                            key={pt.year}
                            type="button"
                            onClick={() => {
                              setMode("timeline");
                              setYear(pt.year);
                            }}
                            title={`${pt.year} : ${Math.round(pt.avgHourly)} piétons/h`}
                            className="group flex h-full flex-1 cursor-pointer flex-col items-center justify-end"
                          >
                            <div
                              className={`w-full rounded-t transition ${
                                isCovid
                                  ? "bg-amber-400 group-hover:bg-amber-500"
                                  : "bg-zinc-800 group-hover:bg-emerald-600"
                              }`}
                              style={{ height: `${heightPct}%` }}
                            />
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-1.5 flex justify-between font-mono text-[10px] text-zinc-500">
                      <span>
                        {sensorDetail.yearlyHistory[0]?.year ?? "—"}
                      </span>
                      <span>
                        {sensorDetail.yearlyHistory[
                          sensorDetail.yearlyHistory.length - 1
                        ]?.year ?? "—"}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Directional Split */}
                {sensorDetail.hourlyDirection.length > 0 && (
                  <div>
                    <h3 className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
                      <ArrowLeftRight className="h-3.5 w-3.5" />
                      Flux directionnels (
                      {sensorDetail.sensor.direction_1 ?? "Dir. 1"} vs{" "}
                      {sensorDetail.sensor.direction_2 ?? "Dir. 2"})
                    </h3>
                    <div className="mt-2 rounded-lg border border-zinc-200 bg-white p-2.5">
                      <div className="flex h-16 items-end gap-[2px]">
                        {sensorDetail.hourlyDirection.map((d) => (
                          <div
                            key={d.hour}
                            className="flex h-full flex-1 flex-col justify-end overflow-hidden rounded-xs"
                            title={`${formatHour(d.hour)} — ${sensorDetail.sensor.direction_1 ?? "D1"}: ${Math.round(d.avgDir1)} (${Math.round(d.dir1Pct)}%) | ${sensorDetail.sensor.direction_2 ?? "D2"}: ${Math.round(d.avgDir2)}`}
                          >
                            <div
                              className="w-full bg-teal-600"
                              style={{ height: `${d.dir1Pct}%` }}
                            />
                            <div
                              className="w-full bg-rose-500"
                              style={{ height: `${100 - d.dir1Pct}%` }}
                            />
                          </div>
                        ))}
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-[10px] font-medium text-zinc-600">
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-xs bg-teal-600" />
                          {sensorDetail.sensor.direction_1 ?? "Direction 1"}
                        </span>
                        <span className="font-mono text-zinc-400">00h–23h</span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-xs bg-rose-500" />
                          {sensorDetail.sensor.direction_2 ?? "Direction 2"}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="py-10 text-center text-xs text-zinc-500">
                Chargement de l&apos;historique du capteur…
              </div>
            )}
          </div>
        ) : (
          <div className="flex h-full flex-col overflow-y-auto p-4">
            {/* Network KPIs */}
            <div className="border-b border-zinc-200 pb-3">
              <div className="text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                Vue globale du réseau (2009–2026)
              </div>
              <div className="mt-2 rounded-lg border border-zinc-900/15 bg-zinc-50 p-3">
                <div className="text-[11px] font-medium text-zinc-600">
                  {mapData?.kpis.headlineLabel ?? "Chargement des indicateurs…"}
                </div>
                <div className="mt-0.5 font-mono text-2xl font-bold text-zinc-900">
                  {mapData?.kpis.headlineValue ?? "—"}
                </div>
                <div className="mt-1 text-[11px] text-zinc-500">
                  {mapData?.kpis.subLabel ?? ""}
                </div>
              </div>
            </div>

            {/* Normalized 2009–2026 Network History */}
            <div className="mt-3">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
                  <Calendar className="h-3.5 w-3.5" />
                  Tendance 2009–2026 (moy./capteur)
                </h2>
                <span className="text-[10px] text-zinc-400">
                  Cliquer = voir l&apos;année
                </span>
              </div>
              <div className="mt-2 rounded-lg border border-zinc-200 bg-white p-2.5">
                <div className="flex h-24 items-end gap-1">
                  {(mapData?.networkHistory ?? []).map((pt) => {
                    const heightPct = Math.max(
                      8,
                      (pt.avgPerSensor / networkMaxAvg) * 100
                    );
                    const isSelectedYear =
                      mode === "timeline" && pt.year === year;
                    const isCovid = pt.year === 2020 || pt.year === 2021;
                    return (
                      <button
                        key={pt.year}
                        type="button"
                        onClick={() => {
                          setMode("timeline");
                          setYear(pt.year);
                        }}
                        title={`${pt.year} : ${Math.round(pt.avgPerSensor)} piétons/h/capteur (${pt.activeSensors} capteurs actifs)`}
                        className="group flex h-full flex-1 cursor-pointer flex-col items-center justify-end"
                      >
                        <div
                          className={`w-full rounded-t transition ${
                            isSelectedYear
                              ? "bg-emerald-600"
                              : isCovid
                                ? "bg-amber-400 group-hover:bg-amber-500"
                                : "bg-zinc-800 group-hover:bg-zinc-600"
                          }`}
                          style={{ height: `${heightPct}%` }}
                        />
                      </button>
                    );
                  })}
                </div>
                <div className="mt-1.5 flex justify-between font-mono text-[10px] text-zinc-500">
                  <span>2009 (18 capt.)</span>
                  <span>2020–21</span>
                  <span>2026 (~101 capt.)</span>
                </div>
              </div>
            </div>

            {/* Top 5 & Bottom 5 Rankings */}
            <div className="mt-4 space-y-3">
              <div>
                <h3 className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
                  <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
                  {mode === "profile"
                    ? "Top 5 — Zones Loisirs / WE"
                    : mode === "direction"
                      ? "Top 5 — Flux Direction 1"
                      : "Top 5 — Plus fortes hausses"}
                </h3>
                <div className="mt-1.5 space-y-1">
                  {rankedSensors.top.map((s) => (
                    <button
                      key={`top-${s.location_id}`}
                      type="button"
                      onClick={() =>
                        handleSelectSensor(s.location_id, s.lon, s.lat)
                      }
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-left transition hover:border-zinc-900"
                    >
                      <div className="min-w-0 pr-2">
                        <div className="truncate text-xs font-semibold text-zinc-900">
                          {s.sensor_description}
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500">
                          {s.sensor_name} · {formatNumber(s.volumeAvg)}/h
                        </div>
                      </div>
                      <span
                        className="shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold text-white"
                        style={{
                          backgroundColor: getMetricColor(
                            mode,
                            s.metricValue,
                            s.hasData
                          ),
                        }}
                      >
                        {s.metricLabel}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
                  {mode === "profile" ? (
                    <Building2 className="h-3.5 w-3.5 text-blue-600" />
                  ) : (
                    <TrendingDown className="h-3.5 w-3.5 text-rose-600" />
                  )}
                  {mode === "profile"
                    ? "Top 5 — Zones Bureaux / Semaine"
                    : mode === "direction"
                      ? "Top 5 — Flux Direction 2"
                      : "Top 5 — Plus forts reculs"}
                </h3>
                <div className="mt-1.5 space-y-1">
                  {rankedSensors.bottom.map((s) => (
                    <button
                      key={`bot-${s.location_id}`}
                      type="button"
                      onClick={() =>
                        handleSelectSensor(s.location_id, s.lon, s.lat)
                      }
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-left transition hover:border-zinc-900"
                    >
                      <div className="min-w-0 pr-2">
                        <div className="truncate text-xs font-semibold text-zinc-900">
                          {s.sensor_description}
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500">
                          {s.sensor_name} · {formatNumber(s.volumeAvg)}/h
                        </div>
                      </div>
                      <span
                        className="shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold text-white"
                        style={{
                          backgroundColor: getMetricColor(
                            mode,
                            s.metricValue,
                            s.hasData
                          ),
                        }}
                      >
                        {s.metricLabel}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
