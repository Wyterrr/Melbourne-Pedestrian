import type * as maplibregl from "maplibre-gl";
import { createCityPlanetLayer } from "@/lib/city-planet-layer";
import { MONOCHROME_3D_STYLE } from "@/lib/map-style";
import { cityBounds, type CityCenter } from "@/lib/city-map-geometry";

const planetLayers = new WeakMap<maplibregl.Map, ReturnType<typeof createCityPlanetLayer>>();
const BASE_SOURCES = new Set(["openmaptiles", "satellite"]);

export function cityMapStyle(center: CityCenter): maplibregl.StyleSpecification {
  const bounds = cityBounds(center);
  return {
    ...MONOCHROME_3D_STYLE,
    sources: {
      ...MONOCHROME_3D_STYLE.sources,
      openmaptiles: { ...MONOCHROME_3D_STYLE.sources.openmaptiles, bounds } as maplibregl.VectorSourceSpecification,
      satellite: { ...MONOCHROME_3D_STYLE.sources.satellite, bounds } as maplibregl.RasterSourceSpecification,
    },
  };
}

export function addCityBoundary(map: maplibregl.Map, center: CityCenter): void {
  const planet = createCityPlanetLayer(center);
  planetLayers.set(map, planet);
  map.addLayer(planet);
}

export function switchCityBoundary(map: maplibregl.Map, center: CityCenter): void {
  map.stop();
  // Recreate only the base vector & satellite sources to discard the previous city's tile cache.
  // Preserve current paints (including night mode) and every custom/data layer.
  const layers = map.getStyle().layers;
  const baseLayers = layers.filter(layer => "source" in layer && typeof layer.source === "string" && BASE_SOURCES.has(layer.source));
  for (const layer of baseLayers) map.removeLayer(layer.id);
  const nextSources = cityMapStyle(center).sources;
  for (const sourceId of BASE_SOURCES) {
    if (map.getStyle().sources[sourceId]) {
      map.removeSource(sourceId);
    }
    if (nextSources[sourceId]) {
      map.addSource(sourceId, nextSources[sourceId]);
    }
  }
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    if ("source" in layer && typeof layer.source === "string" && BASE_SOURCES.has(layer.source)) {
      map.addLayer(layer, layers[i + 1]?.id);
    }
  }
  planetLayers.get(map)?.setCenter(center);
}

export function showPlanetOverview(map: maplibregl.Map | null, center: CityCenter, bearing: number): void {
  if (!map) return;
  const canvas = map.getCanvas();
  const scale = Math.min(canvas.clientWidth / 1440, canvas.clientHeight / 1000);
  map.easeTo({ center, zoom: Math.max(9.5, Math.min(11.5, 10.8 + Math.log2(Math.max(0.1, scale)))), pitch: 52, bearing, duration: 900 });
}

