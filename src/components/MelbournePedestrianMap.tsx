"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as maplibregl from "maplibre-gl";
import { Compass, Loader2 } from "lucide-react";
import DataControlPanel from "@/components/DataControlPanel";
import OptionsPanel from "@/components/OptionsPanel";
import SolarIndicator from "@/components/SolarIndicator";
import { clampToCity } from "@/lib/city-map-geometry";
import { cityMapStyle, addCityBoundary, switchCityBoundary, showPlanetOverview } from "@/lib/city-map-limits";
import { createCartoonBuildingsLayer } from "@/lib/cartoon-buildings-layer";
import { cachedFetchJson, scheduleIdlePrefetch } from "@/lib/client-api-cache";
import { CITY_ORDER, getCityConfig, resolveCityId, DEFAULT_CITY_ID, type CityId } from "@/lib/cities";
import {
  applyGroundMode,
  applyMapTheme,
  loadSavedGroundMode,
  saveGroundMode,
  type GroundMode,
} from "@/lib/map-style";
import { createPedestrianStickmenLayer } from "@/lib/pedestrian-stickmen-layer";
import {
  getRecommendedStickmanPercent,
  loadSavedQualityMode,
  saveQualityMode,
  type QualityMode,
} from "@/lib/quality-settings";
import { computeSolarPosition } from "@/lib/solar";
import {
  SENSOR_CATEGORIES,
  SENSOR_CATEGORY_ORDER,
  getSensorCategoryMeta,
} from "@/lib/sensor-category";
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
  SensorCategory,
  SensorTraffic,
} from "@/types/pedestrian";

const LOOP_DURATION_MS = 10_000;

function getPlaybackNow(timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return { date: `${part("year")}-${part("month")}-${part("day")}`, hour: Number(part("hour")) };
}

