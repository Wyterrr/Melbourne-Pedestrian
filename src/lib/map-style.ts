import type * as maplibregl from "maplibre-gl";
import type { StyleSpecification } from "maplibre-gl";
import type { SolarPosition } from "@/lib/solar";

export const MELBOURNE_CBD_VIEW = {
  center: [144.9655, -37.8165] as [number, number],
  zoom: 15.8,
  pitch: 56,
  bearing: -22,
};

type ThemePaintProp =
  | "background-color"
  | "fill-color"
  | "fill-outline-color"
  | "line-color"
  | "text-color"
  | "text-halo-color";

type ThemePalette = Record<string, string>;

const DAY_THEME: ThemePalette = {
  "background|background-color": "#eceae3",
  "park|fill-color": "#c6e0b8",
  "park|fill-outline-color": "#94be82",
  "landcover-green|fill-color": "#cbe3be",
  "landuse-green|fill-color": "#d1e6c5",
  "landuse-green|fill-outline-color": "#a2c992",
  "landuse-civic|fill-color": "#e5e1d7",
  "water|fill-color": "#8dc2e4",
  "water|fill-outline-color": "#6aa9d2",
  "waterway|line-color": "#7cb8de",
  "road-casing-minor|line-color": "#dcd8ce",
  "road-casing-major|line-color": "#e4e0d5",
  "road-fill-minor|line-color": "#b4b9c2",
  "road-fill-major|line-color": "#8b94a1",
  "pedestrian-paving|line-color": "#e7e1d5",
  "bridge-casing|line-color": "#cbd5e1",
  "bridge-fill|line-color": "#9ca3af",
  "rail-tracks|line-color": "#949aa4",
  "tram-tracks|line-color": "#a8aeb8",
  "night-street-glow|line-color": "#f59e0b",
  "building-footprints|fill-color": "#f4f2ec",
  "building-footprints|fill-outline-color": "#94a3b8",
  "water-name-label|text-color": "#2b678f",
  "water-name-label|text-halo-color": "#d7edf9",
  "road-label|text-color": "#334155",
  "road-label|text-halo-color": "#f8fafc",
  "place-label|text-color": "#1e293b",
  "place-label|text-halo-color": "#f8fafc",
};

const GOLDEN_THEME: ThemePalette = {
  "background|background-color": "#e9dfd3",
  "park|fill-color": "#b9cfa2",
  "park|fill-outline-color": "#8ca873",
  "landcover-green|fill-color": "#bfd4a8",
  "landuse-green|fill-color": "#c6d8b0",
  "landuse-green|fill-outline-color": "#9bb384",
  "landuse-civic|fill-color": "#e2d5c6",
  "water|fill-color": "#7fa8ca",
  "water|fill-outline-color": "#618db3",
  "waterway|line-color": "#739dc0",
  "road-casing-minor|line-color": "#d4c8b8",
  "road-casing-major|line-color": "#dfd3c3",
  "road-fill-minor|line-color": "#9fa0a8",
  "road-fill-major|line-color": "#7a7d87",
  "pedestrian-paving|line-color": "#e5d5c1",
  "bridge-casing|line-color": "#cbbca9",
  "bridge-fill|line-color": "#8a8c94",
  "rail-tracks|line-color": "#8a8682",
  "tram-tracks|line-color": "#9f9890",
  "night-street-glow|line-color": "#fb923c",
  "building-footprints|fill-color": "#ece0d2",
  "building-footprints|fill-outline-color": "#8e8a88",
  "water-name-label|text-color": "#28587b",
  "water-name-label|text-halo-color": "#dce8f4",
  "road-label|text-color": "#332e2c",
  "road-label|text-halo-color": "#f5ebe0",
  "place-label|text-color": "#241f1c",
  "place-label|text-halo-color": "#f5ebe0",
};

