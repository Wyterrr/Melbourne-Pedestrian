"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import { Compass, Loader2 } from "lucide-react";
import DataControlPanel from "@/components/DataControlPanel";
import OptionsPanel from "@/components/OptionsPanel";
import { createCartoonBuildingsLayer } from "@/lib/cartoon-buildings-layer";
import { MELBOURNE_CBD_VIEW, MONOCHROME_3D_STYLE } from "@/lib/map-style";
import { createPedestrianStickmenLayer } from "@/lib/pedestrian-stickmen-layer";
import {
  extractContinuousStreetPaths,
  extractWeightedStreetSegments,
  segmentsToHeatmapGeoJson,
} from "@/lib/street-network";
import type {
  ActiveModes,
  PedestrianMapResponse,
  PedestrianMetaResponse,
  PedestrianSeriesResponse,
  PedestrianSeriesStep,
  PlaybackMode,
  SensorTraffic,
} from "@/types/pedestrian";

const LOOP_DURATION_MS = 10_000;

function smoothFade(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

function interpolateSeriesFrame(
  series: PedestrianSeriesResponse,
  progress01: number
): {
  response: PedestrianMapResponse;
  displayHour: number;
  displayDay: number;
} {
  const { steps, sensors: sensorMeta } = series;
  const n = steps.length;
  const pos = (progress01 % 1) * n;
  const idxA = Math.floor(pos) % n;
  const idxB = (idxA + 1) % n;
  const alpha = smoothFade(pos - Math.floor(pos));

  const stepA = steps[idxA];
  const stepB = steps[idxB];

  const sensors: SensorTraffic[] = [];
  let totalCount = 0;
  let maxSensorCount = 0;

  for (const loc of sensorMeta) {
    const a = stepA.counts[loc.location_id];
    const b = stepB.counts[loc.location_id];
    if (!a && !b) continue;

    const cA = a?.c ?? 0;
    const cB = b?.c ?? 0;
    const d1A = a?.d1 ?? 0;
    const d1B = b?.d1 ?? 0;
    const d2A = a?.d2 ?? 0;
    const d2B = b?.d2 ?? 0;
    const bA = a?.b ?? cA;
    const bB = b?.b ?? cB;

    const count = Math.round(cA + (cB - cA) * alpha);
    const direction1Count = Math.round(d1A + (d1B - d1A) * alpha);
    const direction2Count = Math.round(d2A + (d2B - d2A) * alpha);
    const baselineCount = Math.round(bA + (bB - bA) * alpha);

    const deltaPercent =
      baselineCount > 0
        ? Math.round(((count - baselineCount) / baselineCount) * 100)
        : null;

    totalCount += count;
    if (count > maxSensorCount) maxSensorCount = count;

    sensors.push({
      ...loc,
      count,
      direction1Count,
      direction2Count,
      baselineCount,
      deltaPercent,
      rank: 0,
    });
  }

  sensors.sort((x, y) => y.count - x.count);
  for (let i = 0; i < sensors.length; i++) sensors[i].rank = i + 1;

  const maxHour = steps.reduce((m, s) => Math.max(m, s.hour), 0);

  return {
    response: {
      hour: stepA.hour,
      maxHour,
      period: "friday",
      periodLabel: stepA.periodLabel,
      date: stepA.date,
      referenceDates: [stepA.date],
      totalCount,
      activeSensors: sensors.length,
      maxSensorCount,
      sensors,
      updatedAt: new Date().toISOString(),
    },
    displayHour: stepA.hour,
    displayDay: stepA.dayOfMonth,
  };
}

function buildPeakStepResponse(
  series: PedestrianSeriesResponse
): PedestrianMapResponse {
  let peakStep: PedestrianSeriesStep = series.steps[0];
  for (const st of series.steps) {
    if (st.totalCount > peakStep.totalCount) peakStep = st;
  }

  const sensors: SensorTraffic[] = [];
  for (const loc of series.sensors) {
    const sample = peakStep.counts[loc.location_id];
    if (!sample) continue;
    sensors.push({
      ...loc,
      count: sample.c,
      direction1Count: sample.d1,
      direction2Count: sample.d2,
      baselineCount: sample.b,
      deltaPercent: null,
      rank: 0,
    });
  }
  sensors.sort((a, b) => b.count - a.count);
  for (let i = 0; i < sensors.length; i++) sensors[i].rank = i + 1;

  return {
    hour: peakStep.hour,
    period: "friday",
    periodLabel: peakStep.periodLabel,
    date: peakStep.date,
    referenceDates: [peakStep.date],
    totalCount: peakStep.totalCount,
    activeSensors: sensors.length,
    maxSensorCount: peakStep.maxSensorCount,
    sensors,
    updatedAt: new Date().toISOString(),
  };
}

function formatNumber(n: number): string {
  return n.toLocaleString("fr-FR");
}

function getMaxDayInMonth(monthStr: string, maxDate: string): number {
  const [yStr, mStr] = monthStr.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return 30;
  const calendarDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (maxDate.startsWith(monthStr)) {
    const maxDay = Number(maxDate.slice(8, 10));
    if (Number.isFinite(maxDay)) return Math.min(calendarDays, maxDay);
  }
  return calendarDays;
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
  const stickmenLayerRef = useRef<ReturnType<
    typeof createPedestrianStickmenLayer
  > | null>(null);
  const calloutMarkersRef = useRef<maplibregl.Marker[]>([]);

  // Temporal / Data controls
  const [minDate, setMinDate] = useState<string>("2009-05-01");
  const [maxDate, setMaxDate] = useState<string>("2026-12-12");
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>("hourly");
  const [selectedDate, setSelectedDate] = useState<string>("2026-12-12");
  const [selectedMonth, setSelectedMonth] = useState<string>("2026-12");
  const [selectedDay, setSelectedDay] = useState<number>(12);
  const [hour, setHour] = useState<number>(14);
  const [maxHourForDate, setMaxHourForDate] = useState<number>(23);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [seriesLoading, setSeriesLoading] = useState<boolean>(false);
  const [playbackProgress, setPlaybackProgress] = useState<number>(0);

  // Options controls
  const [is3DEnabled, setIs3DEnabled] = useState<boolean>(true);
  const [activeModes, setActiveModes] = useState<ActiveModes>({
    sensors: true,
    heatmap: false,
    people: false,
  });
  const [peopleDensityPercent, setPeopleDensityPercent] =
    useState<number>(100);

  // Data & map state
  const [data, setData] = useState<PedestrianMapResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSensorId, setSelectedSensorId] = useState<number | null>(null);
  const [mapReady, setMapReady] = useState<boolean>(false);
  const [initialMapIdle, setInitialMapIdle] = useState<boolean>(false);
  const [initialDataLoaded, setInitialDataLoaded] = useState<boolean>(false);
  const [safetyTimeoutElapsed, setSafetyTimeoutElapsed] =
    useState<boolean>(false);

  const dataRef = useRef<PedestrianMapResponse | null>(null);
  const activeModesRef = useRef<ActiveModes>(activeModes);
  const peopleDensityRef = useRef<number>(peopleDensityPercent);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const seriesCacheRef = useRef<{
    key: string;
    data: PedestrianSeriesResponse;
    peak: PedestrianMapResponse;
  } | null>(null);

  useEffect(() => {
    dataRef.current = data;
    activeModesRef.current = activeModes;
    peopleDensityRef.current = peopleDensityPercent;
    isPlayingRef.current = isPlaying;
  }, [data, activeModes, peopleDensityPercent, isPlaying]);

  useEffect(() => {
    const t = setTimeout(() => setSafetyTimeoutElapsed(true), 4500);
    return () => clearTimeout(t);
  }, []);

  const showInitialOverlay =
    !safetyTimeoutElapsed && !(initialMapIdle && initialDataLoaded);

  const maxDayInMonth = useMemo(
    () => getMaxDayInMonth(selectedMonth, maxDate),
    [selectedMonth, maxDate]
  );

  const clampedDay = Math.min(selectedDay, maxDayInMonth);
  const activeDate =
    playbackMode === "hourly"
      ? selectedDate
      : `${selectedMonth}-${String(clampedDay).padStart(2, "0")}`;

  // Fetch DB min/max date bounds on mount
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/pedestrians/meta", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((meta: PedestrianMetaResponse | null) => {
        if (!meta) return;
        setMinDate(meta.minDate);
        setMaxDate(meta.maxDate);
        setSelectedDate(meta.maxDate);
        setSelectedMonth(meta.maxDate.slice(0, 7));
        const d = Number(meta.maxDate.slice(8, 10));
        if (Number.isFinite(d)) setSelectedDay(d);
      })
      .catch(() => {
        // Ignore abort / fallback to defaults
      });
    return () => controller.abort();
  }, []);

  // Fetch pedestrian data for activeDate + hour (skipped while 10s series playback is running)
  useEffect(() => {
    if (isPlaying) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/pedestrians?date=${encodeURIComponent(activeDate)}&hour=${hour}`,
          { signal: controller.signal }
        );
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload.error || `Erreur API (${res.status})`);
        }
        const json = (await res.json()) as PedestrianMapResponse;
        setData(json);
        if (typeof json.maxHour === "number") {
          setMaxHourForDate(json.maxHour);
          if (hour > json.maxHour) {
            setHour(json.maxHour);
          }
        }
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
  }, [activeDate, hour, isPlaying]);

  // Smooth 10-second loop playback with cross-fade interpolation between states
  useEffect(() => {
    if (!isPlaying) return;

    const seriesKey =
      playbackMode === "hourly"
        ? `hourly_${selectedDate}`
        : `daily_${selectedMonth}_${hour}`;

    let cancelled = false;
    let rafId = 0;

    const startLoop = (
      series: PedestrianSeriesResponse,
      peak: PedestrianMapResponse
    ) => {
      if (cancelled || series.steps.length === 0) return;

      // Seed stickmen pool once at peak capacity so they fade in/out smoothly without resetting
      const map = mapRef.current;
      if (map && stickmenLayerRef.current && activeModesRef.current.people) {
        const paths = extractContinuousStreetPaths(
          map,
          peak.sensors,
          peak.maxSensorCount
        );
        stickmenLayerRef.current.setPaths(
          paths,
          `series_${seriesKey}`,
          peak.totalCount,
          peopleDensityRef.current / 100
        );
      }

      // Start from current hour/day position in the 10s cycle
      const startIndex = series.steps.findIndex((st) =>
        playbackMode === "hourly"
          ? st.hour === hour
          : st.dayOfMonth === clampedDay
      );
      const initialOffsetMs =
        startIndex >= 0
          ? (startIndex / series.steps.length) * LOOP_DURATION_MS
          : 0;

      const startTime = performance.now() - initialOffsetMs;
      let lastUpdateMs = 0;

      const tick = (now: number) => {
        if (cancelled) return;
        const elapsed = (now - startTime) % LOOP_DURATION_MS;
        const progress = elapsed / LOOP_DURATION_MS;

        if (now - lastUpdateMs >= 65) {
          lastUpdateMs = now;
          const frame = interpolateSeriesFrame(series, progress);
          setData(frame.response);
          setPlaybackProgress(progress);

          if (playbackMode === "hourly") {
            setHour(frame.displayHour);
          } else {
            setSelectedDay(frame.displayDay);
          }

          if (stickmenLayerRef.current && activeModesRef.current.people) {
            stickmenLayerRef.current.setLiveCount(
              frame.response.totalCount,
              peopleDensityRef.current / 100
            );
          }
        }

        rafId = requestAnimationFrame(tick);
      };

      rafId = requestAnimationFrame(tick);
    };

    const cached = seriesCacheRef.current;
    if (cached && cached.key === seriesKey) {
      startLoop(cached.data, cached.peak);
    } else {
      const controller = new AbortController();
      const url =
        playbackMode === "hourly"
          ? `/api/pedestrians/series?mode=hourly&date=${encodeURIComponent(
              selectedDate
            )}`
          : `/api/pedestrians/series?mode=daily&month=${encodeURIComponent(
              selectedMonth
            )}&hour=${hour}`;

      Promise.resolve()
        .then(() => {
          if (!cancelled) setSeriesLoading(true);
          return fetch(url, { signal: controller.signal });
        })
        .then(async (res) => {
          if (!res.ok) throw new Error(`Erreur série (${res.status})`);
          return (await res.json()) as PedestrianSeriesResponse;
        })
        .then((series) => {
          if (cancelled) return;
          setSeriesLoading(false);
          if (series.steps.length === 0) {
            setIsPlaying(false);
            return;
          }
          const peak = buildPeakStepResponse(series);
          seriesCacheRef.current = { key: seriesKey, data: series, peak };
          startLoop(series, peak);
        })
        .catch((err) => {
          if ((err as Error).name === "AbortError" || cancelled) return;
          setSeriesLoading(false);
          setIsPlaying(false);
          setError(
            err instanceof Error
              ? err.message
              : "Impossible de lancer la lecture"
          );
        });

      return () => {
        cancelled = true;
        controller.abort();
        if (rafId) cancelAnimationFrame(rafId);
      };
    }

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
    };
    // Intentionally start/stop loop only when Play or series identity changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, playbackMode, selectedDate, selectedMonth]);

  // Helper to recompute weighted street segments for heatmap / stickmen
  const syncStreetVisuals = useCallback((map: maplibregl.Map) => {
    const currentData = dataRef.current;
    const modes = activeModesRef.current;
    if (!currentData || (!modes.heatmap && !modes.people)) return;
    if (!map.getStyle()) return;

    if (modes.heatmap) {
      const segments = extractWeightedStreetSegments(
        map,
        currentData.sensors,
        currentData.maxSensorCount
      );
      const heatmapSrc = map.getSource("street-heatmap") as
        | maplibregl.GeoJSONSource
        | undefined;
      if (heatmapSrc) {
        heatmapSrc.setData(segmentsToHeatmapGeoJson(segments));
      }
    }

    if (modes.people && stickmenLayerRef.current) {
      if (isPlayingRef.current && seriesCacheRef.current) {
        const peak = seriesCacheRef.current.peak;
        const paths = extractContinuousStreetPaths(
          map,
          peak.sensors,
          peak.maxSensorCount
        );
        stickmenLayerRef.current.setPaths(
          paths,
          `series_${seriesCacheRef.current.key}`,
          peak.totalCount,
          peopleDensityRef.current / 100
        );
        stickmenLayerRef.current.setLiveCount(
          currentData.totalCount,
          peopleDensityRef.current / 100
        );
      } else {
        const paths = extractContinuousStreetPaths(
          map,
          currentData.sensors,
          currentData.maxSensorCount
        );
        const dataKey = `${currentData.date ?? currentData.period}_${currentData.hour}`;
        stickmenLayerRef.current.setPaths(
          paths,
          dataKey,
          currentData.totalCount,
          peopleDensityRef.current / 100
        );
      }
    }
  }, []);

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
    let moveThrottleTimer: ReturnType<typeof setTimeout> | null = null;

    map.on("load", () => {
      // Grayscale street heatmap source & layers (placed under labels & 3D buildings)
      map.addSource("street-heatmap", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer(
        {
          id: "street-heatmap-halo",
          type: "line",
          source: "street-heatmap",
          layout: {
            "line-cap": "round",
            "line-join": "round",
            visibility: "none",
          },
          paint: {
            "line-color": [
              "interpolate",
              ["linear"],
              ["get", "intensity"],
              0,
              "#e4e4e7",
              0.35,
              "#a1a1aa",
              0.7,
              "#52525b",
              1,
              "#18181b",
            ],
            "line-width": [
              "interpolate",
              ["linear"],
              ["zoom"],
              13,
              6,
              16,
              18,
              18,
              32,
            ],
            "line-blur": 8,
            "line-opacity": [
              "interpolate",
              ["linear"],
              ["get", "intensity"],
              0,
              0.15,
              0.5,
              0.4,
              1,
              0.62,
            ],
          },
        },
        "water-name-label"
      );

      map.addLayer(
        {
          id: "street-heatmap-core",
          type: "line",
          source: "street-heatmap",
          layout: {
            "line-cap": "round",
            "line-join": "round",
            visibility: "none",
          },
          paint: {
            "line-color": [
              "interpolate",
              ["linear"],
              ["get", "intensity"],
              0,
              "#d4d4d8",
              0.35,
              "#71717a",
              0.7,
              "#27272a",
              1,
              "#09090b",
            ],
            "line-width": [
              "interpolate",
              ["linear"],
              ["zoom"],
              13,
              2.2,
              16,
              7.5,
              18,
              14,
            ],
            "line-opacity": 0.92,
          },
        },
        "water-name-label"
      );

      // 3D buildings layer
      const buildingsLayer = createCartoonBuildingsLayer();
      buildingsLayerRef.current = buildingsLayer;
      map.addLayer(buildingsLayer);

      // 3D animated walking stickmen layer (after buildings so depth buffer occludes behind buildings)
      const stickmenLayer = createPedestrianStickmenLayer();
      stickmenLayerRef.current = stickmenLayer;
      map.addLayer(stickmenLayer);

      // Sensor markers & halos
      map.addSource("pedestrian-sensors", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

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
          "circle-color": "#0284c7",
          "circle-blur": 0.85,
          "circle-opacity": [
            "interpolate",
            ["linear"],
            ["get", "ratio"],
            0,
            0.06,
            0.5,
            0.16,
            1,
            0.28,
          ],
        },
      });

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
            "#0d9488",
            "#ffffff",
          ],
          "circle-stroke-color": [
            "case",
            ["==", ["get", "selected"], 1],
            "#0f766e",
            "#0284c7",
          ],
          "circle-stroke-width": [
            "case",
            ["==", ["get", "selected"], 1],
            3,
            2,
          ],
          "circle-opacity": 0.98,
        },
      });

      map.addLayer({
        id: "pedestrian-sensor-core",
        type: "circle",
        source: "pedestrian-sensors",
        paint: {
          "circle-radius": 2.6,
          "circle-color": [
            "case",
            ["==", ["get", "selected"], 1],
            "#ffffff",
            "#0284c7",
          ],
        },
      });

      map.on("mouseenter", "pedestrian-sensor-rings", () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "pedestrian-sensor-rings", () => {
        map.getCanvas().style.cursor = "";
      });

      map.on("click", (e) => {
        if (!map.getLayer("pedestrian-sensor-rings")) return;
        const hits = map.queryRenderedFeatures(e.point, {
          layers: ["pedestrian-sensor-rings"],
        });
        const id = hits[0]?.properties?.location_id;
        if (typeof id === "number") {
          setSelectedSensorId(id);
        } else {
          setSelectedSensorId(null);
        }
      });

      const scheduleSync = () => {
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
          buildingsLayer.syncBuildings(map);
          syncStreetVisuals(map);
        }, 80);
      };

      map.on("move", () => {
        stickmenLayer.syncView(map);
        if (moveThrottleTimer) return;
        moveThrottleTimer = setTimeout(() => {
          moveThrottleTimer = null;
          buildingsLayer.syncBuildings(map);
        }, 160);
      });
      map.on("sourcedata", (e) => {
        if (e.sourceId === "openmaptiles" && e.isSourceLoaded) {
          scheduleSync();
        }
      });
      map.on("moveend", () => {
        stickmenLayer.syncView(map);
        buildingsLayer.syncBuildings(map);
        syncStreetVisuals(map);
      });
      map.on("idle", () => {
        stickmenLayer.syncView(map);
        buildingsLayer.syncBuildings(map);
        syncStreetVisuals(map);
      });
      map.once("idle", () => setInitialMapIdle(true));

      setMapReady(true);
    });

    mapRef.current = map;

    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      if (moveThrottleTimer) clearTimeout(moveThrottleTimer);
      calloutMarkersRef.current.forEach((m) => m.remove());
      calloutMarkersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, [syncStreetVisuals]);

  // Handle 3D ON/OFF toggle
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    if (buildingsLayerRef.current) {
      buildingsLayerRef.current.setEnabled(is3DEnabled);
      buildingsLayerRef.current.syncBuildings(map);
    }

    if (map.getLayer("building-footprints")) {
      map.setLayoutProperty(
        "building-footprints",
        "visibility",
        is3DEnabled ? "none" : "visible"
      );
    }

    map.easeTo({
      pitch: is3DEnabled ? MELBOURNE_CBD_VIEW.pitch : 0,
      duration: 500,
    });
  }, [is3DEnabled, mapReady]);

  // Handle Stackable Visualization Modes & Data updates
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const showSensors = activeModes.sensors;
    const showHeatmap = activeModes.heatmap;
    const showPeople = activeModes.people;

    // Sensor layers visibility
    for (const layerId of [
      "pedestrian-density-halo",
      "pedestrian-sensor-rings",
      "pedestrian-sensor-core",
    ]) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(
          layerId,
          "visibility",
          showSensors ? "visible" : "none"
        );
      }
    }

    // Heatmap layers visibility
    for (const layerId of ["street-heatmap-halo", "street-heatmap-core"]) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(
          layerId,
          "visibility",
          showHeatmap ? "visible" : "none"
        );
      }
    }

    // Stickmen layer toggle
    if (stickmenLayerRef.current) {
      stickmenLayerRef.current.setEnabled(showPeople);
    }

    // Clear callout markers and rebuild if sensor mode is active
    calloutMarkersRef.current.forEach((m) => m.remove());
    calloutMarkersRef.current = [];

    if (!data) return;

    if (buildingsLayerRef.current) {
      buildingsLayerRef.current.setSensorPoints(
        data.sensors.map((s) => ({ lat: s.lat, lon: s.lon }))
      );
      buildingsLayerRef.current.syncBuildings(map);
    }

    const sensorSource = map.getSource("pedestrian-sensors") as
      | maplibregl.GeoJSONSource
      | undefined;
    if (sensorSource) {
      sensorSource.setData(
        toGeoJson(data.sensors, data.maxSensorCount, selectedSensorId)
      );
    }

    const selected =
      showSensors && selectedSensorId !== null
        ? data.sensors.find((s) => s.location_id === selectedSensorId) ?? null
        : null;

    if (selected) {
      const card = document.createElement("div");
      card.style.zIndex = "20";
      card.className =
        "w-[250px] rounded-xl border border-teal-500/80 bg-white/96 p-3 text-left shadow-[0_12px_28px_rgba(15,23,42,0.16)] backdrop-blur-md";

      const header = document.createElement("div");
      header.className = "flex items-start justify-between gap-2";

      const titleWrap = document.createElement("div");
      titleWrap.className = "min-w-0";

      const meta = document.createElement("div");
      meta.className =
        "font-mono text-[10px] uppercase tracking-wider text-teal-700";
      meta.textContent = `#${selected.location_id} · ${selected.sensor_name}`;

      const title = document.createElement("div");
      title.className = "text-xs font-bold text-slate-900 leading-snug";
      title.textContent = selected.sensor_description;

      titleWrap.appendChild(meta);
      titleWrap.appendChild(title);

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.ariaLabel = "Fermer";
      closeBtn.className =
        "rounded-md px-1.5 py-0.5 text-xs font-bold text-slate-400 hover:bg-slate-100 hover:text-slate-800 cursor-pointer";
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        setSelectedSensorId(null);
      });

      header.appendChild(titleWrap);
      header.appendChild(closeBtn);
      card.appendChild(header);

      const metricRow = document.createElement("div");
      metricRow.className =
        "mt-2 flex items-baseline justify-between gap-2 border-t border-slate-100 pt-2";

      const countWrap = document.createElement("div");
      const countNum = document.createElement("span");
      countNum.className = "font-mono text-base font-bold text-slate-900";
      countNum.textContent = formatNumber(selected.count);
      const countUnit = document.createElement("span");
      countUnit.className = "ml-1 text-[11px] text-slate-500";
      countUnit.textContent = "piétons/h";
      countWrap.appendChild(countNum);
      countWrap.appendChild(countUnit);
      metricRow.appendChild(countWrap);

      if (selected.deltaPercent !== null) {
        const isPos = selected.deltaPercent >= 0;
        const badge = document.createElement("span");
        badge.className = `rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
          isPos
            ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
            : "bg-rose-50 text-rose-700 border border-rose-200"
        }`;
        badge.textContent = `${isPos ? "+" : ""}${selected.deltaPercent}% vs moy.`;
        metricRow.appendChild(badge);
      }
      card.appendChild(metricRow);

      if (selected.count > 0) {
        const dirWrap = document.createElement("div");
        dirWrap.className = "mt-2 space-y-1";

        const dirLabels = document.createElement("div");
        dirLabels.className =
          "flex justify-between text-[10px] text-slate-500 font-medium";
        const d1 = document.createElement("span");
        d1.textContent = `${selected.direction_1 || "Dir. 1"}: ${formatNumber(
          selected.direction1Count
        )}`;
        const d2 = document.createElement("span");
        d2.textContent = `${selected.direction_2 || "Dir. 2"}: ${formatNumber(
          selected.direction2Count
        )}`;
        dirLabels.appendChild(d1);
        dirLabels.appendChild(d2);

        const barBg = document.createElement("div");
        barBg.className =
          "flex h-1.5 w-full overflow-hidden rounded-full bg-slate-200";
        const barFill = document.createElement("div");
        barFill.className = "bg-sky-600";
        barFill.style.width = `${Math.round(
          (selected.direction1Count / Math.max(selected.count, 1)) * 100
        )}%`;
        barBg.appendChild(barFill);

        dirWrap.appendChild(dirLabels);
        dirWrap.appendChild(barBg);
        card.appendChild(dirWrap);
      }

      card.addEventListener("click", (ev) => ev.stopPropagation());

      const marker = new maplibregl.Marker({
        element: card,
        anchor: "bottom",
        offset: [0, -16],
      })
        .setLngLat([selected.lon, selected.lat])
        .addTo(map);

      calloutMarkersRef.current.push(marker);
    }

    if (showHeatmap || showPeople) {
      syncStreetVisuals(map);
    }
  }, [
    data,
    mapReady,
    selectedSensorId,
    activeModes,
    peopleDensityPercent,
    syncStreetVisuals,
  ]);

  const handleResetView = useCallback(() => {
    mapRef.current?.flyTo({
      center: MELBOURNE_CBD_VIEW.center,
      zoom: MELBOURNE_CBD_VIEW.zoom,
      pitch: is3DEnabled ? MELBOURNE_CBD_VIEW.pitch : 0,
      bearing: MELBOURNE_CBD_VIEW.bearing,
      duration: 750,
    });
  }, [is3DEnabled]);

  const handleMonthChange = useCallback(
    (nextMonth: string) => {
      setIsPlaying(false);
      setSelectedMonth(nextMonth);
      const nextMaxDay = getMaxDayInMonth(nextMonth, maxDate);
      setSelectedDay((prev) => Math.min(prev, nextMaxDay));
    },
    [maxDate]
  );

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#f3f1eb] select-none">
      {/* 3D Map Canvas */}
      <div ref={mapContainerRef} className="h-full w-full" />

      {/* Top-Left Data & Playback Control Card */}
      <DataControlPanel
        data={data}
        loading={loading}
        seriesLoading={seriesLoading}
        minDate={minDate}
        maxDate={maxDate}
        playbackMode={playbackMode}
        onPlaybackModeChange={(mode) => {
          setIsPlaying(false);
          setPlaybackMode(mode);
        }}
        selectedDate={selectedDate}
        onDateChange={(date) => {
          setIsPlaying(false);
          setSelectedDate(date);
          setSelectedMonth(date.slice(0, 7));
          const d = Number(date.slice(8, 10));
          if (Number.isFinite(d)) setSelectedDay(d);
        }}
        selectedMonth={selectedMonth}
        onMonthChange={handleMonthChange}
        selectedDay={clampedDay}
        maxDayInMonth={maxDayInMonth}
        onDayChange={(day) => {
          setIsPlaying(false);
          setSelectedDay(day);
        }}
        hour={hour}
        maxHour={playbackMode === "hourly" ? maxHourForDate : 23}
        onHourChange={(h) => {
          setIsPlaying(false);
          setHour(h);
        }}
        isPlaying={isPlaying}
        playbackProgress={isPlaying ? playbackProgress : 0}
        onTogglePlay={() => setIsPlaying((p) => !p)}
      />

      {/* Top-Right Options Card */}
      <OptionsPanel
        is3DEnabled={is3DEnabled}
        onToggle3D={() => setIs3DEnabled((v) => !v)}
        activeModes={activeModes}
        onToggleMode={(mode) => {
          setActiveModes((prev) => {
            const next = { ...prev, [mode]: !prev[mode] };
            if (mode === "sensors" && !next.sensors) {
              setSelectedSensorId(null);
            }
            return next;
          });
        }}
        peopleDensityPercent={peopleDensityPercent}
        onPeopleDensityChange={setPeopleDensityPercent}
        totalCount={data?.totalCount ?? 0}
      />

      {/* Bottom-Left Dynamic Legend Card */}
      {(activeModes.sensors || activeModes.heatmap || activeModes.people) && (
        <aside className="pointer-events-auto absolute bottom-4 left-4 z-10 flex flex-col gap-2 rounded-2xl border border-slate-300/90 bg-white/94 px-3.5 py-2.5 shadow-[0_10px_28px_rgba(15,23,42,0.09)] backdrop-blur-md">
          {activeModes.sensors && (
            <div className="flex flex-col gap-1.5 text-xs text-slate-700">
              <div className="flex items-center gap-2.5">
                <div className="flex h-3 w-12 overflow-hidden rounded-sm border border-sky-300">
                  <span className="flex-1 bg-sky-100" />
                  <span className="flex-1 bg-sky-300" />
                  <span className="flex-1 bg-sky-500" />
                  <span className="flex-1 bg-sky-700" />
                </div>
                <span className="font-semibold text-slate-800">
                  Densité par capteur
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border-2 border-sky-600 bg-white">
                  <span className="h-1.5 w-1.5 rounded-full bg-sky-600" />
                </span>
                <span className="font-semibold text-slate-800">
                  Capteurs (cliquer pour détails)
                </span>
              </div>
            </div>
          )}

          {activeModes.heatmap && (
            <div className="flex flex-col gap-1 text-xs text-slate-700">
              <span className="font-semibold text-slate-800">
                Affluence sur les rues (nuances de gris)
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10px] text-slate-500">
                  Calme
                </span>
                <div className="h-2.5 w-28 rounded-full border border-slate-300 bg-gradient-to-r from-zinc-200 via-zinc-500 to-zinc-950" />
                <span className="font-mono text-[10px] font-semibold text-slate-900">
                  Dense
                </span>
              </div>
            </div>
          )}

          {activeModes.people && (
            <div className="flex items-center gap-2.5 text-xs text-slate-700">
              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-teal-600 text-[10px] font-bold text-white">
                •
              </span>
              <span className="font-semibold text-slate-800">
                Piétons animés (
                {peopleDensityPercent === 100 ? "1:1" : `${peopleDensityPercent}%`})
              </span>
            </div>
          )}
        </aside>
      )}

      {/* Bottom-Right: Reset Camera */}
      <div className="pointer-events-none absolute right-14 bottom-4 z-10 flex items-end gap-2">
        <button
          type="button"
          onClick={handleResetView}
          title="Recentrer sur Melbourne CBD"
          className="pointer-events-auto inline-flex items-center gap-1.5 rounded-xl border border-slate-300/90 bg-white/94 px-3 py-2 text-xs font-semibold text-slate-800 shadow-[0_8px_20px_rgba(15,23,42,0.08)] backdrop-blur-md transition hover:border-teal-600 hover:bg-teal-600 hover:text-white cursor-pointer"
        >
          <Compass className="h-3.5 w-3.5" />
          <span>{is3DEnabled ? "Vue CBD 3D" : "Vue CBD 2D"}</span>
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
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-slate-300 bg-white px-6 py-5 shadow-[0_14px_34px_rgba(15,23,42,0.1)]">
          <Loader2 className="h-6 w-6 animate-spin text-teal-600" />
          <div className="text-center">
            <p className="text-xs font-bold tracking-wider text-slate-900 uppercase">
              Melbourne — Maquette 3D
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              Chargement des bâtiments 3D et des capteurs…
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