function nextPlaybackDate(date: string, lastDate: string): string | null {
  const next = new Date(`${date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const result = next.toISOString().slice(0, 10);
  return result <= lastDate ? result : null;
}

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
  displayHourFloat: number;
  displayDay: number;
  displayMonth: number;
} {
  const { steps, sensors: sensorMeta } = series;
  const n = steps.length;
  const pos = (progress01 % 1) * n;
  const idxA = Math.floor(pos) % n;
  // Hold the last available hour until the next cycle starts at midnight.
  const idxB = series.mode === "hourly"
    ? Math.min(idxA + 1, n - 1)
    : (idxA + 1) % n;
  const rawFrac = pos - Math.floor(pos);
  const alpha = smoothFade(rawFrac);

  const stepA = steps[idxA];
  const stepB = steps[idxB];
  const hourDiff =
    stepB.hour >= stepA.hour
      ? stepB.hour - stepA.hour
      : stepB.hour + 24 - stepA.hour;
  const displayHourFloat = (stepA.hour + hourDiff * rawFrac) % 24;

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
    displayHourFloat,
    displayDay: stepA.dayOfMonth,
    displayMonth: stepA.monthOfYear ?? 1,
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
    features: sensors.map((s) => {
      const catMeta = getSensorCategoryMeta(s.category);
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
          category: s.category,
          categoryLabel: catMeta.label,
          categoryColor: catMeta.color,
          count: s.count,
          ratio: Math.min(1, s.count / safeMax),
          selected: s.location_id === selectedId ? 1 : 0,
        },
      };
    }),
  };
}

const emptySubscribe = () => () => {};

export default function MelbournePedestrianMap() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const selectedCity = isClient
    ? resolveCityId(searchParams.get("city"))
    : DEFAULT_CITY_ID;
  const cityCfg = getCityConfig(selectedCity);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const initialCityViewRef = useRef(cityCfg.view);
  const cityBoundaryCenterRef = useRef(cityCfg.view.center);
  const initialCityIdRef = useRef<CityId>(selectedCity);
  const cityFocusCenterRef = useRef<[number, number]>(cityCfg.view.center);
  const is3DEnabledRef = useRef<boolean>(true);
  const buildingsLayerRef = useRef<ReturnType<
    typeof createCartoonBuildingsLayer
  > | null>(null);
  const stickmenLayerRef = useRef<ReturnType<
    typeof createPedestrianStickmenLayer
  > | null>(null);
  const calloutMarkersRef = useRef<maplibregl.Marker[]>([]);

  // Temporal / Data controls
  const [hasCityData, setHasCityData] = useState<boolean>(true);
  const [minDate, setMinDate] = useState<string>("2009-05-01");
  const [maxDate, setMaxDate] = useState<string>("2026-12-12");
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>("hourly");
  const [selectedDate, setSelectedDate] = useState<string>("2026-12-12");
  const [selectedMonth, setSelectedMonth] = useState<string>("2026-12");
  const [selectedDay, setSelectedDay] = useState<number>(12);
  const [selectedYear, setSelectedYear] = useState<number>(2026);
  const [selectedMonthNum, setSelectedMonthNum] = useState<number>(12);
  const [hour, setHour] = useState<number>(14);
  const [sunHourFloat, setSunHourFloat] = useState<number>(14);
  const [maxHourForDate, setMaxHourForDate] = useState<number>(23);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [seriesLoading, setSeriesLoading] = useState<boolean>(false);
  const [playbackProgress, setPlaybackProgress] = useState<number>(0);

  // Options controls
  const [is3DEnabled, setIs3DEnabled] = useState<boolean>(true);
  const [groundMode, setGroundMode] = useState<GroundMode>("plan");
  const [qualityMode, setQualityMode] = useState<QualityMode>("auto");
  const [activeModes, setActiveModes] = useState<ActiveModes>({
    sensors: true,
    heatmap: false,
    people: false,
  });
  const [peopleDensityPercent, setPeopleDensityPercent] =
    useState<number>(100);
  const [visibleCategories, setVisibleCategories] = useState<
    Record<SensorCategory, boolean>
  >({
    office: true,
    leisure: true,
    other: true,
  });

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
    is3DEnabledRef.current = is3DEnabled;
  }, [data, activeModes, peopleDensityPercent, isPlaying, is3DEnabled]);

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

  const categoryCounts = useMemo(() => {
    const counts: Record<SensorCategory, number> = {
      office: 0,
      leisure: 0,
      other: 0,
    };
    if (!data) return counts;
    for (const s of data.sensors) {
      counts[s.category ?? "other"] += 1;
    }
    return counts;
  }, [data]);

  const clampedDay = Math.min(selectedDay, maxDayInMonth);
  const activeDate =
    playbackMode === "hourly"
      ? selectedDate
      : `${selectedMonth}-${String(clampedDay).padStart(2, "0")}`;

  const minYearBound = Number(minDate.slice(0, 4)) || 2009;
  const minMonthBound = Number(minDate.slice(5, 7)) || 5;
  const maxYearBound = Number(maxDate.slice(0, 4)) || 2026;
  const maxMonthBound = Number(maxDate.slice(5, 7)) || 12;
  const minMonthInYear = selectedYear === minYearBound ? minMonthBound : 1;
  const maxMonthInYear = selectedYear === maxYearBound ? maxMonthBound : 12;
  const clampedMonthNum = Math.max(
    minMonthInYear,
    Math.min(maxMonthInYear, selectedMonthNum)
  );
  const activeYearMonth = `${selectedYear}-${String(clampedMonthNum).padStart(2, "0")}`;

  // Fetch DB min/max date bounds + active day/sensor focus whenever selectedCity changes
  useEffect(() => {
    seriesCacheRef.current = null;
    const controller = new AbortController();
    cachedFetchJson<PedestrianMetaResponse>(
      `/api/pedestrians/meta?city=${encodeURIComponent(selectedCity)}`,
      { signal: controller.signal }
    )
      .then((meta) => {
        if (!meta) return;
        const targetDate = meta.defaultDate ?? meta.maxDate;
        const targetHour =
          typeof meta.defaultHour === "number" ? meta.defaultHour : 14;
        setHasCityData(meta.hasData !== false);
        setMinDate(meta.minDate);
        setMaxDate(meta.maxDate);
        setSelectedDate(targetDate);
        setSelectedMonth(targetDate.slice(0, 7));
        const d = Number(targetDate.slice(8, 10));
        if (Number.isFinite(d)) setSelectedDay(d);
        const y = Number(targetDate.slice(0, 4));
        const m = Number(targetDate.slice(5, 7));
        if (Number.isFinite(y)) setSelectedYear(y);
        if (Number.isFinite(m)) setSelectedMonthNum(m);
        setHour(targetHour);
        setSunHourFloat(targetHour);

        const targetCenter: [number, number] = meta.focusSensor
          ? [meta.focusSensor.lon, meta.focusSensor.lat]
          : cityCfg.view.center;
        cityFocusCenterRef.current = targetCenter;

        buildingsLayerRef.current?.setOrigin(targetCenter);
        stickmenLayerRef.current?.setOrigin(targetCenter);
        stickmenLayerRef.current?.setSidewalkSide(
          selectedCity === "melbourne" ? "left" : "right"
        );
        if (mapRef.current) {
          mapRef.current.flyTo({
            center: targetCenter,
            zoom: cityCfg.view.zoom,
            pitch: is3DEnabledRef.current ? cityCfg.view.pitch : 0,
            bearing: cityCfg.view.bearing,
            duration: 950,
          });
        }
      })
      .catch(() => {
        // Ignore abort / fallback to defaults
      });
    return () => controller.abort();
  }, [selectedCity, cityCfg.view.bearing, cityCfg.view.center, cityCfg.view.pitch, cityCfg.view.zoom]);

  // Fetch pedestrian data for activeDate/activeYearMonth + hour (skipped while 10s series playback is running)
  useEffect(() => {
    if (isPlaying) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const url =
          playbackMode === "yearly"
            ? `/api/pedestrians?city=${encodeURIComponent(selectedCity)}&month=${encodeURIComponent(activeYearMonth)}&hour=${hour}`
            : `/api/pedestrians?city=${encodeURIComponent(selectedCity)}&date=${encodeURIComponent(activeDate)}&hour=${hour}`;
        const json = await cachedFetchJson<PedestrianMapResponse>(url, {
          signal: controller.signal,
        });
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
  }, [selectedCity, playbackMode, activeDate, activeYearMonth, hour, isPlaying]);

  // Idle background preloading: adjacent hours, other cities' metadata, and z14 tiles
  useEffect(() => {
    if (!mapReady || !initialDataLoaded || isPlaying) return;
    const prevHour = (hour + 23) % 24;
    const nextHour = (hour + 1) % 24;
    const base =
      playbackMode === "yearly"
        ? `/api/pedestrians?city=${encodeURIComponent(selectedCity)}&month=${encodeURIComponent(activeYearMonth)}`
        : `/api/pedestrians?city=${encodeURIComponent(selectedCity)}&date=${encodeURIComponent(activeDate)}`;
    const urls = [
      `${base}&hour=${nextHour}`,
      `${base}&hour=${prevHour}`,
      ...CITY_ORDER.filter((c) => c !== selectedCity).map(
        (c) => `/api/pedestrians/meta?city=${encodeURIComponent(c)}`
      ),
    ];
    buildingsLayerRef.current?.preloadCityTiles(cityFocusCenterRef.current);
    return scheduleIdlePrefetch(urls);
  }, [mapReady, initialDataLoaded, isPlaying, selectedCity, playbackMode, activeDate, activeYearMonth, hour]);

  // Hourly playback updates hour itself; only the other modes use it as input.
  const seriesHour = playbackMode === "hourly" ? null : hour;

  // Smooth 10-second loop playback with cross-fade interpolation between states
  useEffect(() => {
    if (!isPlaying) return;

    const seriesKey =
      playbackMode === "hourly"
        ? `${selectedCity}_hourly_${selectedDate}`
        : playbackMode === "daily"
          ? `${selectedCity}_daily_${selectedMonth}_${hour}`
          : `${selectedCity}_yearly_${selectedYear}_${hour}`;

    let cancelled = false;
    let rafId = 0;

    const advanceDay = () => {
      const current = getPlaybackNow(cityCfg.timeZone);
      const next = nextPlaybackDate(selectedDate, current.date < maxDate ? current.date : maxDate);
      if (next) {
        setSelectedDate(next);
        setHour(0);
        setSunHourFloat(0);
        setPlaybackProgress(0);
      } else {
        setIsPlaying(false);
      }
    };

    const startLoop = (
      series: PedestrianSeriesResponse,
      peak: PedestrianMapResponse
    ) => {
      if (cancelled) return;
      if (playbackMode === "hourly") {
        const current = getPlaybackNow(cityCfg.timeZone);
        series = { ...series, steps: series.steps.filter((step) =>
          step.date < current.date || (step.date === current.date && step.hour <= current.hour)
        ) };
        if (series.steps.length === 0) {
          advanceDay();
          return;
        }
        setMaxHourForDate(series.steps[series.steps.length - 1].hour);
      }
      if (series.steps.length === 0) return;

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

      // Hourly playback always starts at midnight; other modes keep their position.
      const startIndex = series.steps.findIndex((st) =>
        playbackMode === "hourly"
          ? st.hour === 0
          : playbackMode === "daily"
            ? st.dayOfMonth === clampedDay
            : st.monthOfYear === clampedMonthNum
      );
      const initialOffsetMs =
        startIndex >= 0
          ? (startIndex / series.steps.length) * LOOP_DURATION_MS
          : 0;

      const startTime = performance.now() - initialOffsetMs;
      let lastUpdateMs = -Infinity;

      const tick = (now: number) => {
        if (cancelled) return;
        const finishedDay = playbackMode === "hourly" && now - startTime >= LOOP_DURATION_MS;
        const elapsed = finishedDay ? LOOP_DURATION_MS - 0.001 : (now - startTime) % LOOP_DURATION_MS;
        const progress = elapsed / LOOP_DURATION_MS;

        if (finishedDay || now - lastUpdateMs >= 65) {
          lastUpdateMs = now;
          const frame = interpolateSeriesFrame(series, progress);
          setData(frame.response);
          setPlaybackProgress(progress);

          if (playbackMode === "hourly") {
            setHour(frame.displayHour);
            setSunHourFloat(frame.displayHourFloat);
          } else if (playbackMode === "daily") {
            setSelectedDay(frame.displayDay);
            setSunHourFloat(hour);
          } else {
            setSelectedMonthNum(frame.displayMonth);
            setSunHourFloat(hour);
          }

          if (stickmenLayerRef.current && activeModesRef.current.people) {
            stickmenLayerRef.current.setLiveCount(
              frame.response.totalCount,
              peopleDensityRef.current / 100
            );
          }
        }

        if (finishedDay) {
          advanceDay();
          return;
        }
        rafId = requestAnimationFrame(tick);
      };

      tick(startTime + initialOffsetMs);
    };

    const cached = seriesCacheRef.current;
    if (cached && cached.key === seriesKey) {
      startLoop(cached.data, cached.peak);
    } else {
      const controller = new AbortController();
      const url =
        playbackMode === "hourly"
          ? `/api/pedestrians/series?city=${encodeURIComponent(selectedCity)}&mode=hourly&date=${encodeURIComponent(
              selectedDate
            )}`
          : playbackMode === "daily"
            ? `/api/pedestrians/series?city=${encodeURIComponent(selectedCity)}&mode=daily&month=${encodeURIComponent(
                selectedMonth
              )}&hour=${hour}`
            : `/api/pedestrians/series?city=${encodeURIComponent(selectedCity)}&mode=yearly&year=${selectedYear}&hour=${hour}`;

      Promise.resolve()
        .then(() => {
          if (!cancelled) setSeriesLoading(true);
          return cachedFetchJson<PedestrianSeriesResponse>(url, {
            signal: controller.signal,
          });
        })
        .then((series) => {
          if (cancelled) return;
          setSeriesLoading(false);
          if (series.steps.length === 0) {
            if (playbackMode === "hourly") advanceDay();
            else setIsPlaying(false);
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
  }, [isPlaying, selectedCity, playbackMode, selectedDate, selectedMonth, selectedYear, seriesHour, maxDate, cityCfg.timeZone]);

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

    const initialView = initialCityViewRef.current;
    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: cityMapStyle(initialView.center),
      renderWorldCopies: false,
      transformCameraUpdate: ({ center }) => ({
        center: maplibregl.LngLat.convert(clampToCity(cityBoundaryCenterRef.current, [center.lng, center.lat])),
      }),
      center: initialView.center,
      zoom: initialView.zoom,
      pitch: initialView.pitch,
      bearing: initialView.bearing,
      maxPitch: 60,
      minZoom: 9.5,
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
              "#fde68a",
              0.35,
              "#fb923c",
              0.7,
              "#ea580c",
              1,
              "#b91c1c",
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
              0.2,
              0.5,
              0.46,
              1,
              0.68,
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
              "#fef08a",
              0.35,
              "#f97316",
              0.7,
              "#dc2626",
              1,
              "#991b1b",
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
      const buildingsLayer = createCartoonBuildingsLayer(initialView.center);
      buildingsLayerRef.current = buildingsLayer;
      map.addLayer(buildingsLayer);

      // 3D animated walking pedestrians layer (after buildings so depth buffer occludes behind buildings)
      const stickmenLayer = createPedestrianStickmenLayer(initialView.center);
      stickmenLayer.setSidewalkSide(
        initialCityIdRef.current === "melbourne" ? "left" : "right"
      );
      stickmenLayerRef.current = stickmenLayer;
      map.addLayer(stickmenLayer);

      const savedQuality = loadSavedQualityMode();
      setQualityMode(savedQuality);
      setPeopleDensityPercent(getRecommendedStickmanPercent(savedQuality));
      buildingsLayer.setQualityMode(savedQuality);
      stickmenLayer.setQualityMode(savedQuality);

      const savedGround = loadSavedGroundMode();
      setGroundMode(savedGround);
      applyGroundMode(map, savedGround, solarPosition);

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
          "circle-color": ["get", "categoryColor"],
          "circle-blur": 0.85,
          "circle-opacity": [
            "interpolate",
            ["linear"],
            ["get", "ratio"],
            0,
            0.08,
            0.5,
            0.18,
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
            ["get", "categoryColor"],
            "#ffffff",
          ],
          "circle-stroke-color": [
            "case",
            ["==", ["get", "selected"], 1],
            "#09090b",
            ["get", "categoryColor"],
          ],
          "circle-stroke-width": [
            "case",
            ["==", ["get", "selected"], 1],
            3,
            2.4,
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
            ["get", "categoryColor"],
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

      addCityBoundary(map, initialView.center);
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

  // Compute real astronomical solar position for active city, date, and hour
  const effectiveSunHour =
    isPlaying && playbackMode === "hourly" ? sunHourFloat : hour;
  const effectiveSunDate =
    playbackMode === "yearly" ? `${activeYearMonth}-15` : activeDate;

  const solarPosition = useMemo(
    () =>
      computeSolarPosition({
        date: effectiveSunDate,
        hour: effectiveSunHour,
        lat: cityCfg.view.center[1],
        lon: cityCfg.view.center[0],
        timeZone: cityCfg.timeZone,
      }),
    [effectiveSunDate, effectiveSunHour, cityCfg.view.center, cityCfg.timeZone]
  );

  // Sync 3D sun orb, dynamic building lighting/shadows, continuous basemap theme, and sky atmosphere
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const syncAtmosphere = () => {
      // React readiness can outlive a map instance during Fast Refresh.
      // Wait for this instance's style, and retry once pending sources settle.
      if (mapRef.current !== map || !map.isStyleLoaded()) return;
      map.off("idle", syncAtmosphere);

      const isNight = solarPosition.phase === "night";
      applyMapTheme(map, solarPosition);
      applyGroundMode(map, groundMode, solarPosition);

      if (buildingsLayerRef.current) {
        buildingsLayerRef.current.setSunState(is3DEnabled ? solarPosition : null);
      }

      if (stickmenLayerRef.current) {
        stickmenLayerRef.current.setSunState(solarPosition);
      }

      if (typeof map.setSky === "function") {
        if (is3DEnabled) {
          map.setSky({
            "sky-color": solarPosition.skyColorHex,
            "horizon-color": solarPosition.horizonColorHex,
            "fog-color": solarPosition.fogColorHex,
            "sky-horizon-blend": 0.85,
          });
        } else {
          map.setSky({
            "sky-color": isNight ? "#090d16" : "#f3f1eb",
            "horizon-color": isNight ? "#0f172a" : "#f3f1eb",
            "fog-color": isNight ? "#090d16" : "#f3f1eb",
            "sky-horizon-blend": 0.5,
          });
        }
      }
      map.triggerRepaint();
    };

    map.on("idle", syncAtmosphere);
    syncAtmosphere();

    return () => {
      map.off("idle", syncAtmosphere);
    };
  }, [mapReady, is3DEnabled, solarPosition, groundMode]);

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
      pitch: is3DEnabled ? cityCfg.view.pitch : 0,
      duration: 500,
    });
  }, [is3DEnabled, mapReady, cityCfg.view.pitch]);

  // Keep prevCityRef synchronized when switching cities
  const prevCityRef = useRef<CityId>(selectedCity);
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    if (prevCityRef.current === selectedCity) return;
    prevCityRef.current = selectedCity;
    cityBoundaryCenterRef.current = cityCfg.view.center;
    switchCityBoundary(mapRef.current, cityCfg.view.center);
    buildingsLayerRef.current?.setCoverageCenter(cityCfg.view.center);
    cityFocusCenterRef.current = cityCfg.view.center;

    buildingsLayerRef.current?.setOrigin(cityCfg.view.center);
    stickmenLayerRef.current?.setOrigin(cityCfg.view.center);
    stickmenLayerRef.current?.setSidewalkSide(
      selectedCity === "melbourne" ? "left" : "right"
    );

    mapRef.current.jumpTo({
      center: cityCfg.view.center,
      zoom: cityCfg.view.zoom,
      pitch: is3DEnabled ? cityCfg.view.pitch : 0,
      bearing: cityCfg.view.bearing,
    });
  }, [selectedCity, cityCfg, mapReady, is3DEnabled]);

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

    const visibleSensors = data.sensors.filter(
      (s) => visibleCategories[s.category ?? "other"]
    );

    const sensorSource = map.getSource("pedestrian-sensors") as
      | maplibregl.GeoJSONSource
      | undefined;
    if (sensorSource) {
      sensorSource.setData(
        toGeoJson(visibleSensors, data.maxSensorCount, selectedSensorId)
      );
    }

    const selected =
      showSensors && selectedSensorId !== null
        ? visibleSensors.find((s) => s.location_id === selectedSensorId) ?? null
        : null;

    if (selected) {
      const catMeta = getSensorCategoryMeta(selected.category);

      const card = document.createElement("div");
      card.style.zIndex = "20";
      card.className =
        "w-[258px] rounded-xl border-2 border-zinc-900/85 bg-white/95 p-3 text-left shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md";

      const header = document.createElement("div");
      header.className = "flex items-start justify-between gap-2";

      const titleWrap = document.createElement("div");
      titleWrap.className = "min-w-0";

      const topRow = document.createElement("div");
      topRow.className = "mb-1 flex flex-wrap items-center gap-1.5";

      const meta = document.createElement("span");
      meta.className =
        "font-mono text-[10px] uppercase tracking-wider text-zinc-500";
      meta.textContent = `#${selected.location_id} · ${selected.sensor_name}`;

      const catBadge = document.createElement("span");
      catBadge.className = `inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${catMeta.badgeClass}`;
      const catDot = document.createElement("span");
      catDot.className = `h-1.5 w-1.5 rounded-full ${catMeta.dotClass}`;
      const catLabel = document.createElement("span");
      catLabel.textContent = catMeta.label;
      catBadge.appendChild(catDot);
      catBadge.appendChild(catLabel);

      topRow.appendChild(meta);
      topRow.appendChild(catBadge);

      const title = document.createElement("div");
      title.className = "text-xs font-bold text-zinc-900 leading-snug";
      title.textContent = selected.sensor_description;

      titleWrap.appendChild(topRow);
      titleWrap.appendChild(title);

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.ariaLabel = "Fermer";
      closeBtn.className =
        "rounded-md px-1.5 py-0.5 text-xs font-bold text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer";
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
        "mt-2 flex items-baseline justify-between gap-2 border-t border-zinc-200 pt-2";

      const countWrap = document.createElement("div");
      const countNum = document.createElement("span");
      countNum.className = "font-mono text-base font-bold text-zinc-900";
      countNum.textContent = formatNumber(selected.count);
      const countUnit = document.createElement("span");
      countUnit.className = "ml-1 text-[11px] text-zinc-500";
      countUnit.textContent = "piétons/h";
      countWrap.appendChild(countNum);
      countWrap.appendChild(countUnit);
      metricRow.appendChild(countWrap);

      if (selected.deltaPercent !== null) {
        const isPos = selected.deltaPercent >= 0;
        const badge = document.createElement("span");
        badge.className = `rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
          isPos
            ? "bg-zinc-900 text-white"
            : "bg-zinc-100 text-zinc-700 border border-zinc-300"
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
          "flex justify-between text-[10px] text-zinc-500 font-medium";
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
          "flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-200";
        const barFill = document.createElement("div");
        barFill.className = "bg-zinc-900";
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
    visibleCategories,
    peopleDensityPercent,
    syncStreetVisuals,
  ]);

  const handleCityChange = useCallback(
    (nextCity: CityId) => {
      if (nextCity === selectedCity) return;
      setIsPlaying(false);
      setSelectedSensorId(null);
      seriesCacheRef.current = null;
      setData(null);
      const params = new URLSearchParams(searchParams.toString());
      if (nextCity === "melbourne") params.delete("city");
      else params.set("city", nextCity);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [selectedCity, searchParams, pathname, router]
  );

  const handleResetView = useCallback(() => {
    mapRef.current?.flyTo({
      center: cityFocusCenterRef.current,
      zoom: cityCfg.view.zoom,
      pitch: is3DEnabled ? cityCfg.view.pitch : 0,
      bearing: cityCfg.view.bearing,
      duration: 750,
    });
  }, [is3DEnabled, cityCfg]);

  const handleMonthChange = useCallback(
    (nextMonth: string) => {
      setIsPlaying(false);
      setSelectedMonth(nextMonth);
      const nextMaxDay = getMaxDayInMonth(nextMonth, maxDate);
      setSelectedDay((prev) => Math.min(prev, nextMaxDay));
    },
    [maxDate]
  );

  const handleYearChange = useCallback(
    (nextYear: number) => {
      setIsPlaying(false);
      setSelectedYear(nextYear);
      const nextMinM = nextYear === minYearBound ? minMonthBound : 1;
      const nextMaxM = nextYear === maxYearBound ? maxMonthBound : 12;
      setSelectedMonthNum((prev) =>
        Math.max(nextMinM, Math.min(nextMaxM, prev))
      );
    },
    [minYearBound, minMonthBound, maxYearBound, maxMonthBound]
  );

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#f4f4f5] select-none">
      {/* 3D Map Canvas */}
      <div ref={mapContainerRef} className="h-full w-full" />


      {/* Top-Left Data & Playback Control Card */}
      <DataControlPanel
        selectedCity={selectedCity}
        onCityChange={handleCityChange}
        hasCityData={hasCityData}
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
          const y = Number(date.slice(0, 4));
          const m = Number(date.slice(5, 7));
          if (Number.isFinite(y)) setSelectedYear(y);
          if (Number.isFinite(m)) setSelectedMonthNum(m);
        }}
        selectedMonth={selectedMonth}
        onMonthChange={handleMonthChange}
        selectedDay={clampedDay}
        maxDayInMonth={maxDayInMonth}
        onDayChange={(day) => {
          setIsPlaying(false);
          setSelectedDay(day);
        }}
        selectedYear={selectedYear}
        onYearChange={handleYearChange}
        selectedMonthNum={clampedMonthNum}
        minMonthInYear={minMonthInYear}
        maxMonthInYear={maxMonthInYear}
        onMonthNumChange={(m) => {
          setIsPlaying(false);
          setSelectedMonthNum(m);
        }}
        hour={hour}
        maxHour={playbackMode === "hourly" ? maxHourForDate : 23}
        onHourChange={(h) => {
          setIsPlaying(false);
          setHour(h);
          setSunHourFloat(h);
        }}
        isPlaying={isPlaying}
        playbackProgress={isPlaying ? playbackProgress : 0}
        onTogglePlay={() => setIsPlaying((p) => !p)}
        hourlyProfile={data?.hourlyProfile}
        solar={solarPosition}
      />

      {/* Top-Right Options Card */}
      <OptionsPanel
        is3DEnabled={is3DEnabled}
        onToggle3D={() => setIs3DEnabled((v) => !v)}
        groundMode={groundMode}
        onGroundModeChange={(nextGround) => {
          setGroundMode(nextGround);
          saveGroundMode(nextGround);
          if (mapRef.current && mapRef.current.isStyleLoaded()) {
            applyGroundMode(mapRef.current, nextGround, solarPosition);
          }
        }}
        qualityMode={qualityMode}
        onQualityModeChange={(nextMode) => {
          setQualityMode(nextMode);
          saveQualityMode(nextMode);
          setPeopleDensityPercent(getRecommendedStickmanPercent(nextMode));
          buildingsLayerRef.current?.setQualityMode(nextMode);
          stickmenLayerRef.current?.setQualityMode(nextMode);
        }}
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
        <aside data-onboarding="sensor-legend" className="pointer-events-auto absolute bottom-4 left-4 z-10 flex flex-col gap-2 rounded-xl border-2 border-zinc-900/85 bg-white/95 px-3.5 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md">
          <div className="text-[10px] text-slate-700">
            <p className="font-semibold">{cityCfg.name} · rayon de 10 km</p>
            <button type="button" className="pointer-events-auto my-1 rounded border border-sky-200 bg-sky-50 px-2 py-1 font-semibold text-sky-800 hover:bg-sky-100" onClick={() => showPlanetOverview(mapRef.current, cityCfg.view.center, cityCfg.view.bearing)}>
              Vue planète
            </button>

            <p><span className="mr-1 text-sky-500">━</span> Bord du fragment · espace au-delà</p>
          </div>
          {activeModes.sensors && (
            <div className="flex flex-col gap-1.5 text-xs text-zinc-700">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                  Capteurs par typologie
                </span>
                <span className="text-[10px] text-zinc-400">
                  cliquer pour filtrer
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SENSOR_CATEGORY_ORDER.map((catId) => {
                  const meta = SENSOR_CATEGORIES[catId];
                  const isVisible = visibleCategories[catId];
                  const count = categoryCounts[catId];
                  return (
                    <button
                      key={catId}
                      type="button"
                      title={meta.description}
                      onClick={() => {
                        setVisibleCategories((prev) => {
                          const next = { ...prev, [catId]: !prev[catId] };
                          if (
                            selectedSensorId !== null &&
                            !next[catId] &&
                            data?.sensors.find(
                              (s) => s.location_id === selectedSensorId
                            )?.category === catId
                          ) {
                            setSelectedSensorId(null);
                          }
                          return next;
                        });
                      }}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                        isVisible
                          ? meta.badgeClass
                          : "border-zinc-200 bg-zinc-50 text-zinc-400 line-through opacity-60"
                      }`}
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          isVisible ? meta.dotClass : "bg-zinc-300"
                        }`}
                      />
                      <span>{meta.label}</span>
                      <span className="font-mono text-[10px] opacity-75">
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activeModes.heatmap && (
            <div className="flex flex-col gap-1 text-xs text-zinc-700">
              <span className="font-semibold text-zinc-900">
                Flux thermique sur les axes
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10px] text-zinc-500">
                  Calme
                </span>
                <div
                  className="h-2.5 w-28 rounded-full border border-zinc-300"
                  style={{
                    background:
                      "linear-gradient(90deg, #fef08a 0%, #f97316 48%, #dc2626 80%, #991b1b 100%)",
                  }}
                />
                <span className="font-mono text-[10px] font-semibold text-zinc-900">
                  Dense
                </span>
              </div>
            </div>
          )}

          {activeModes.people && (
            <div className="flex items-center gap-2.5 text-xs text-zinc-700">
              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-zinc-900 text-[10px] font-bold text-white">
                •
              </span>
              <span className="font-semibold text-zinc-900">
                Piétons 3D sur trottoirs (
                {peopleDensityPercent === 100 ? "1:1" : `${peopleDensityPercent}%`})
              </span>
            </div>
          )}
        </aside>

      {/* Bottom-Right: Solar Position HUD (3D) + Reset Camera */}
      <div className="pointer-events-none absolute right-14 bottom-4 z-10 flex flex-col items-end gap-2">
        {isClient && is3DEnabled && <SolarIndicator solar={solarPosition} />}
        <button
          type="button"
          data-onboarding="map-camera"
          onClick={handleResetView}
          title={cityCfg.resetTitle}
          className="pointer-events-auto inline-flex items-center gap-1.5 rounded-xl border-2 border-zinc-900/85 bg-white/95 px-3 py-2 text-xs font-semibold text-zinc-900 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md transition hover:bg-zinc-900 hover:text-white cursor-pointer"
        >
          <Compass className="h-3.5 w-3.5" />
          <span>{is3DEnabled ? cityCfg.viewLabel3D : cityCfg.viewLabel2D}</span>
        </button>
      </div>

      {error && (
        <div className="pointer-events-auto absolute bottom-16 left-1/2 z-20 -translate-x-1/2 rounded-xl border-2 border-zinc-900 bg-white/95 px-3.5 py-2 text-xs font-medium text-red-700 shadow-[0_8px_24px_rgba(0,0,0,0.08)]">
          {error}
        </div>
      )}

      {/* Subtle initial loading overlay until first 3D + DB render */}
      <div
        aria-hidden={!showInitialOverlay}
        className={`absolute inset-0 z-30 flex items-center justify-center bg-[#f4f4f5]/95 backdrop-blur-sm transition-opacity duration-500 ${
          showInitialOverlay
            ? "opacity-100 pointer-events-auto"
            : "opacity-0 pointer-events-none"
        }`}
      >
        <div className="flex flex-col items-center gap-3 rounded-xl border-2 border-zinc-900/85 bg-white px-6 py-5 shadow-[0_8px_24px_rgba(0,0,0,0.08)]">
          <Loader2 className="h-6 w-6 animate-spin text-zinc-900" />
          <div className="text-center">
            <p className="text-xs font-bold tracking-wider text-zinc-900 uppercase">
              {cityCfg.name} — Maquette 3D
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
