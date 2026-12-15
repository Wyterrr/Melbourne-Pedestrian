import type * as maplibregl from "maplibre-gl";
import type { SensorTraffic } from "@/types/pedestrian";

export interface WeightedStreetSegment {
  id: string;
  coords: [number, number][];
  lengthMeters: number;
  intensity: number;
  count: number;
  directionRatio: number;
}

export interface WeightedStreetPath {
  id: string;
  points: [number, number][];
  cumLengths: number[];
  totalLengthMeters: number;
  avgIntensity: number;
  directionRatio: number;
}

const METERS_PER_DEG_LAT = 111_320;
const MAX_SENSOR_INFLUENCE_METERS = 300;
const CHUNK_LENGTH_METERS = 50;
// In OpenMapTiles, highway=pedestrian & footways (e.g. Bourke St Mall, Southbank) use class="path"
const WALKABLE_ROAD_CLASSES = new Set([
  "primary",
  "secondary",
  "tertiary",
  "trunk",
  "minor",
  "pedestrian",
  "path",
]);

function metersPerDegLon(lat: number): number {
  return METERS_PER_DEG_LAT * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
}

function distanceMeters(
  lonA: number,
  latA: number,
  lonB: number,
  latB: number
): number {
  const mLon = metersPerDegLon((latA + latB) * 0.5);
  const dx = (lonB - lonA) * mLon;
  const dy = (latB - latA) * METERS_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

function polylineLengthMeters(coords: [number, number][]): {
  cumLengths: number[];
  total: number;
} {
  const cumLengths: number[] = [0];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += distanceMeters(
      coords[i - 1][0],
      coords[i - 1][1],
      coords[i][0],
      coords[i][1]
    );
    cumLengths.push(total);
  }
  return { cumLengths, total };
}

function subdivideLine(
  coords: [number, number][],
  maxChunkMeters: number
): [number, number][][] {
  if (coords.length < 2) return [];
  const chunks: [number, number][][] = [];

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const segLen = distanceMeters(a[0], a[1], b[0], b[1]);
    if (segLen < 5) continue;

    const steps = Math.max(1, Math.ceil(segLen / maxChunkMeters));
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps;
      const t1 = (s + 1) / steps;
      chunks.push([
        [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0],
        [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1],
      ]);
    }
  }

  return chunks;
}

function estimateTrafficAtPoint(
  lon: number,
  lat: number,
  sensors: SensorTraffic[],
  maxSensorCount: number
): { intensity: number; count: number; directionRatio: number } | null {
  let weightedSum = 0;
  let weightTotal = 0;
  let nearestDist = Infinity;
  let nearestSensor: SensorTraffic | null = null;

  for (const sensor of sensors) {
    const d = distanceMeters(lon, lat, sensor.lon, sensor.lat);
    if (d > MAX_SENSOR_INFLUENCE_METERS) continue;

    const w = 1 / Math.pow(Math.max(20, d), 1.6);
    weightedSum += sensor.count * w;
    weightTotal += w;

    if (d < nearestDist) {
      nearestDist = d;
      nearestSensor = sensor;
    }
  }

  if (weightTotal === 0 || !nearestSensor) return null;

  const count = Math.round(weightedSum / weightTotal);
  const intensity = Math.min(1, count / Math.max(maxSensorCount, 1));
  if (intensity < 0.02) return null;

  const totalDir = nearestSensor.direction1Count + nearestSensor.direction2Count;
  const directionRatio =
    totalDir > 0 ? nearestSensor.direction1Count / totalDir : 0.5;

  return { intensity, count, directionRatio };
}

function getWalkableRoadLines(map: maplibregl.Map): [number, number][][] {
  const sourceFeatures = map.querySourceFeatures("openmaptiles", {
    sourceLayer: "transportation",
  });

  const features =
    sourceFeatures.length > 0
      ? sourceFeatures.filter((f) => {
          const cls = String(
            (f.properties as Record<string, unknown> | undefined)?.class ?? ""
          );
          return WALKABLE_ROAD_CLASSES.has(cls);
        })
      : (() => {
          const roadLayers = ["road-fill-major", "road-fill-minor"].filter(
            (id) => Boolean(map.getLayer(id))
          );
          return roadLayers.length > 0
            ? map.queryRenderedFeatures({ layers: roadLayers })
            : [];
        })();

  const lines: [number, number][][] = [];
  for (const f of features) {
    const geom = f.geometry;
    if (geom.type === "LineString") {
      lines.push(geom.coordinates as [number, number][]);
    } else if (geom.type === "MultiLineString") {
      for (const line of geom.coordinates) {
        lines.push(line as [number, number][]);
      }
    }
  }
  return lines;
}

function createSensorFallbackSegment(
  sensor: SensorTraffic,
  maxSensorCount: number
): [number, number][] {
  const dir1 = (sensor.direction_1 || "").toLowerCase();
  const isNorthSouth = dir1.includes("north") || dir1.includes("south");
  const halfLenDeg =
    28 / (isNorthSouth ? METERS_PER_DEG_LAT : metersPerDegLon(sensor.lat));
  const ratio = sensor.count / Math.max(maxSensorCount, 1);
  if (ratio <= 0) {
    return [
      [sensor.lon, sensor.lat],
      [sensor.lon, sensor.lat],
    ];
  }
  return isNorthSouth
    ? [
        [sensor.lon, sensor.lat - halfLenDeg],
        [sensor.lon, sensor.lat + halfLenDeg],
      ]
    : [
        [sensor.lon - halfLenDeg, sensor.lat],
        [sensor.lon + halfLenDeg, sensor.lat],
      ];
}

