"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import {
  Activity,
  Compass,
  Loader2,
  Pause,
  Play,
  Radio,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import { createCartoonBuildingsLayer } from "@/lib/cartoon-buildings-layer";
import { MELBOURNE_CBD_VIEW, MONOCHROME_3D_STYLE } from "@/lib/map-style";
import type {
  PedestrianMapResponse,
  PeriodMode,
  SensorTraffic,
} from "@/types/pedestrian";

const PERIOD_OPTIONS: { id: PeriodMode; label: string }[] = [
  { id: "weekday", label: "Semaine" },
  { id: "friday", label: "Vendredi" },
  { id: "weekend", label: "Weekend" },
  { id: "event", label: "Événement" },
];

function getHourContextLabel(hour: number): string {
  if (hour >= 7 && hour <= 9) return "Heure de pointe / Matin";
  if (hour >= 10 && hour <= 11) return "Fin de matinée";
  if (hour >= 12 && hour <= 14) return "Pause déjeuner / Après-midi";
  if (hour >= 15 && hour <= 16) return "Après-midi";
  if (hour >= 17 && hour <= 19) return "Heure de pointe / Soir";
  if (hour >= 20 && hour <= 22) return "Soirée";
  return "Nuit / Calme";
}

function formatNumber(n: number): string {
  return n.toLocaleString("fr-FR");
}

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function toGeoJson(
  sensors: SensorTraffic[],
  maxCount: number,
  selectedId: number | null
): GeoJSON.FeatureCollection {
  const safeMax = Math.max(maxCount, 1);
  return {
    type: "FeatureCollection",
    features: sensors.map((s) => ({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [s.lon, s.lat],
      },
      properties: {
        location_id: s.location_id,
        sensor_name: s.sensor_name,
        sensor_description: s.sensor_description,
        count: s.count,
        ratio: Math.min(1, s.count / safeMax),
        selected: s.location_id === selectedId ? 1 : 0,
      },
    })),
  };
}