const NIGHT_THEME: ThemePalette = {
  "background|background-color": "#0b1120",
  "park|fill-color": "#0f241f",
  "park|fill-outline-color": "#193b32",
  "landcover-green|fill-color": "#112822",
  "landuse-green|fill-color": "#122b24",
  "landuse-green|fill-outline-color": "#1b3f35",
  "landuse-civic|fill-color": "#121a2b",
  "water|fill-color": "#08192c",
  "water|fill-outline-color": "#102a46",
  "waterway|line-color": "#0f2843",
  "road-casing-minor|line-color": "#172033",
  "road-casing-major|line-color": "#1e293d",
  "road-fill-minor|line-color": "#253147",
  "road-fill-major|line-color": "#303e56",
  "pedestrian-paving|line-color": "#243146",
  "bridge-casing|line-color": "#2b3952",
  "bridge-fill|line-color": "#394863",
  "rail-tracks|line-color": "#3b4961",
  "tram-tracks|line-color": "#4b5b75",
  "night-street-glow|line-color": "#f59e0b",
  "building-footprints|fill-color": "#192336",
  "building-footprints|fill-outline-color": "#475569",
  "water-name-label|text-color": "#7dd3fc",
  "water-name-label|text-halo-color": "#08192c",
  "road-label|text-color": "#cbd5e1",
  "road-label|text-halo-color": "#0b1120",
  "place-label|text-color": "#e2e8f0",
  "place-label|text-halo-color": "#0b1120",
};