export function extractWeightedStreetSegments(
  map: maplibregl.Map,
  sensors: SensorTraffic[],
  maxSensorCount: number
): WeightedStreetSegment[] {
  if (sensors.length === 0) return [];

  const lines = getWalkableRoadLines(map);
  const seen = new Set<string>();
  const segments: WeightedStreetSegment[] = [];

  for (const line of lines) {
    const chunks = subdivideLine(line, CHUNK_LENGTH_METERS);
    for (const chunk of chunks) {
      const [a, b] = chunk;
      const midLon = (a[0] + b[0]) * 0.5;
      const midLat = (a[1] + b[1]) * 0.5;
      const key = `${Math.round(midLon * 1e5)}_${Math.round(midLat * 1e5)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const est = estimateTrafficAtPoint(
        midLon,
        midLat,
        sensors,
        maxSensorCount
      );
      if (!est) continue;

      const lengthMeters = distanceMeters(a[0], a[1], b[0], b[1]);
      segments.push({
        id: key,
        coords: chunk,
        lengthMeters,
        intensity: est.intensity,
        count: est.count,
        directionRatio: est.directionRatio,
      });
    }
  }

  return segments;
}

export function extractContinuousStreetPaths(
  map: maplibregl.Map,
  sensors: SensorTraffic[],
  maxSensorCount: number
): WeightedStreetPath[] {
  if (sensors.length === 0) return [];

  const lines = getWalkableRoadLines(map);
  const hasBuildingLayer = Boolean(map.getLayer("building-query"));
  const seen = new Set<string>();
  const paths: WeightedStreetPath[] = [];

  for (const line of lines) {
    if (line.length < 2) continue;
    const { cumLengths, total } = polylineLengthMeters(line);
    if (total < 8) continue;

    const first = line[0];
    const midPt = line[Math.floor(line.length / 2)];
    const last = line[line.length - 1];
    const key = `${Math.round(first[0] * 1e5)}_${Math.round(
      first[1] * 1e5
    )}_${Math.round(last[0] * 1e5)}_${Math.round(last[1] * 1e5)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    // Sample evenly along the polyline (~every 60m)
    const sampleStep = Math.max(1, Math.floor(line.length / 5));
    let sumIntensity = 0;
    let sumDir = 0;
    let validSamples = 0;

    for (let si = 0; si < line.length; si += sampleStep) {
      const pt = line[si];
      const est = estimateTrafficAtPoint(
        pt[0],
        pt[1],
        sensors,
        maxSensorCount
      );
      if (est) {
        sumIntensity += est.intensity;
        sumDir += est.directionRatio;
        validSamples++;
      }
    }
    const lastEst = estimateTrafficAtPoint(
      last[0],
      last[1],
      sensors,
      maxSensorCount
    );
    if (lastEst) {
      sumIntensity += lastEst.intensity;
      sumDir += lastEst.directionRatio;
      validSamples++;
    }

    if (validSamples === 0) continue;

    // Only reject paths whose start, mid, and end are all buried inside non-road buildings
    if (hasBuildingLayer) {
      const checkPts = [first, midPt, last];
      let insideCount = 0;
      for (const cpt of checkPts) {
        const sp = map.project([cpt[0], cpt[1]]);
        if (
          sp.x >= 0 &&
          sp.y >= 0 &&
          map.queryRenderedFeatures(sp, { layers: ["building-query"] }).length >
            0
        ) {
          insideCount++;
        }
      }
      if (insideCount === 3) continue;
    }

    paths.push({
      id: key,
      points: line,
      cumLengths,
      totalLengthMeters: total,
      avgIntensity: sumIntensity / validSamples,
      directionRatio: sumDir / validSamples,
    });
  }

  // Guarantee every active sensor with traffic has at least one local walkable path nearby
  for (const sensor of sensors) {
    if (sensor.count <= 0) continue;
    const hasNearby = paths.some((p) => {
      const pt = p.points[Math.floor(p.points.length / 2)];
      return distanceMeters(sensor.lon, sensor.lat, pt[0], pt[1]) <= 95;
    });
    if (hasNearby) continue;

    const fallbackLine = createSensorFallbackSegment(sensor, maxSensorCount);
    const { cumLengths, total } = polylineLengthMeters(fallbackLine);
    if (total < 10) continue;

    const totalDir = sensor.direction1Count + sensor.direction2Count;
    paths.push({
      id: `sensor_fallback_${sensor.location_id}`,
      points: fallbackLine,
      cumLengths,
      totalLengthMeters: total,
      avgIntensity: Math.min(1, sensor.count / Math.max(maxSensorCount, 1)),
      directionRatio: totalDir > 0 ? sensor.direction1Count / totalDir : 0.5,
    });
  }

  return paths;
}

export function segmentsToHeatmapGeoJson(
  segments: WeightedStreetSegment[]
): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: segments.map((seg) => ({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: seg.coords,
      },
      properties: {
        intensity: seg.intensity,
        count: seg.count,
      },
    })),
  };
}
