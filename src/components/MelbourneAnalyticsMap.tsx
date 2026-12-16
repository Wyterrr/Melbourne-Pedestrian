"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as maplibregl from "maplibre-gl";
import {
  ArrowLeft,
  ArrowLeftRight,
  Building2,
  Calendar,
  Compass,
  Eye,
  EyeOff,
  Loader2,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import CitySwitcher from "@/components/CitySwitcher";
import { clampToCity } from "@/lib/city-map-geometry";
import { cityMapStyle, addCityBoundary, switchCityBoundary, showPlanetOverview } from "@/lib/city-map-limits";
import { createCartoonBuildingsLayer } from "@/lib/cartoon-buildings-layer";
import { getCityConfig, resolveCityId, DEFAULT_CITY_ID, type CityId } from "@/lib/cities";
import { getSensorCategoryMeta } from "@/lib/sensor-category";
import { computeSolarPosition } from "@/lib/solar";
import type {
  AnalyticsMapResponse,
  AnalyticsMode,
  AnalyticsSensorPoint,
  HeatmapCell,
  NetworkYearPoint,
  SensorDetailAnalyticsResponse,
  SensorYearlyPoint,
} from "@/types/analytics";

const MODE_OPTIONS: {
  id: AnalyticsMode;
  label: string;
  shortDesc: string;
}[] = [
  {
    id: "timeline",
    label: "Intensité 09–26",
    shortDesc: "Heatmap de fréquentation horaire par année",
  },
  {
    id: "recovery",
    label: "Évolution vs 2019",
    shortDesc: "Zones en hausse vs en retrait depuis 2019",
  },
  {
    id: "profile",
    label: "Semaine / WE",
    shortDesc: "Zones de bureaux (semaine) vs loisirs (WE)",
  },
  {
    id: "direction",
    label: "Flux Direction",
    shortDesc: "Sens dominant (Dir. 1 vs Dir. 2) par heure",
  },
  {
    id: "nightlife",
    label: "Vie nocturne",
    shortDesc: "Zones animées 20h–02h vs moyenne diurne",
  },
  {
    id: "commute",
    label: "Midi / Soir",
    shortDesc: "Pause déjeuner (12h–14h) vs sorties (17h–19h)",
  },
];

const DAY_LABELS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString("fr-FR");
}

function formatHour(h: number): string {
  return `${String(h).padStart(2, "0")}:00`;
}

