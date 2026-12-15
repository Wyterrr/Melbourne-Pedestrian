import type * as maplibregl from "maplibre-gl";
import type { StyleSpecification } from "maplibre-gl";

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

const DAY_THEME_PAINTS: Array<[string, ThemePaintProp, string]> = [
  ["background", "background-color", "#f3f1eb"],
  ["park", "fill-color", "#c9e8bd"],
  ["park", "fill-outline-color", "#94c982"],
  ["landcover-green", "fill-color", "#cdeac2"],
  ["landuse-green", "fill-color", "#d3ecc9"],
  ["landuse-green", "fill-outline-color", "#a7d497"],
  ["landuse-civic", "fill-color", "#eeeae0"],
  ["water", "fill-color", "#add8f3"],
  ["water", "fill-outline-color", "#7ebce3"],
  ["waterway", "line-color", "#94cbe9"],
  ["road-casing-minor", "line-color", "#dfddd3"],
  ["road-casing-major", "line-color", "#d2cfc3"],
  ["road-fill-minor", "line-color", "#fcfcfa"],
  ["road-fill-major", "line-color", "#ffffff"],
  ["rail-tracks", "line-color", "#b8b5aa"],
  ["building-footprints", "fill-color", "#ffffff"],
  ["building-footprints", "fill-outline-color", "#94a3b8"],
  ["water-name-label", "text-color", "#3878a0"],
  ["water-name-label", "text-halo-color", "#e4f3fc"],
  ["road-label", "text-color", "#475569"],
  ["road-label", "text-halo-color", "#ffffff"],
  ["place-label", "text-color", "#334155"],
  ["place-label", "text-halo-color", "#ffffff"],
];

const NIGHT_THEME_PAINTS: Array<[string, ThemePaintProp, string]> = [
  ["background", "background-color", "#0f172a"],
  ["park", "fill-color", "#132a24"],
  ["park", "fill-outline-color", "#1d4237"],
  ["landcover-green", "fill-color", "#152e27"],
  ["landuse-green", "fill-color", "#163029"],
  ["landuse-green", "fill-outline-color", "#204439"],
  ["landuse-civic", "fill-color", "#172033"],
  ["water", "fill-color", "#0b2239"],
  ["water", "fill-outline-color", "#133658"],
  ["waterway", "line-color", "#133658"],
  ["road-casing-minor", "line-color", "#1e293b"],
  ["road-casing-major", "line-color", "#273549"],
  ["road-fill-minor", "line-color", "#293548"],
  ["road-fill-major", "line-color", "#334155"],
  ["rail-tracks", "line-color", "#475569"],
  ["building-footprints", "fill-color", "#1e293b"],
  ["building-footprints", "fill-outline-color", "#475569"],
  ["water-name-label", "text-color", "#7dd3fc"],
  ["water-name-label", "text-halo-color", "#0b2239"],
  ["road-label", "text-color", "#cbd5e1"],
  ["road-label", "text-halo-color", "#0f172a"],
  ["place-label", "text-color", "#e2e8f0"],
  ["place-label", "text-halo-color", "#0f172a"],
];

export function applyMapTheme(map: maplibregl.Map, isNight: boolean): void {
  const paints = isNight ? NIGHT_THEME_PAINTS : DAY_THEME_PAINTS;
  for (const [layerId, prop, value] of paints) {
    if (map.getLayer(layerId)) {
      map.setPaintProperty(layerId, prop, value);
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
  },
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  layers: [
    {
      id: "background",
      type: "background",
      paint: {
        "background-color": "#f3f1eb",
      },
    },
    {
      id: "park",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "park",
      paint: {
        "fill-color": "#c9e8bd",
        "fill-outline-color": "#94c982",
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
        "fill-color": "#cdeac2",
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
        "fill-color": "#d3ecc9",
        "fill-outline-color": "#a7d497",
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
        "fill-color": "#eeeae0",
      },
    },
    {
      id: "water",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "water",
      paint: {
        "fill-color": "#add8f3",
        "fill-outline-color": "#7ebce3",
      },
    },
    {
      id: "waterway",
      type: "line",
      source: "openmaptiles",
      "source-layer": "waterway",
      paint: {
        "line-color": "#94cbe9",
        "line-width": 1.8,
      },
    },
    {
      id: "road-casing-minor",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "in",
        ["get", "class"],
        ["literal", ["minor", "service", "path", "pedestrian", "track"]],
      ],
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#dfddd3",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          1.8,
          16,
          7.6,
          18,
          14.5,
        ],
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
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#d2cfc3",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          3.4,
          16,
          15,
          18,
          27,
        ],
      },
    },
    {
      id: "road-fill-minor",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      filter: [
        "in",
        ["get", "class"],
        ["literal", ["minor", "service", "path", "pedestrian", "track"]],
      ],
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#fcfcfa",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          0.9,
          16,
          5.8,
          18,
          12.5,
        ],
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
      layout: {
        "line-cap": "round",
        "line-join": "round",
      },
      paint: {
        "line-color": "#ffffff",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          13,
          2,
          16,
          12.5,
          18,
          23.5,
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
        "line-color": "#b8b5aa",
        "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.8, 16, 1.6],
        "line-dasharray": [3, 2],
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
        "fill-color": "#ffffff",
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
        "text-color": "#3878a0",
        "text-halo-color": "#e4f3fc",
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
        "text-color": "#475569",
        "text-halo-color": "#ffffff",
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
        "text-color": "#334155",
        "text-halo-color": "#ffffff",
        "text-halo-width": 2,
      },
    },
  ],
};
