import type { StyleSpecification } from "maplibre-gl";

export const MELBOURNE_CBD_VIEW = {
  center: [144.9655, -37.8165] as [number, number],
  zoom: 15.8,
  pitch: 56,
  bearing: -22,
};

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