function formatFrenchDate(isoDate: string | null): string {
  if (!isoDate) return "—";
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const date = new Date(
    Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
  );
  if (Number.isNaN(date.getTime())) return isoDate;
  return date.toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function getBadgeColor(
  mode: AnalyticsMode,
  value: number | null,
  hasData: boolean
): string {
  if (!hasData || value === null) return "#94a3b8";

  if (mode === "timeline") {
    if (value >= 20) return "#dc2626";
    if (value >= 0) return "#ea580c";
    if (value > -20) return "#0284c7";
    return "#1d4ed8";
  }

  if (mode === "recovery") {
    if (value >= 15) return "#047857";
    if (value >= 0) return "#10b981";
    if (value > -15) return "#f97316";
    return "#dc2626";
  }

  if (mode === "profile") {
    if (value <= -20) return "#1d4ed8";
    if (value < 0) return "#3b82f6";
    if (value < 20) return "#8b5cf6";
    return "#6d28d9";
  }

  if (mode === "nightlife") {
    if (value >= 25) return "#86198f";
    if (value >= 0) return "#c026d3";
    if (value > -25) return "#0284c7";
    return "#075985";
  }

  if (mode === "commute") {
    if (value >= 15) return "#b45309";
    if (value >= 0) return "#d97706";
    if (value > -15) return "#4f46e5";
    return "#3730a3";
  }

  if (value >= 12) return "#0f766e";
  if (value >= 0) return "#14b8a6";
  if (value > -12) return "#f43f5e";
  return "#be123c";
}

function getHeatmapColorExpression(
  mode: AnalyticsMode,
  layer: "primary" | "secondary"
): maplibregl.ExpressionSpecification {
  if (mode === "timeline") {
    return [
      "interpolate",
      ["linear"],
      ["heatmap-density"],
      0,
      "rgba(56, 189, 248, 0)",
      0.16,
      "rgba(56, 189, 248, 0.55)",
      0.38,
      "rgba(250, 204, 21, 0.78)",
      0.62,
      "rgba(249, 115, 22, 0.88)",
      0.84,
      "rgba(220, 38, 38, 0.94)",
      1,
      "rgba(127, 29, 29, 0.98)",
    ];
  }

  if (mode === "recovery") {
    if (layer === "primary") {
      return [
        "interpolate",
        ["linear"],
        ["heatmap-density"],
        0,
        "rgba(16, 185, 129, 0)",
        0.25,
        "rgba(110, 231, 183, 0.58)",
        0.55,
        "rgba(16, 185, 129, 0.82)",
        0.85,
        "rgba(4, 120, 87, 0.94)",
        1,
        "rgba(6, 78, 59, 0.98)",
      ];
    }
    return [
      "interpolate",
      ["linear"],
      ["heatmap-density"],
      0,
      "rgba(239, 68, 68, 0)",
      0.25,
      "rgba(253, 186, 116, 0.58)",
      0.55,
      "rgba(249, 115, 22, 0.82)",
      0.85,
      "rgba(220, 38, 38, 0.94)",
      1,
      "rgba(153, 27, 27, 0.98)",
    ];
  }

  if (mode === "profile") {
    if (layer === "primary") {
      return [
        "interpolate",
        ["linear"],
        ["heatmap-density"],
        0,
        "rgba(124, 58, 237, 0)",
        0.25,
        "rgba(196, 181, 253, 0.58)",
        0.55,
        "rgba(139, 92, 246, 0.82)",
        0.85,
        "rgba(109, 40, 217, 0.94)",
        1,
        "rgba(76, 29, 149, 0.98)",
      ];
    }
    return [
      "interpolate",
      ["linear"],
      ["heatmap-density"],
      0,
      "rgba(37, 99, 235, 0)",
      0.25,
      "rgba(147, 197, 253, 0.58)",
      0.55,
      "rgba(59, 130, 246, 0.82)",
      0.85,
      "rgba(29, 78, 216, 0.94)",
      1,
      "rgba(30, 58, 138, 0.98)",
    ];
  }

  if (mode === "nightlife") {
    if (layer === "primary") {
      return [
        "interpolate",
        ["linear"],
        ["heatmap-density"],
        0,
        "rgba(192, 38, 211, 0)",
        0.25,
        "rgba(240, 171, 252, 0.6)",
        0.55,
        "rgba(217, 70, 239, 0.84)",
        0.85,
        "rgba(162, 28, 175, 0.94)",
        1,
        "rgba(112, 26, 117, 0.98)",
      ];
    }
    return [
      "interpolate",
      ["linear"],
      ["heatmap-density"],
      0,
      "rgba(2, 132, 199, 0)",
      0.25,
      "rgba(125, 211, 252, 0.58)",
      0.55,
      "rgba(14, 165, 233, 0.82)",
      0.85,
      "rgba(3, 105, 161, 0.94)",
      1,
      "rgba(12, 74, 110, 0.98)",
    ];
  }

  if (mode === "commute") {
    if (layer === "primary") {
      return [
        "interpolate",
        ["linear"],
        ["heatmap-density"],
        0,
        "rgba(217, 119, 6, 0)",
        0.25,
        "rgba(252, 211, 77, 0.6)",
        0.55,
        "rgba(245, 158, 11, 0.84)",
        0.85,
        "rgba(180, 83, 9, 0.94)",
        1,
        "rgba(120, 53, 15, 0.98)",
      ];
    }
    return [
      "interpolate",
      ["linear"],
      ["heatmap-density"],
      0,
      "rgba(79, 70, 229, 0)",
      0.25,
      "rgba(165, 180, 252, 0.58)",
      0.55,
      "rgba(99, 102, 241, 0.82)",
      0.85,
      "rgba(67, 56, 202, 0.94)",
      1,
      "rgba(49, 46, 129, 0.98)",
    ];
  }

  // direction
  if (layer === "primary") {
    return [
      "interpolate",
      ["linear"],
      ["heatmap-density"],
      0,
      "rgba(13, 148, 136, 0)",
      0.25,
      "rgba(153, 246, 228, 0.58)",
      0.55,
      "rgba(20, 184, 166, 0.82)",
      0.85,
      "rgba(15, 118, 110, 0.94)",
      1,
      "rgba(17, 94, 89, 0.98)",
    ];
  }
  return [
    "interpolate",
    ["linear"],
    ["heatmap-density"],
    0,
    "rgba(225, 29, 72, 0)",
    0.25,
    "rgba(253, 164, 175, 0.58)",
    0.55,
    "rgba(244, 63, 94, 0.82)",
    0.85,
    "rgba(225, 29, 72, 0.94)",
    1,
    "rgba(159, 18, 57, 0.98)",
  ];
}

function buildHeatmapSources(
  sensors: AnalyticsSensorPoint[],
  mode: AnalyticsMode,
  selectedId: number | null
): {
  primary: GeoJSON.FeatureCollection;
  secondary: GeoJSON.FeatureCollection;
  pins: GeoJSON.FeatureCollection;
} {
  const maxVolume = Math.max(1, ...sensors.map((s) => s.volumeAvg));
  const primaryFeatures: GeoJSON.Feature[] = [];
  const secondaryFeatures: GeoJSON.Feature[] = [];
  const pinFeatures: GeoJSON.Feature[] = [];

  for (const s of sensors) {
    pinFeatures.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [s.lon, s.lat] },
      properties: {
        location_id: s.location_id,
        sensor_name: s.sensor_name,
        sensor_description: s.sensor_description,
        metricLabel: s.metricLabel,
        volumeAvg: Math.round(s.volumeAvg),
        hasData: s.hasData ? 1 : 0,
        selected: s.location_id === selectedId ? 1 : 0,
        pinColor: getBadgeColor(mode, s.metricValue, s.hasData),
      },
    });

    if (!s.hasData || s.metricValue === null) continue;

    if (mode === "timeline") {
      const weight = Math.min(
        1,
        Math.max(0.22, Math.pow(s.volumeAvg / maxVolume, 0.65))
      );
      primaryFeatures.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: { weight },
      });
    } else if (mode === "recovery") {
      const magnitude = Math.min(1, Math.max(0.3, Math.abs(s.metricValue) / 45));
      const feature: GeoJSON.Feature = {
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: { weight: magnitude },
      };
      if (s.metricValue >= 0) primaryFeatures.push(feature);
      else secondaryFeatures.push(feature);
    } else if (mode === "profile") {
      const magnitude = Math.min(1, Math.max(0.3, Math.abs(s.metricValue) / 50));
      const feature: GeoJSON.Feature = {
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: { weight: magnitude },
      };
      if (s.metricValue >= 0) primaryFeatures.push(feature);
      else secondaryFeatures.push(feature);
    } else if (mode === "nightlife") {
      const magnitude = Math.min(1, Math.max(0.3, Math.abs(s.metricValue) / 55));
      const feature: GeoJSON.Feature = {
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: { weight: magnitude },
      };
      if (s.metricValue >= 0) primaryFeatures.push(feature);
      else secondaryFeatures.push(feature);
    } else if (mode === "commute") {
      const magnitude = Math.min(1, Math.max(0.3, Math.abs(s.metricValue) / 45));
      const feature: GeoJSON.Feature = {
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: { weight: magnitude },
      };
      if (s.metricValue >= 0) primaryFeatures.push(feature);
      else secondaryFeatures.push(feature);
    } else {
      // direction mode
      const magnitude = Math.min(1, Math.max(0.3, Math.abs(s.metricValue) / 35));
      const feature: GeoJSON.Feature = {
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: { weight: magnitude },
      };
      if (s.metricValue >= 0) primaryFeatures.push(feature);
      else secondaryFeatures.push(feature);
    }
  }

  return {
    primary: { type: "FeatureCollection", features: primaryFeatures },
    secondary: { type: "FeatureCollection", features: secondaryFeatures },
    pins: { type: "FeatureCollection", features: pinFeatures },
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

const emptySubscribe = () => () => {};

export default function MelbourneAnalyticsMap() {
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
  const cityFocusCenterRef = useRef<[number, number]>(cityCfg.view.center);
  const needsCityCenterRef = useRef<CityId | null>(selectedCity);
  const buildingsLayerRef = useRef<ReturnType<
    typeof createCartoonBuildingsLayer
  > | null>(null);
  const hoverPopupRef = useRef<maplibregl.Popup | null>(null);

  const [mode, setMode] = useState<AnalyticsMode>("timeline");
  const [year, setYear] = useState<number>(2026);
  const [hour, setHour] = useState<number>(8);
  const [isPlayingYears, setIsPlayingYears] = useState<boolean>(false);
  const [showPins, setShowPins] = useState<boolean>(true);
  const [panelOpen, setPanelOpen] = useState<boolean>(true);

  const [mapData, setMapData] = useState<AnalyticsMapResponse | null>(null);
  const [loadingMap, setLoadingMap] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState<boolean>(false);

  const [selectedSensorId, setSelectedSensorId] = useState<number | null>(null);
  const [sensorDetail, setSensorDetail] =
    useState<SensorDetailAnalyticsResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);

  const [hoveredCell, setHoveredCell] = useState<HeatmapCell | null>(null);
  const [hoveredNetworkYear, setHoveredNetworkYear] =
    useState<NetworkYearPoint | null>(null);
  const [hoveredSensorYear, setHoveredSensorYear] =
    useState<SensorYearlyPoint | null>(null);

  // Fetch analytical map dataset whenever city, mode, year, or hour changes
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoadingMap(true);
      setErrorMsg(null);
      try {
        const params = new URLSearchParams({
          city: selectedCity,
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
        if (
          json.availableYears.length > 0 &&
          !json.availableYears.includes(year)
        ) {
          setYear(json.availableYears[json.availableYears.length - 1]);
        }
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
  }, [selectedCity, mode, year, hour]);

  // Fetch sensor deep-dive when a sensor is selected
  useEffect(() => {
    if (selectedSensorId === null) return;

    const controller = new AbortController();
    let active = true;

    (async () => {
      setLoadingDetail(true);
      setHoveredCell(null);
      setHoveredSensorYear(null);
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
    setHoveredSensorYear(null);
  }, []);

  const handleSelectSensor = useCallback(
    (locationId: number, lon?: number, lat?: number) => {
      setSelectedSensorId(locationId);
      setPanelOpen(true);
      if (lon !== undefined && lat !== undefined && mapRef.current) {
        mapRef.current.flyTo({
          center: [lon, lat],
          zoom: Math.max(mapRef.current.getZoom(), 16.0),
          duration: 650,
        });
      }
    },
    []
  );

  // Initialize Base Map + 2 MapLibre Heatmap Layers + 3D Buildings ONLY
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

    const hoverPopup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 12,
    });
    hoverPopupRef.current = hoverPopup;

    let syncTimer: ReturnType<typeof setTimeout> | null = null;

    map.on("load", () => {
      map.addSource("analytics-heat-primary", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addSource("analytics-heat-secondary", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addSource("analytics-sensor-pins", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      // True MapLibre Heatmap layers draped underneath 3D buildings
      map.addLayer({
        id: "analytics-heatmap-secondary",
        type: "heatmap",
        source: "analytics-heat-secondary",
        paint: {
          "heatmap-weight": ["get", "weight"],
          "heatmap-intensity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            12.5,
            1.35,
            15.5,
            2.2,
            18,
            3.1,
          ],
          "heatmap-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            12.5,
            38,
            15.5,
            82,
            18,
            130,
          ],
          "heatmap-opacity": 0.84,
          "heatmap-color": getHeatmapColorExpression("recovery", "secondary"),
        },
      });

      map.addLayer({
        id: "analytics-heatmap-primary",
        type: "heatmap",
        source: "analytics-heat-primary",
        paint: {
          "heatmap-weight": ["get", "weight"],
          "heatmap-intensity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            12.5,
            1.4,
            15.5,
            2.3,
            18,
            3.2,
          ],
          "heatmap-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            12.5,
            40,
            15.5,
            86,
            18,
            135,
          ],
          "heatmap-opacity": 0.86,
          "heatmap-color": getHeatmapColorExpression("timeline", "primary"),
        },
      });

      // Base 3D Cartoon Buildings rendered ABOVE the ground heatmaps
      const buildingsLayer = createCartoonBuildingsLayer(initialView.center);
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

      // Subtle clickable sensor pins above buildings (no crowded map labels)
      map.addLayer({
        id: "analytics-selected-ring",
        type: "circle",
        source: "analytics-sensor-pins",
        filter: ["==", ["get", "selected"], 1],
        paint: {
          "circle-radius": 11,
          "circle-color": "rgba(255,255,255,0.45)",
          "circle-stroke-width": 3,
          "circle-stroke-color": "#09090b",
        },
      });

      map.addLayer({
        id: "analytics-pins",
        type: "circle",
        source: "analytics-sensor-pins",
        paint: {
          "circle-radius": [
            "case",
            ["==", ["get", "selected"], 1],
            6.5,
            ["==", ["get", "hasData"], 1],
            4.5,
            3,
          ],
          "circle-color": ["get", "pinColor"],
          "circle-opacity": [
            "case",
            ["==", ["get", "hasData"], 1],
            0.92,
            0.45,
          ],
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#ffffff",
        },
      });

      map.on("mouseenter", "analytics-pins", (e) => {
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

      map.on("mouseleave", "analytics-pins", () => {
        map.getCanvas().style.cursor = "";
        hoverPopup.remove();
      });

      map.on("click", "analytics-pins", (e) => {
        const feat = e.features?.[0];
        if (!feat || feat.geometry.type !== "Point") return;
        const id = Number(feat.properties?.location_id);
        const coords = feat.geometry.coordinates as [number, number];
        if (Number.isFinite(id)) {
          handleSelectSensor(id, coords[0], coords[1]);
        }
      });

      addCityBoundary(map, initialView.center);
      setMapReady(true);
    });

    mapRef.current = map;

    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      hoverPopup.remove();
      map.remove();
      mapRef.current = null;
      buildingsLayerRef.current = null;
    };
  }, [handleSelectSensor]);

  // Update Heatmap sources, color palettes, and building sensor points
  useEffect(() => {
    if (!mapReady || !mapRef.current || !mapData) return;
    const map = mapRef.current;

    const primarySrc = map.getSource("analytics-heat-primary") as
      | maplibregl.GeoJSONSource
      | undefined;
    const secondarySrc = map.getSource("analytics-heat-secondary") as
      | maplibregl.GeoJSONSource
      | undefined;
    const pinsSrc = map.getSource("analytics-sensor-pins") as
      | maplibregl.GeoJSONSource
      | undefined;

    const { primary, secondary, pins } = buildHeatmapSources(
      mapData.sensors,
      mapData.mode,
      selectedSensorId
    );

    primarySrc?.setData(primary);
    secondarySrc?.setData(secondary);
    pinsSrc?.setData(pins);

    if (map.getLayer("analytics-heatmap-primary")) {
      map.setPaintProperty(
        "analytics-heatmap-primary",
        "heatmap-color",
        getHeatmapColorExpression(mapData.mode, "primary")
      );
    }
    if (map.getLayer("analytics-heatmap-secondary")) {
      map.setPaintProperty(
        "analytics-heatmap-secondary",
        "heatmap-color",
        getHeatmapColorExpression(mapData.mode, "secondary")
      );
      map.setLayoutProperty(
        "analytics-heatmap-secondary",
        "visibility",
        mapData.mode === "timeline" ? "none" : "visible"
      );
    }

    if (buildingsLayerRef.current) {
      buildingsLayerRef.current.setSensorPoints(
        mapData.sensors.map((s) => ({ lat: s.lat, lon: s.lon }))
      );
      buildingsLayerRef.current.syncBuildings(map);
    }

    // Centrer la caméra sur un capteur actif avec des données lors du chargement/changement de ville
    if (needsCityCenterRef.current === selectedCity && mapData.sensors.length > 0) {
      needsCityCenterRef.current = null;
      const sorted = [...mapData.sensors].sort((a, b) => b.volumeAvg - a.volumeAvg);
      const best =
        sorted.find((s) => s.hasData && s.volumeAvg > 0) ??
        sorted.find((s) => s.volumeAvg > 0) ??
        sorted[0];
      if (best) {
        const targetCenter: [number, number] = [best.lon, best.lat];
        cityFocusCenterRef.current = targetCenter;
        buildingsLayerRef.current?.setOrigin(targetCenter);
        map.flyTo({
          center: targetCenter,
          zoom: cityCfg.view.zoom,
          pitch: cityCfg.view.pitch,
          bearing: cityCfg.view.bearing,
          duration: 950,
        });
      }
    }
  }, [mapReady, mapData, selectedSensorId, selectedCity, cityCfg]);

  // Synchroniser le soleil 3D et le ciel sur la carte analytique selon la ville et l'heure
  const analyticsSun = useMemo(() => {
    const sunDate = `${year}-06-15`;
    const sunHour = mode === "direction" ? hour : 14;
    return computeSolarPosition({
      date: sunDate,
      hour: sunHour,
      lat: cityCfg.view.center[1],
      lon: cityCfg.view.center[0],
      timeZone: cityCfg.timeZone,
    });
  }, [year, mode, hour, cityCfg]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const syncAtmosphere = () => {
      // Fast Refresh can preserve mapReady while a new map is still loading.
      if (mapRef.current !== map || !map.isStyleLoaded()) return;
      map.off("style.load", syncAtmosphere);
      map.off("idle", syncAtmosphere);

      buildingsLayerRef.current?.setSunState(analyticsSun);
      if (typeof map.setSky === "function") {
        map.setSky({
          "sky-color": analyticsSun.skyColorHex,
          "horizon-color": analyticsSun.horizonColorHex,
          "fog-color": analyticsSun.fogColorHex,
          "sky-horizon-blend": 0.85,
        });
      }
      map.triggerRepaint();
    };

    map.on("style.load", syncAtmosphere);
    map.on("idle", syncAtmosphere);
    syncAtmosphere();

    return () => {
      map.off("style.load", syncAtmosphere);
      map.off("idle", syncAtmosphere);
    };
  }, [mapReady, analyticsSun]);

  // Toggle clickable pins visibility
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    if (map.getLayer("analytics-pins")) {
      map.setLayoutProperty(
        "analytics-pins",
        "visibility",
        showPins ? "visible" : "none"
      );
    }
  }, [mapReady, showPins]);

  // Re-center map when city changes (immediately to preset, refined on active sensor once mapData arrives)
  const prevCityRef = useRef<CityId>(selectedCity);
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    if (prevCityRef.current === selectedCity) return;
    prevCityRef.current = selectedCity;
    cityBoundaryCenterRef.current = cityCfg.view.center;
    switchCityBoundary(mapRef.current, cityCfg.view.center);
    buildingsLayerRef.current?.setCoverageCenter(cityCfg.view.center);
    needsCityCenterRef.current = selectedCity;
    cityFocusCenterRef.current = cityCfg.view.center;

    buildingsLayerRef.current?.setOrigin(cityCfg.view.center);

    mapRef.current.jumpTo({
      center: cityCfg.view.center,
      zoom: cityCfg.view.zoom,
      pitch: cityCfg.view.pitch,
      bearing: cityCfg.view.bearing,
    });
  }, [selectedCity, cityCfg, mapReady]);

  const handleCityChange = useCallback(
    (nextCity: CityId) => {
      if (nextCity === selectedCity) return;
      setIsPlayingYears(false);
      handleClearSensor();
      needsCityCenterRef.current = nextCity;
      const params = new URLSearchParams(searchParams.toString());
      if (nextCity === "melbourne") params.delete("city");
      else params.set("city", nextCity);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [selectedCity, searchParams, pathname, router, handleClearSensor]
  );

  const handleResetView = useCallback(() => {
    mapRef.current?.flyTo({
      center: cityFocusCenterRef.current,
      zoom: cityCfg.view.zoom,
      pitch: cityCfg.view.pitch,
      bearing: cityCfg.view.bearing,
      duration: 750,
    });
  }, [cityCfg]);

  const handleZoom = useCallback((delta: number) => {
    const map = mapRef.current;
    if (!map) return;
    map.zoomTo(map.getZoom() + delta, { duration: 220 });
  }, []);

  const rankedSensors = useMemo(() => {
    if (!mapData) return { top: [], bottom: [] };
    if (mode === "timeline") {
      const active = mapData.sensors.filter((s) => s.hasData && s.volumeAvg > 0);
      const byVolumeDesc = [...active].sort((a, b) => b.volumeAvg - a.volumeAvg);
      const byDeltaAsc = [...active].sort(
        (a, b) => (a.metricValue ?? 0) - (b.metricValue ?? 0)
      );
      return {
        top: byVolumeDesc.slice(0, 5),
        bottom: byDeltaAsc.slice(0, 5),
      };
    }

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
  }, [mapData, mode]);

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
      {/* Base Map + Heatmap Layers + 3D Cartoon Buildings */}
      <div ref={mapContainerRef} className="h-full w-full" />
      <div className="pointer-events-none absolute bottom-20 left-4 z-10 rounded-lg bg-white/95 px-3 py-2 text-[10px] text-slate-700 shadow-sm">
        <p className="font-semibold">{cityCfg.name} · rayon de 10 km</p>
            <button type="button" className="pointer-events-auto my-1 rounded border border-sky-200 bg-sky-50 px-2 py-1 font-semibold text-sky-800 hover:bg-sky-100" onClick={() => showPlanetOverview(mapRef.current, cityCfg.view.center, cityCfg.view.bearing)}>
              Vue planète
            </button>

        <p><span className="mr-1 text-sky-500">━</span> Bord du fragment · espace au-delà</p>
      </div>

      {/* Top-Left Analytical Mode & Heatmap Legend Card */}
      <aside className="pointer-events-auto absolute top-4 left-4 z-10 w-[304px] max-w-[calc(100vw-2rem)] rounded-xl border-2 border-zinc-900/85 bg-white/95 p-3 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-xs font-bold tracking-wider text-zinc-900 uppercase">
              {cityCfg.shortLabel} — HEATMAP ANALYTIQUE
            </h1>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              {activeModeMeta.shortDesc}
            </p>
          </div>
          {loadingMap && (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-zinc-600" />
          )}
        </div>

        <div className="mt-2">
          <CitySwitcher selectedCity={selectedCity} onSelectCity={handleCityChange} />
        </div>

        {mapData && mapData.sensors.length === 0 && !loadingMap && (
          <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-snug text-amber-900">
            Aucune donnée analytique disponible pour {cityCfg.name} actuellement.
          </div>
        )}

        {/* 6 Heatmap Modes */}
        <div className="mt-2.5 grid grid-cols-2 gap-1.5">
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

        {/* Contextual Control: Year slider in Timeline mode */}
        {mode === "timeline" && (
          <div className="mt-2.5 rounded-lg border border-zinc-200 bg-zinc-50/80 p-2.5">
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
            {mapData && mapData.availableYears.length > 1 ? (
              <div className="mt-1 flex justify-between font-mono text-[10px] text-zinc-500">
                <span>{mapData.availableYears[0]}</span>
                <span>
                  {
                    mapData.availableYears[
                      Math.floor((mapData.availableYears.length - 1) / 2)
                    ]
                  }
                </span>
                <span>
                  {mapData.availableYears[mapData.availableYears.length - 1]}
                </span>
              </div>
            ) : (
              <div className="mt-1 flex justify-between font-mono text-[10px] text-zinc-500">
                <span>{mapData?.availableYears[0] ?? year}</span>
                <span>Historique récent</span>
              </div>
            )}
          </div>
        )}

        {/* Contextual Control: Hour slider in Direction mode */}
        {mode === "direction" && (
          <div className="mt-2.5 rounded-lg border border-zinc-200 bg-zinc-50/80 p-2.5">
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

        {/* Heatmap Gradient Legend */}
        <div className="mt-2.5 border-t border-zinc-200 pt-2.5">
          {mode === "timeline" ? (
            <div>
              <div className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
                Densité piétonne ({year})
              </div>
              <div
                className="mt-1.5 h-2.5 w-full rounded-full border border-black/10"
                style={{
                  background:
                    "linear-gradient(90deg, #38bdf8 0%, #facc15 38%, #f97316 68%, #dc2626 88%, #7f1d1d 100%)",
                }}
              />
              <div className="mt-1 flex justify-between text-[10px] font-medium text-zinc-600">
                <span>Faible flux</span>
                <span>Moyen</span>
                <span>Foyer intense</span>
              </div>
            </div>
          ) : mode === "recovery" ? (
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
                Chaleur 2025–2026 vs 2019
              </div>
              <div className="grid grid-cols-2 gap-2 text-[10px] font-medium text-zinc-700">
                <div>
                  <div
                    className="h-2 w-full rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, #6ee7b7 0%, #10b981 55%, #065f46 100%)",
                    }}
                  />
                  <div className="mt-0.5">Hausse (&gt; 0% à +55%)</div>
                </div>
                <div>
                  <div
                    className="h-2 w-full rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, #fdba74 0%, #f97316 50%, #991b1b 100%)",
                    }}
                  />
                  <div className="mt-0.5">Retrait (0% à -55%)</div>
                </div>
              </div>
            </div>
          ) : mode === "profile" ? (
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
                Dominante Semaine vs Week-end
              </div>
              <div className="grid grid-cols-2 gap-2 text-[10px] font-medium text-zinc-700">
                <div>
                  <div
                    className="h-2 w-full rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, #93c5fd 0%, #3b82f6 55%, #1e3a8a 100%)",
                    }}
                  />
                  <div className="mt-0.5">Bureaux (&lt; 0% à -60%)</div>
                </div>
                <div>
                  <div
                    className="h-2 w-full rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, #c4b5fd 0%, #8b5cf6 55%, #4c1d95 100%)",
                    }}
                  />
                  <div className="mt-0.5">Loisirs / WE (&gt; 0% à +60%)</div>
                </div>
              </div>
            </div>
          ) : mode === "nightlife" ? (
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
                Activité nocturne (20h–02h vs moy. CBD)
              </div>
              <div className="grid grid-cols-2 gap-2 text-[10px] font-medium text-zinc-700">
                <div>
                  <div
                    className="h-2 w-full rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, #f0abfc 0%, #d946ef 55%, #701a75 100%)",
                    }}
                  />
                  <div className="mt-0.5">Vie nocturne (&gt; moy.)</div>
                </div>
                <div>
                  <div
                    className="h-2 w-full rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, #7dd3fc 0%, #0ea5e9 55%, #0c4a6e 100%)",
                    }}
                  />
                  <div className="mt-0.5">Quartiers diurnes (&lt; moy.)</div>
                </div>
              </div>
            </div>
          ) : mode === "commute" ? (
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
                Semaine : Midi (12h–14h) vs Soir (17h–19h)
              </div>
              <div className="grid grid-cols-2 gap-2 text-[10px] font-medium text-zinc-700">
                <div>
                  <div
                    className="h-2 w-full rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, #fcd34d 0%, #f59e0b 55%, #78350f 100%)",
                    }}
                  />
                  <div className="mt-0.5">Pointe Soir (&gt; 0%)</div>
                </div>
                <div>
                  <div
                    className="h-2 w-full rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, #a5b4fc 0%, #6366f1 55%, #312e81 100%)",
                    }}
                  />
                  <div className="mt-0.5">Pointe Midi (&lt; 0%)</div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
                Sens dominant à {formatHour(hour)}
              </div>
              <div className="grid grid-cols-2 gap-2 text-[10px] font-medium text-zinc-700">
                <div>
                  <div
                    className="h-2 w-full rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, #99f6e4 0%, #14b8a6 55%, #115e59 100%)",
                    }}
                  />
                  <div className="mt-0.5">Direction 1 (&gt; 50%)</div>
                </div>
                <div>
                  <div
                    className="h-2 w-full rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, #fda4af 0%, #f43f5e 55%, #9f1239 100%)",
                    }}
                  />
                  <div className="mt-0.5">Direction 2 (&gt; 50%)</div>
                </div>
              </div>
            </div>
          )}

          {/* Toggle sensor pins */}
          <div className="mt-2.5 flex items-center justify-between border-t border-zinc-100 pt-2">
            <button
              type="button"
              onClick={() => setShowPins((v) => !v)}
              className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-zinc-600 hover:text-zinc-900"
            >
              {showPins ? (
                <Eye className="h-3.5 w-3.5" />
              ) : (
                <EyeOff className="h-3.5 w-3.5" />
              )}
              <span>
                {showPins ? "Masquer les points capteurs" : "Afficher les points capteurs"}
              </span>
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="mt-2 rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700">
            {errorMsg}
          </div>
        )}
      </aside>

      {/* Bottom-Left Controls (clear of Next.js badge and clear of bottom-center tab nav) */}
      <div className="pointer-events-auto absolute bottom-4 left-16 z-10 flex items-center gap-1.5">
        <div className="flex items-center overflow-hidden rounded-xl border-2 border-zinc-900/85 bg-white/95 shadow-[0_6px_18px_rgba(0,0,0,0.08)] backdrop-blur-md">
          <button
            type="button"
            onClick={() => handleZoom(0.8)}
            title="Zoomer"
            className="cursor-pointer border-r border-zinc-200 px-2.5 py-2 text-zinc-900 transition hover:bg-zinc-100"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleZoom(-0.8)}
            title="Dézoomer"
            className="cursor-pointer px-2.5 py-2 text-zinc-900 transition hover:bg-zinc-100"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={handleResetView}
          title={cityCfg.resetTitle}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border-2 border-zinc-900/85 bg-white/95 px-3 py-2 text-xs font-semibold text-zinc-900 shadow-[0_6px_18px_rgba(0,0,0,0.08)] backdrop-blur-md transition hover:bg-zinc-900 hover:text-white"
        >
          <Compass className="h-3.5 w-3.5" />
          {cityCfg.viewLabel2D.replace(" 2D", "")}
        </button>
      </div>

      {/* Collapsed Right Panel Toggle Button */}
      {!panelOpen && (
        <button
          type="button"
          onClick={() => setPanelOpen(true)}
          className="pointer-events-auto absolute top-4 right-4 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-xl border-2 border-zinc-900/85 bg-white/95 px-3 py-2 text-xs font-semibold text-zinc-900 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md transition hover:bg-zinc-900 hover:text-white"
        >
          <PanelRightOpen className="h-4 w-4" />
          Analyse
        </button>
      )}

      {/* Right Collapsible Analytical Panel */}
      {panelOpen && (
        <section className="pointer-events-auto absolute top-4 right-4 bottom-4 z-10 flex w-[344px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border-2 border-zinc-900/85 bg-white/95 shadow-[0_8px_24px_rgba(0,0,0,0.08)] backdrop-blur-md">
          {selectedSensorId !== null ? (
            <div className="flex h-full flex-col overflow-y-auto p-3.5">
              <div className="flex items-start justify-between gap-2 border-b border-zinc-200 pb-2.5">
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={handleClearSensor}
                    className="mb-1 inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-zinc-600 hover:text-zinc-900"
                  >
                    <ArrowLeft className="h-3 w-3" />
                    Vue réseau
                  </button>
                  <h2 className="truncate text-sm font-bold text-zinc-900">
                    {sensorDetail?.sensor.sensor_description ?? "Chargement…"}
                  </h2>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
                    <span className="font-mono font-semibold text-zinc-700">
                      {sensorDetail?.sensor.sensor_name ?? `#${selectedSensorId}`}
                    </span>
                    {sensorDetail?.sensor.category && (() => {
                      const cat = getSensorCategoryMeta(
                        sensorDetail.sensor.category
                      );
                      return (
                        <span
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${cat.badgeClass}`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${cat.dotClass}`}
                          />
                          {cat.label}
                        </span>
                      );
                    })()}
                    {sensorDetail?.sensor.installation_date && (
                      <span>
                        · Depuis{" "}
                        {sensorDetail.sensor.installation_date.slice(0, 4)}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {loadingDetail && (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-zinc-500" />
                  )}
                  <button
                    type="button"
                    onClick={() => setPanelOpen(false)}
                    title="Replier le panneau"
                    className="cursor-pointer rounded-lg p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    <PanelRightClose className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {sensorDetail ? (
                <div className="mt-3 space-y-3.5">
                  {/* 4 KPI Tiles */}
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5">
                      <div className="text-[10px] font-semibold text-zinc-500 uppercase">
                        Évolution vs 2019
                      </div>
                      <div className="mt-0.5 font-mono text-base font-bold text-zinc-900">
                        {sensorDetail.summary.recoveryPct !== null
                          ? `${sensorDetail.summary.recoveryPct > 0 ? "+" : ""}${Math.round(sensorDetail.summary.recoveryPct)}%`
                          : "Post-2019"}
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {sensorDetail.summary.avg2019 !== null
                          ? `2019 : ${formatNumber(sensorDetail.summary.avg2019)} piétons/h`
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
                            ? "Plus actif en semaine"
                            : sensorDetail.summary.weekendDiffPct > 5
                              ? "Plus actif le week-end"
                              : "Équilibré"
                          : "—"}
                      </div>
                    </div>

                    <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5">
                      <div className="text-[10px] font-semibold text-zinc-500 uppercase">
                        Moy. historique
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-bold text-zinc-900">
                        {formatNumber(sensorDetail.summary.avgAllTime)} piétons/h
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {formatNumber(sensorDetail.summary.totalAllTime)} passages
                      </div>
                    </div>

                    <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5">
                      <div className="text-[10px] font-semibold text-zinc-500 uppercase">
                        Record journalier
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-bold text-zinc-900">
                        {sensorDetail.summary.recordDayTotal !== null
                          ? `${formatNumber(sensorDetail.summary.recordDayTotal)} pass.`
                          : "—"}
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {formatFrenchDate(sensorDetail.summary.recordDayDate)}
                      </div>
                    </div>
                  </div>

                  {/* 7x24 Heatmap */}
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
                        Heatmap 7j × 24h
                      </h3>
                      <span className="truncate font-mono text-[10px] text-zinc-600">
                        {hoveredCell
                          ? `${DAY_LABELS[hoveredCell.isodow - 1]} ${formatHour(hoveredCell.hour)} : ${formatNumber(hoveredCell.avgCount)} piétons/h`
                          : "Survolez une case"}
                      </span>
                    </div>
                    <div className="mt-1.5 space-y-1 rounded-lg border border-zinc-200 bg-white p-2">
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
                                  className="h-3.5 rounded-[2px] transition hover:ring-1 hover:ring-zinc-900"
                                  style={{
                                    backgroundColor: heatCellColor(
                                      cell.avgCount / heatmapMax
                                    ),
                                  }}
                                />
                              ))}
                            </div>
                          </div>
                        );
                      })}
                      <div className="flex items-center justify-between pl-7 pt-1 font-mono text-[9px] text-zinc-400">
                        <span>00h</span>
                        <span>06h</span>
                        <span>12h</span>
                        <span>18h</span>
                        <span>23h</span>
                      </div>
                      <div className="flex items-center justify-end gap-1 pt-0.5 text-[9px] text-zinc-500">
                        <span>Calme</span>
                        <span className="h-2 w-2.5 rounded-xs bg-[#f4f4f5] border border-zinc-200" />
                        <span className="h-2 w-2.5 rounded-xs bg-[#a1a1aa]" />
                        <span className="h-2 w-2.5 rounded-xs bg-[#52525b]" />
                        <span className="h-2 w-2.5 rounded-xs bg-[#09090b]" />
                        <span>Pic ({formatNumber(heatmapMax)}/h)</span>
                      </div>
                    </div>
                  </div>

                  {/* Yearly History for this sensor */}
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
                        Évolution annuelle
                      </h3>
                      <span className="font-mono text-[10px] text-zinc-600">
                        {hoveredSensorYear
                          ? `${hoveredSensorYear.year} : ${formatNumber(hoveredSensorYear.avgHourly)} piétons/h`
                          : `Max ${formatNumber(sensorMaxYearAvg)}/h`}
                      </span>
                    </div>
                    <div className="mt-1.5 rounded-lg border border-zinc-200 bg-white p-2.5">
                      <div className="flex h-20 items-end gap-1">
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
                              onMouseEnter={() => setHoveredSensorYear(pt)}
                              onMouseLeave={() => setHoveredSensorYear(null)}
                              onClick={() => {
                                handleModeChange("timeline");
                                setYear(pt.year);
                              }}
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
                        Flux ({sensorDetail.sensor.direction_1 ?? "Dir. 1"} vs{" "}
                        {sensorDetail.sensor.direction_2 ?? "Dir. 2"})
                      </h3>
                      <div className="mt-1.5 rounded-lg border border-zinc-200 bg-white p-2.5">
                        <div className="flex h-14 items-end gap-[2px]">
                          {sensorDetail.hourlyDirection.map((d) => (
                            <div
                              key={d.hour}
                              className="flex h-full flex-1 flex-col justify-end overflow-hidden rounded-xs"
                              title={`${formatHour(d.hour)} — ${sensorDetail.sensor.direction_1 ?? "D1"} : ${Math.round(d.dir1Pct)}% (${Math.round(d.avgDir1)}/h) · ${sensorDetail.sensor.direction_2 ?? "D2"} : ${Math.round(100 - d.dir1Pct)}% (${Math.round(d.avgDir2)}/h)`}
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
            <div className="flex h-full flex-col overflow-y-auto p-3.5">
              {/* Network KPIs */}
              <div className="border-b border-zinc-200 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[10px] font-bold tracking-wider text-zinc-500 uppercase">
                    Vue globale du réseau (2009–2026)
                  </div>
                  <button
                    type="button"
                    onClick={() => setPanelOpen(false)}
                    title="Replier le panneau"
                    className="cursor-pointer rounded-lg p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    <PanelRightClose className="h-4 w-4" />
                  </button>
                </div>
                <div className="mt-2 rounded-lg border border-zinc-900/15 bg-zinc-50 p-2.5">
                  <div className="text-[11px] font-medium text-zinc-600">
                    {mapData?.kpis.headlineLabel ?? "Chargement des indicateurs…"}
                  </div>
                  <div className="mt-0.5 font-mono text-xl font-bold text-zinc-900">
                    {mapData?.kpis.headlineValue ?? "—"}
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-500">
                    {mapData?.kpis.subLabel ?? ""}
                  </div>
                </div>
              </div>

              {/* Normalized 2009–2026 Network History */}
              <div className="mt-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
                    <Calendar className="h-3.5 w-3.5" />
                    Tendance 2009–2026
                  </h2>
                  <span className="font-mono text-[10px] text-zinc-600">
                    {hoveredNetworkYear
                      ? `${hoveredNetworkYear.year} : ${formatNumber(hoveredNetworkYear.avgPerSensor)}/h (${hoveredNetworkYear.activeSensors} capt.)`
                      : "Moy. piétons/h/capteur"}
                  </span>
                </div>
                <div className="mt-1.5 rounded-lg border border-zinc-200 bg-white p-2.5">
                  <div className="flex h-20 items-end gap-1">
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
                          onMouseEnter={() => setHoveredNetworkYear(pt)}
                          onMouseLeave={() => setHoveredNetworkYear(null)}
                          onClick={() => {
                            handleModeChange("timeline");
                            setYear(pt.year);
                          }}
                          className="group flex h-full flex-1 cursor-pointer flex-col items-center justify-end"
                        >
                          <div
                            className={`w-full rounded-t transition ${
                              isSelectedYear
                                ? "bg-orange-500"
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
                    <span>2026 (101 capt.)</span>
                  </div>
                </div>
              </div>

              {/* Top 5 & Bottom 5 Rankings */}
              <div className="mt-3.5 space-y-3">
                <div>
                  <h3 className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-zinc-700 uppercase">
                    <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
                    {mode === "timeline"
                      ? `Top 5 — Points chauds (${year})`
                      : mode === "profile"
                        ? "Top 5 — Zones Loisirs / WE"
                        : mode === "direction"
                          ? "Top 5 — Flux Direction 1"
                          : mode === "nightlife"
                            ? "Top 5 — Plus nocturnes (20h–02h)"
                            : mode === "commute"
                              ? "Top 5 — Dominante Soir (17h–19h)"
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
                            {s.sensor_name} · {formatNumber(s.volumeAvg)}{" "}
                            piétons/h
                          </div>
                        </div>
                        <span
                          className="shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold text-white"
                          style={{
                            backgroundColor: getBadgeColor(
                              mode,
                              s.metricValue,
                              s.hasData
                            ),
                          }}
                        >
                          {mode === "timeline"
                            ? `${formatNumber(s.volumeAvg)}/h`
                            : s.metricLabel}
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
                        : mode === "nightlife"
                          ? "Top 5 — Zones plus diurnes"
                          : mode === "commute"
                            ? "Top 5 — Dominante Midi (12h–14h)"
                            : mode === "timeline"
                              ? `Top 5 — En retrait vs moyenne (${year})`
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
                            {s.sensor_name} · {formatNumber(s.volumeAvg)}{" "}
                            piétons/h
                          </div>
                        </div>
                        <span
                          className="shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold text-white"
                          style={{
                            backgroundColor: getBadgeColor(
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
      )}
    </div>
  );
}