function lerpHexColor(hexA: string, hexB: string, t: number): string {
  const k = Math.max(0, Math.min(1, t));
  if (k <= 0.001) return hexA;
  if (k >= 0.999) return hexB;
  const a = parseInt(hexA.slice(1), 16);
  const b = parseInt(hexB.slice(1), 16);
  const r = Math.round(((a >> 16) & 255) * (1 - k) + ((b >> 16) & 255) * k);
  const g = Math.round(((a >> 8) & 255) * (1 - k) + ((b >> 8) & 255) * k);
  const bl = Math.round((a & 255) * (1 - k) + (b & 255) * k);
  return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`;
}

export function applyMapTheme(
  map: maplibregl.Map,
  solarOrIsNight: SolarPosition | boolean
): void {
  const goldenFactor =
    typeof solarOrIsNight === "boolean" ? 0 : solarOrIsNight.goldenFactor;
  const nightFactor =
    typeof solarOrIsNight === "boolean"
      ? solarOrIsNight
        ? 1
        : 0
      : solarOrIsNight.nightFactor;

  for (const key of Object.keys(DAY_THEME)) {
    const [layerId, prop] = key.split("|") as [string, ThemePaintProp];
    if (!map.getLayer(layerId)) continue;
    const dayCol = DAY_THEME[key];
    const goldCol = GOLDEN_THEME[key] ?? dayCol;
    const nightCol = NIGHT_THEME[key] ?? dayCol;
    const warmCol = lerpHexColor(dayCol, goldCol, goldenFactor);
    const finalCol = lerpHexColor(warmCol, nightCol, nightFactor);
    map.setPaintProperty(layerId, prop, finalCol);
  }

  if (map.getLayer("night-street-glow")) {
    map.setPaintProperty(
      "night-street-glow",
      "line-opacity",
      Math.max(0, Math.min(0.42, nightFactor * 0.38))
    );
  }
}

export type GroundMode = "plan" | "satellite";

const GROUND_MODE_STORAGE_KEY = "melbourne-ground-mode";

const VECTOR_GROUND_LAYER_IDS = [
  "park",
  "landcover-green",
  "landuse-green",
  "landuse-civic",
  "water",
  "waterway",
  "road-casing-minor",
  "road-casing-major",
  "pedestrian-paving",
  "road-fill-minor",
  "road-fill-major",
  "rail-tracks",
  "tram-tracks",
  "bridge-casing",
  "bridge-fill",
  "building-footprints",
] as const;

export function loadSavedGroundMode(): GroundMode {
  if (typeof window === "undefined") return "plan";
  try {
    const raw = window.localStorage.getItem(GROUND_MODE_STORAGE_KEY);
    if (raw === "plan" || raw === "satellite") return raw;
  } catch {
    // Ignore storage access restrictions
  }
  return "plan";
}

export function saveGroundMode(mode: GroundMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(GROUND_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage access restrictions
  }
}

export function applyGroundMode(
  map: maplibregl.Map,
  groundMode: GroundMode,
  sunOrNight: SolarPosition | boolean = false
): void {
  const isSatellite = groundMode === "satellite";
  const nightFactor =
    typeof sunOrNight === "boolean"
      ? sunOrNight
        ? 1
        : 0
      : sunOrNight.nightFactor;

  if (map.getLayer("satellite-ground")) {
    map.setLayoutProperty(
      "satellite-ground",
      "visibility",
      isSatellite ? "visible" : "none"
    );
    if (isSatellite) {
      // Dim satellite imagery at night so lit buildings and street glow remain legible.
      map.setPaintProperty(
        "satellite-ground",
        "raster-brightness-max",
        Math.max(0.38, 1 - nightFactor * 0.58)
      );
    }
  }

  const vectorVis = isSatellite ? "none" : "visible";
  for (const layerId of VECTOR_GROUND_LAYER_IDS) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, "visibility", vectorVis);
    }
  }
}

export const MONOCHROME_3D_STYLE: StyleSpecification = {
  version: 8,
  name: "Melbourne Bien'ici 3D Architectural",
  sources: {
    openmaptiles: {
      type: "vector",
      url: "https://tiles.openfreemap.org/planet",
    },
    satellite: {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 19,
      attribution: "Esri, Maxar, Earthstar Geographics",
    },
  },
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  layers: [
    {
      id: "background",
      type: "background",
      paint: {
        "background-color": "#eceae3",
      },
    },
    {
      id: "satellite-ground",
      type: "raster",
      source: "satellite",
      layout: {
        visibility: "none",
      },
      paint: {
        "raster-opacity": 1,
        "raster-saturation": -0.06,
        "raster-contrast": 0.06,
        "raster-brightness-max": 1,
      },
    },
    {
      id: "park",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "park",
      paint: {
        "fill-color": "#c6e0b8",
        "fill-outline-color": "#94be82",
      },
    },
    {
      id: "landcover-green",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "landcover",
      filter: [
        "in",
        ["get", "class"],
        ["literal", ["grass", "wood", "forest"]],
      ],
      paint: {
        "fill-color": "#cbe3be",
      },
    },
    {
      id: "landuse-green",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "landuse",
      filter: [
        "in",
        ["get", "class"],
        ["literal", ["park", "cemetery", "stadium", "pitch", "grass", "wood", "forest"]],
      ],
      paint: {
        "fill-color": "#d1e6c5",
        "fill-outline-color": "#a2c992",
      },
    },
    {
      id: "landuse-civic",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "landuse",
      filter: [
        "in",
        ["get", "class"],
        ["literal", ["hospital", "school", "university", "college", "commercial"]],
      ],
      paint: {
        "fill-color": "#e5e1d7",
      },
    },
    {
      id: "water",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "water",
      paint: {
        "fill-color": "#8dc2e4",
        "fill-outline-color": "#6aa9d2",
      },
    },
    {
      id: "waterway",
      type: "line",
      source: "openmaptiles",
      "source-layer": "waterway",
      paint: {
        "line-color": "#7cb8de",
        "line-width": 1.8,
      },
    },
    {
      id: "road-casing-minor",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "all",
        ["in", ["get", "class"], ["literal", ["minor", "service", "track"]]],
        ["!=", ["coalesce", ["get", "brunnel"], ""], "bridge"],
      ],
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#dcd8ce",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          2.0,
          16,
          8.6,
          18,
          16.5,
        ],
      },
    },
    {
      id: "road-casing-major",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "all",
        [
          "in",
          ["get", "class"],
          ["literal", ["primary", "secondary", "tertiary", "trunk", "motorway"]],
        ],
        ["!=", ["coalesce", ["get", "brunnel"], ""], "bridge"],
      ],
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#e4e0d5",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          3.8,
          16,
          17.5,
          18,
          31,
        ],
      },
    },
    {
      id: "pedestrian-paving",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "all",
        ["in", ["get", "class"], ["literal", ["pedestrian", "path"]]],
        ["!=", ["coalesce", ["get", "subclass"], ""], "cycleway"],
        ["!=", ["coalesce", ["get", "indoor"], 0], 1],
      ],
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#e7e1d5",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          1.2,
          16,
          6.4,
          18,
          13.5,
        ],
      },
    },
    {
      id: "road-fill-minor",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "all",
        ["in", ["get", "class"], ["literal", ["minor", "service", "track"]]],
        ["!=", ["coalesce", ["get", "brunnel"], ""], "bridge"],
      ],
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#b4b9c2",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          1.0,
          16,
          5.6,
          18,
          11.8,
        ],
      },
    },
    {
      id: "road-fill-major",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "all",
        [
          "in",
          ["get", "class"],
          ["literal", ["primary", "secondary", "tertiary", "trunk", "motorway"]],
        ],
        ["!=", ["coalesce", ["get", "brunnel"], ""], "bridge"],
      ],
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#8b94a1",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          2.0,
          16,
          11.8,
          18,
          22,
        ],
      },
    },
    {
      id: "rail-tracks",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: ["==", ["get", "class"], "rail"],
      paint: {
        "line-color": "#949aa4",
        "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.9, 16, 1.8],
        "line-dasharray": [3, 2],
      },
    },
    {
      id: "tram-tracks",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "any",
        ["==", ["get", "class"], "transit"],
        ["==", ["get", "subclass"], "tram"],
      ],
      paint: {
        "line-color": "#a8aeb8",
        "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.6, 16, 1.2],
        "line-dasharray": [2, 2],
      },
    },
    {
      id: "bridge-casing",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "all",
        ["==", ["coalesce", ["get", "brunnel"], ""], "bridge"],
        ["!=", ["get", "class"], "rail"],
      ],
      layout: {
        "line-cap": "butt",
        "line-join": "round",
      },
      paint: {
        "line-color": "#cbd5e1",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          3.4,
          16,
          15,
          18,
          26,
        ],
      },
    },
    {
      id: "bridge-fill",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "all",
        ["==", ["coalesce", ["get", "brunnel"], ""], "bridge"],
        ["!=", ["get", "class"], "rail"],
      ],
      layout: {
        "line-cap": "butt",
        "line-join": "round",
      },
      paint: {
        "line-color": "#9ca3af",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          2.0,
          16,
          10.8,
          18,
          20,
        ],
      },
    },
    {
      id: "night-street-glow",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "all",
        [
          "in",
          ["get", "class"],
          ["literal", ["primary", "secondary", "tertiary", "trunk", "pedestrian", "path"]],
        ],
        ["!=", ["coalesce", ["get", "indoor"], 0], 1],
      ],
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#f59e0b",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          4,
          16,
          14,
          18,
          24,
        ],
        "line-blur": 6,
        "line-opacity": 0,
      },
    },
    {
      id: "building-footprints",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "building",
      layout: {
        visibility: "none",
      },
      paint: {
        "fill-color": "#f4f2ec",
        "fill-outline-color": "#94a3b8",
      },
    },
    {
      id: "building-query",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "building",
      minzoom: 14,
      paint: {
        "fill-color": "#000000",
        "fill-opacity": 0.004,
      },
    },
    {
      id: "water-name-label",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "water_name",
      layout: {
        "text-field": [
          "upcase",
          ["coalesce", ["get", "name:en"], ["get", "name"]],
        ],
        "text-font": ["Noto Sans Bold"],
        "text-size": 11,
        "text-letter-spacing": 0.18,
      },
      paint: {
        "text-color": "#2b678f",
        "text-halo-color": "#d7edf9",
        "text-halo-width": 1.6,
      },
    },
    {
      id: "road-label",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "transportation_name",
      minzoom: 14,
      layout: {
        "symbol-placement": "line",
        "text-field": [
          "upcase",
          ["coalesce", ["get", "name:en"], ["get", "name"]],
        ],
        "text-font": ["Noto Sans Bold"],
        "text-size": [
          "interpolate",
          ["linear"],
          ["zoom"],
          14,
          9.5,
          17,
          11.5,
        ],
        "text-letter-spacing": 0.08,
        "text-max-angle": 30,
      },
      paint: {
        "text-color": "#334155",
        "text-halo-color": "#f8fafc",
        "text-halo-width": 2,
      },
    },
    {
      id: "place-label",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "place",
      minzoom: 12,
      layout: {
        "text-field": [
          "upcase",
          ["coalesce", ["get", "name:en"], ["get", "name"]],
        ],
        "text-font": ["Noto Sans Bold"],
        "text-size": 11,
        "text-letter-spacing": 0.12,
      },
      paint: {
        "text-color": "#1e293b",
        "text-halo-color": "#f8fafc",
        "text-halo-width": 2,
      },
    },
  ],
};

export const REPORT_2D_STYLE: StyleSpecification = {
  version: 8,
  name: "Rapport Data Analyste 2D",
  sources: {
    openmaptiles: {
      type: "vector",
      url: "https://tiles.openfreemap.org/planet",
    },
  },
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  layers: [
    {
      id: "background",
      type: "background",
      paint: { "background-color": "#f5f5f3" },
    },
    {
      id: "park",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "park",
      paint: {
        "fill-color": "#e2efe0",
        "fill-outline-color": "#c8dec4",
      },
    },
    {
      id: "landcover-green",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "landcover",
      filter: ["in", ["get", "class"], ["literal", ["grass", "wood", "forest"]]],
      paint: { "fill-color": "#e5f1e3" },
    },
    {
      id: "landuse-green",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "landuse",
      filter: [
        "in",
        ["get", "class"],
        ["literal", ["park", "cemetery", "stadium", "pitch", "grass", "wood", "forest"]],
      ],
      paint: { "fill-color": "#e6f2e4" },
    },
    {
      id: "water",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "water",
      paint: {
        "fill-color": "#cbe3f4",
        "fill-outline-color": "#9dc8e6",
      },
    },
    {
      id: "waterway",
      type: "line",
      source: "openmaptiles",
      "source-layer": "waterway",
      paint: { "line-color": "#b4d7ef", "line-width": 1.4 },
    },
    {
      id: "building-2d-footprints",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "building",
      minzoom: 12.5,
      paint: {
        "fill-color": "#eceae4",
        "fill-outline-color": "#dcd9d0",
      },
    },
    {
      id: "road-casing-minor",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: ["in", ["get", "class"], ["literal", ["minor", "service", "track"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#e5e3dc",
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1, 15, 4.5, 17, 10],
      },
    },
    {
      id: "road-casing-major",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "in",
        ["get", "class"],
        ["literal", ["primary", "secondary", "tertiary", "trunk", "motorway"]],
      ],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#dedbd3",
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 2.2, 15, 9, 17, 18],
      },
    },
    {
      id: "pedestrian-paving",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "all",
        ["in", ["get", "class"], ["literal", ["pedestrian", "path"]]],
        ["!=", ["coalesce", ["get", "subclass"], ""], "cycleway"],
        ["!=", ["coalesce", ["get", "indoor"], 0], 1],
      ],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#f1ede4",
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.8, 15, 3.2, 17, 7],
      },
    },
    {
      id: "road-fill-minor",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: ["in", ["get", "class"], ["literal", ["minor", "service", "track"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#faf9f6",
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 15, 3.2, 17, 8],
      },
    },
    {
      id: "road-fill-major",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "in",
        ["get", "class"],
        ["literal", ["primary", "secondary", "tertiary", "trunk", "motorway"]],
      ],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1.4, 15, 7, 17, 14.5],
      },
    },
    {
      id: "rail-tracks",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "any",
        ["==", ["get", "class"], "rail"],
        ["==", ["get", "class"], "transit"],
        ["==", ["get", "subclass"], "tram"],
      ],
      paint: {
        "line-color": "#c9c6be",
        "line-width": 1,
        "line-dasharray": [3, 2],
      },
    },
    {
      id: "water-name-label",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "water_name",
      layout: {
        "text-field": ["upcase", ["coalesce", ["get", "name:en"], ["get", "name"]]],
        "text-font": ["Noto Sans Bold"],
        "text-size": 10,
        "text-letter-spacing": 0.16,
      },
      paint: {
        "text-color": "#4b86ad",
        "text-halo-color": "#eef7fd",
        "text-halo-width": 1.4,
      },
    },
    {
      id: "road-label",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "transportation_name",
      minzoom: 14,
      layout: {
        "symbol-placement": "line",
        "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 14, 9.5, 17, 11],
      },
      paint: {
        "text-color": "#64748b",
        "text-halo-color": "#ffffff",
        "text-halo-width": 1.6,
      },
    },
    {
      id: "place-label",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "place",
      minzoom: 12,
      layout: {
        "text-field": ["upcase", ["coalesce", ["get", "name:en"], ["get", "name"]]],
        "text-font": ["Noto Sans Bold"],
        "text-size": 10.5,
        "text-letter-spacing": 0.1,
      },
      paint: {
        "text-color": "#475569",
        "text-halo-color": "#ffffff",
        "text-halo-width": 1.8,
      },
    },
  ],
};