export default function MelbournePedestrianMap() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const buildingsLayerRef = useRef<ReturnType<
    typeof createCartoonBuildingsLayer
  > | null>(null);
  const calloutMarkersRef = useRef<maplibregl.Marker[]>([]);

  const [hour, setHour] = useState<number>(14);
  const [period, setPeriod] = useState<PeriodMode>("friday");
  const [isPlaying, setIsPlaying] = useState<boolean>(false);

  const [data, setData] = useState<PedestrianMapResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSensorId, setSelectedSensorId] = useState<number | null>(null);
  const [mapReady, setMapReady] = useState<boolean>(false);
  const [initialMapIdle, setInitialMapIdle] = useState<boolean>(false);
  const [initialDataLoaded, setInitialDataLoaded] = useState<boolean>(false);
  const [safetyTimeoutElapsed, setSafetyTimeoutElapsed] =
    useState<boolean>(false);

  useEffect(() => {
    const t = setTimeout(() => setSafetyTimeoutElapsed(true), 4500);
    return () => clearTimeout(t);
  }, []);

  const showInitialOverlay =
    !safetyTimeoutElapsed && !(initialMapIdle && initialDataLoaded);

  // Fetch pedestrian data from PostgreSQL via Next.js API route
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/pedestrians?hour=${hour}&period=${period}`,
          { signal: controller.signal }
        );
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload.error || `Erreur API (${res.status})`);
        }
        const json = (await res.json()) as PedestrianMapResponse;
        setData(json);
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setError(
          err instanceof Error
            ? err.message
            : "Impossible de charger les données"
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setInitialDataLoaded(true);
        }
      }
    }, 100);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [hour, period]);

  // Auto-play through 24h when play mode is active
  useEffect(() => {
    if (!isPlaying) return;
    const interval = setInterval(() => {
      setHour((prev) => (prev + 1) % 24);
    }, 1800);
    return () => clearInterval(interval);
  }, [isPlaying]);

  // Initialize MapLibre GL JS once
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
      "bottom-right"
    );

    let syncTimer: ReturnType<typeof setTimeout> | null = null;

    map.on("load", () => {
      const buildingsLayer = createCartoonBuildingsLayer();
      buildingsLayerRef.current = buildingsLayer;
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
      map.once("idle", () => setInitialMapIdle(true));

      map.addSource("pedestrian-sensors", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      // Soft monochrome density halo around active sensors
      map.addLayer({
        id: "pedestrian-density-halo",
        type: "circle",
        source: "pedestrian-sensors",
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["get", "ratio"],
            0,
            14,
            0.5,
            32,
            1,
            52,
          ],
          "circle-color": "#18181b",
          "circle-blur": 0.85,
          "circle-opacity": [
            "interpolate",
            ["linear"],
            ["get", "ratio"],
            0,
            0.05,
            0.5,
            0.16,
            1,
            0.28,
          ],
        },
      });

      // Architectural sensor ring
      map.addLayer({
        id: "pedestrian-sensor-rings",
        type: "circle",
        source: "pedestrian-sensors",
        paint: {
          "circle-radius": [
            "case",
            ["==", ["get", "selected"], 1],
            12,
            ["interpolate", ["linear"], ["get", "ratio"], 0, 5.5, 1, 10.5],
          ],
          "circle-color": [
            "case",
            ["==", ["get", "selected"], 1],
            "#18181b",
            "#ffffff",
          ],
          "circle-stroke-color": "#18181b",
          "circle-stroke-width": [
            "case",
            ["==", ["get", "selected"], 1],
            2.8,
            2,
          ],
          "circle-opacity": 0.98,
        },
      });

      // Center dot
      map.addLayer({
        id: "pedestrian-sensor-core",
        type: "circle",
        source: "pedestrian-sensors",
        paint: {
          "circle-radius": 2.4,
          "circle-color": [
            "case",
            ["==", ["get", "selected"], 1],
            "#ffffff",
            "#18181b",
          ],
        },
      });

      map.on("mouseenter", "pedestrian-sensor-rings", () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "pedestrian-sensor-rings", () => {
        map.getCanvas().style.cursor = "";
      });

      map.on("click", "pedestrian-sensor-rings", (e) => {
        const feature = e.features?.[0];
        const id = feature?.properties?.location_id;
        if (typeof id === "number") {
          setSelectedSensorId(id);
        }
      });

      setMapReady(true);
    });

    mapRef.current = map;

    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      calloutMarkersRef.current.forEach((m) => m.remove());
      calloutMarkersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update GeoJSON source, 1km 3D sensor filter & top callout markers whenever data or selection changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !data) return;

    if (buildingsLayerRef.current) {
      buildingsLayerRef.current.setSensorPoints(
        data.sensors.map((s) => ({ lat: s.lat, lon: s.lon }))
      );
      buildingsLayerRef.current.syncBuildings(map);
    }

    const source = map.getSource(
      "pedestrian-sensors"
    ) as maplibregl.GeoJSONSource | undefined;
    if (source) {
      source.setData(
        toGeoJson(data.sensors, data.maxSensorCount, selectedSensorId)
      );
    }

    calloutMarkersRef.current.forEach((m) => m.remove());
    calloutMarkersRef.current = [];

    const topCallouts = data.sensors.slice(0, 3);
    for (const sensor of topCallouts) {
      const el = document.createElement("button");
      el.type = "button";
      el.className =
        "group flex flex-col items-start rounded-lg border-2 border-zinc-900/85 bg-white/95 px-2.5 py-1.5 text-left shadow-[0_4px_14px_rgba(0,0,0,0.1)] backdrop-blur-sm transition hover:bg-zinc-900 hover:text-white cursor-pointer";

      const title = document.createElement("span");
      title.className =
        "text-[11px] font-bold tracking-tight leading-tight max-w-[175px] truncate";
      title.textContent = sensor.sensor_description;

      const metricRow = document.createElement("span");
      metricRow.className =
        "mt-0.5 flex items-center gap-1.5 text-[11px] font-medium leading-tight opacity-85";

      const countText = document.createElement("span");
      countText.className = "font-mono font-semibold";
      countText.textContent = `${formatNumber(sensor.count)} piétons/h`;
      metricRow.appendChild(countText);

      if (sensor.deltaPercent !== null && sensor.deltaPercent !== 0) {
        const badge = document.createElement("span");
        const isPos = sensor.deltaPercent > 0;
        badge.className = `rounded px-1 py-0.2 text-[10px] font-mono font-semibold ${
          isPos
            ? "bg-zinc-900 text-white group-hover:bg-white group-hover:text-zinc-900"
            : "bg-zinc-200 text-zinc-800"
        }`;
        badge.textContent = `${isPos ? "+" : ""}${sensor.deltaPercent}%`;
        metricRow.appendChild(badge);
      }

      el.appendChild(title);
      el.appendChild(metricRow);
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        setSelectedSensorId(sensor.location_id);
        map.easeTo({
          center: [sensor.lon, sensor.lat],
          duration: 500,
        });
      });

      const marker = new maplibregl.Marker({
        element: el,
        anchor: "bottom",
        offset: [0, -14],
      })
        .setLngLat([sensor.lon, sensor.lat])
        .addTo(map);

      calloutMarkersRef.current.push(marker);
    }
  }, [data, mapReady, selectedSensorId]);

  const selectedSensor = useMemo(() => {
    if (!data || selectedSensorId === null) return null;
    return (
      data.sensors.find((s) => s.location_id === selectedSensorId) ?? null
    );
  }, [data, selectedSensorId]);

  const handleResetView = useCallback(() => {
    mapRef.current?.flyTo({
      center: MELBOURNE_CBD_VIEW.center,
      zoom: MELBOURNE_CBD_VIEW.zoom,
      pitch: MELBOURNE_CBD_VIEW.pitch,
      bearing: MELBOURNE_CBD_VIEW.bearing,
      duration: 750,
    });
  }, []);

  const periodLabel =
    PERIOD_OPTIONS.find((p) => p.id === period)?.label ?? "Vendredi";

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#f4f4f5] select-none">
      {/* 3D Cartoon Monochrome Map Canvas */}
      <div ref={mapContainerRef} className="h-full w-full" />

      {/* Top-Left Title Card */}
      <header className="pointer-events-auto absolute top-4 left-4 z-10 max-w-md rounded-xl border-2 border-zinc-900/85 bg-white/94 px-4 py-3 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-2 w-2 rounded-full bg-zinc-900" />
          <h1 className="text-xs font-bold tracking-wider text-zinc-900 uppercase sm:text-sm">
            MELBOURNE — FRÉQUENTATION PIÉTONNE (INTERACTIVE)
          </h1>
        </div>
        <p className="mt-0.5 text-xs text-zinc-500">
          Analyse des flux piétons en temps réel et par période
        </p>

        <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-zinc-200 pt-2 text-[11px] text-zinc-700">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-2 py-0.5 font-mono font-semibold text-zinc-900">
            <Activity className="h-3 w-3" />
            {data ? `${formatNumber(data.totalCount)} piétons/h` : "Chargement…"}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-zinc-700">
            <Radio className="h-3 w-3" />
            {data ? `${data.activeSensors} capteurs actifs` : "—"}
          </span>
          {loading && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-500" />
          )}
        </div>
      </header>

      {/* Top-Right Time & Period Control Card */}
      <section className="pointer-events-auto absolute top-4 right-4 z-10 w-[310px] rounded-xl border-2 border-zinc-900/85 bg-white/94 p-3.5 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-bold text-zinc-900">
              {periodLabel}, {formatHour(hour)}
            </div>
            <div className="text-[11px] text-zinc-500">
              {getHourContextLabel(hour)}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setIsPlaying((p) => !p)}
            title={isPlaying ? "Mettre en pause" : "Animer sur 24h"}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border-2 border-zinc-900 bg-white text-zinc-900 transition hover:bg-zinc-900 hover:text-white cursor-pointer"
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        {/* Hour Slider */}
        <div className="mt-3">
          <input
            type="range"
            min={0}
            max={23}
            step={1}
            value={hour}
            onChange={(e) => {
              setIsPlaying(false);
              setHour(Number(e.target.value));
            }}
            aria-label="Heure de la journée"
            className="mono-slider w-full"
          />
          <div className="mt-1 flex justify-between font-mono text-[10px] text-zinc-500">
            <span>00:00</span>
            <span>12:00</span>
            <span>23:00</span>
          </div>
        </div>

        {/* Period Filter Pills */}
        <div className="mt-3 grid grid-cols-4 gap-1 border-t border-zinc-200 pt-2.5">
          {PERIOD_OPTIONS.map((opt) => {
            const active = period === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriod(opt.id)}
                className={`rounded-md px-1.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                  active
                    ? "bg-zinc-900 text-white shadow-xs"
                    : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Bottom-Left Legend Card */}
      <aside className="pointer-events-auto absolute bottom-4 left-4 z-10 rounded-xl border-2 border-zinc-900/85 bg-white/94 px-3.5 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md">
        <div className="flex flex-col gap-2 text-xs text-zinc-700">
          <div className="flex items-center gap-2.5">
            <div className="flex h-3 w-12 overflow-hidden rounded-sm border border-zinc-900/50">
              <span className="flex-1 bg-zinc-200" />
              <span className="flex-1 bg-zinc-400" />
              <span className="flex-1 bg-zinc-600" />
              <span className="flex-1 bg-zinc-900" />
            </div>
            <span className="font-semibold text-zinc-900">
              Densité de fréquentation
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border-2 border-zinc-900 bg-white">
              <span className="h-1.5 w-1.5 rounded-full bg-zinc-900" />
            </span>
            <span className="font-semibold text-zinc-900">
              Capteurs piétons actifs
            </span>
          </div>
        </div>
      </aside>

      {/* Bottom-Right: Selected Sensor Inspector & Reset Camera */}
      <div className="pointer-events-none absolute right-14 bottom-4 z-10 flex items-end gap-2">
        {selectedSensor && (
          <div className="pointer-events-auto w-[300px] rounded-xl border-2 border-zinc-900/85 bg-white/96 p-3.5 shadow-[0_8px_24px_rgba(0,0,0,0.1)] backdrop-blur-md">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  Capteur #{selectedSensor.location_id} ·{" "}
                  {selectedSensor.sensor_name}
                </span>
                <h2 className="text-sm font-bold text-zinc-900 leading-snug">
                  {selectedSensor.sensor_description}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSensorId(null)}
                aria-label="Fermer"
                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-2.5 flex items-baseline justify-between border-t border-zinc-200 pt-2.5">
              <div>
                <span className="font-mono text-xl font-bold text-zinc-900">
                  {formatNumber(selectedSensor.count)}
                </span>
                <span className="ml-1 text-xs text-zinc-500">piétons/h</span>
              </div>

              {selectedSensor.deltaPercent !== null && (
                <span
                  className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
                    selectedSensor.deltaPercent >= 0
                      ? "bg-zinc-900 text-white"
                      : "bg-zinc-200 text-zinc-800"
                  }`}
                >
                  {selectedSensor.deltaPercent >= 0 ? (
                    <TrendingUp className="h-3 w-3" />
                  ) : (
                    <TrendingDown className="h-3 w-3" />
                  )}
                  {selectedSensor.deltaPercent >= 0 ? "+" : ""}
                  {selectedSensor.deltaPercent}% vs semaine
                </span>
              )}
            </div>

            {selectedSensor.count > 0 && (
              <div className="mt-2.5 space-y-1">
                <div className="flex justify-between text-[11px] text-zinc-600">
                  <span>
                    {selectedSensor.direction_1 || "Direction 1"} :{" "}
                    <strong className="font-mono text-zinc-900">
                      {formatNumber(selectedSensor.direction1Count)}
                    </strong>
                  </span>
                  <span>
                    {selectedSensor.direction_2 || "Direction 2"} :{" "}
                    <strong className="font-mono text-zinc-900">
                      {formatNumber(selectedSensor.direction2Count)}
                    </strong>
                  </span>
                </div>
                <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
                  <div
                    className="bg-zinc-900 transition-all"
                    style={{
                      width: `${Math.round(
                        (selectedSensor.direction1Count /
                          Math.max(selectedSensor.count, 1)) *
                          100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={handleResetView}
          title="Recentrer sur Melbourne CBD (vue 3D)"
          className="pointer-events-auto inline-flex items-center gap-1.5 rounded-xl border-2 border-zinc-900/85 bg-white/94 px-3 py-2 text-xs font-semibold text-zinc-900 shadow-[0_4px_16px_rgba(0,0,0,0.08)] backdrop-blur-md transition hover:bg-zinc-900 hover:text-white cursor-pointer"
        >
          <Compass className="h-3.5 w-3.5" />
          <span>Vue CBD 3D</span>
        </button>
      </div>

      {error && (
        <div className="pointer-events-auto absolute bottom-16 left-1/2 z-20 -translate-x-1/2 rounded-lg border-2 border-red-300 bg-white/95 px-3.5 py-2 text-xs font-medium text-red-700 shadow-md">
          {error}
        </div>
      )}

      {/* Subtle initial loading overlay until first 3D + DB render */}
      <div
        aria-hidden={!showInitialOverlay}
        className={`absolute inset-0 z-30 flex items-center justify-center bg-[#f3f1eb]/95 backdrop-blur-sm transition-opacity duration-500 ${
          showInitialOverlay
            ? "opacity-100 pointer-events-auto"
            : "opacity-0 pointer-events-none"
        }`}
      >
        <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-zinc-900/85 bg-white px-6 py-5 shadow-[0_12px_32px_rgba(0,0,0,0.08)]">
          <Loader2 className="h-6 w-6 animate-spin text-zinc-900" />
          <div className="text-center">
            <p className="text-xs font-bold tracking-wider text-zinc-900 uppercase">
              Melbourne — Maquette 3D
            </p>
            <p className="mt-0.5 text-xs text-zinc-500">
              Chargement des bâtiments 3D et des capteurs…
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
