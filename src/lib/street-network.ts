import type * as maplibregl from "maplibre-gl";
import type { SensorTraffic } from "@/types/pedestrian";

export interface WeightedStreetSegment {
  id: string;
  coords: [number, number][];
  lengthMeters: number;
  intensity: number;
  count: number;
  directionRatio: number;
  roadClass: string;
}

export interface WeightedStreetPath {
  id: string;
  points: [number, number][];
  cumLengths: number[];
  totalLengthMeters: number;
  avgIntensity: number;
  directionRatio: number;
  roadClass: string;
}

interface RawRoadLine {
  coords: [number, number][];
  roadClass: string;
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

function directionToCompassVector(dir: string | null): [number, number] | null {
  if (!dir) return null;
  const norm = dir.trim().toLowerCase();
  if (norm === "north" || norm === "nord" || norm === "n") return [0, 1];
  if (norm === "ne" || norm === "northeast" || norm === "nord-est") {
    return [Math.SQRT1_2, Math.SQRT1_2];
  }
  if (norm === "east" || norm === "est" || norm === "e") return [1, 0];
  if (norm === "se" || norm === "southeast" || norm === "sud-est") {
    return [Math.SQRT1_2, -Math.SQRT1_2];
  }
  if (norm === "south" || norm === "sud" || norm === "s") return [0, -1];
  if (norm === "sw" || norm === "so" || norm === "southwest" || norm === "sud-ouest") {
    return [-Math.SQRT1_2, -Math.SQRT1_2];
  }
  if (norm === "west" || norm === "ouest" || norm === "w" || norm === "o") {
    return [-1, 0];
  }
  if (norm === "nw" || norm === "no" || norm === "northwest" || norm === "nord-ouest") {
    return [-Math.SQRT1_2, Math.SQRT1_2];
  }
  return null;
}

function alignRatioToPolyline(
  rawDir1Ratio: number,
  dir1Label: string | null,
  polyVecX: number,
  polyVecY: number
): number {
  const compVec = directionToCompassVector(dir1Label);
  if (!compVec) return rawDir1Ratio;
  const dot = polyVecX * compVec[0] + polyVecY * compVec[1];
  // If polyline points opposite to sensor's direction_1 compass axis, invert ratio
  return dot < 0 ? 1 - rawDir1Ratio : rawDir1Ratio;
}

function estimateTrafficAtPoint(
  lon: number,
  lat: number,
  sensors: SensorTraffic[],
  maxSensorCount: number,
  polyVecX = 0,
  polyVecY = 0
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
  const rawRatio =
    totalDir > 0 ? nearestSensor.direction1Count / totalDir : 0.5;
  const directionRatio =
    polyVecX !== 0 || polyVecY !== 0
      ? alignRatioToPolyline(rawRatio, nearestSensor.direction_1, polyVecX, polyVecY)
      : rawRatio;

  return { intensity, count, directionRatio };
}

function getWalkableRoadLines(map: maplibregl.Map): RawRoadLine[] {
  const sourceFeatures = map.querySourceFeatures("openmaptiles", {
    sourceLayer: "transportation",
  });

  const lines: RawRoadLine[] = [];

  if (sourceFeatures.length > 0) {
    for (const f of sourceFeatures) {
      const props = f.properties as Record<string, unknown> | undefined;
      const cls = String(props?.class ?? "");
      if (!WALKABLE_ROAD_CLASSES.has(cls)) continue;
      if (props?.indoor === 1 || props?.indoor === true) continue;
      if (String(props?.subclass ?? "") === "cycleway") continue;

      const geom = f.geometry;
      if (geom.type === "LineString") {
        lines.push({
          coords: geom.coordinates as [number, number][],
          roadClass: cls,
        });
      } else if (geom.type === "MultiLineString") {
        for (const line of geom.coordinates) {
          lines.push({
            coords: line as [number, number][],
            roadClass: cls,
          });
        }
      }
    }
    return lines;
  }

  const fallbackLayerSpecs: Array<{ id: string; roadClass: string }> = [
    { id: "road-fill-major", roadClass: "primary" },
    { id: "road-fill-minor", roadClass: "minor" },
    { id: "pedestrian-paving", roadClass: "pedestrian" },
  ];
  for (const spec of fallbackLayerSpecs) {
    if (!map.getLayer(spec.id)) continue;
    const features = map.queryRenderedFeatures({ layers: [spec.id] });
    for (const f of features) {
      const geom = f.geometry;
      if (geom.type === "LineString") {
        lines.push({
          coords: geom.coordinates as [number, number][],
          roadClass: spec.roadClass,
        });
      } else if (geom.type === "MultiLineString") {
        for (const line of geom.coordinates) {
          lines.push({
            coords: line as [number, number][],
            roadClass: spec.roadClass,
          });
        }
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

  for (const { coords, roadClass } of lines) {
    const chunks = subdivideLine(coords, CHUNK_LENGTH_METERS);
    for (const chunk of chunks) {
      const [a, b] = chunk;
      const midLon = (a[0] + b[0]) * 0.5;
      const midLat = (a[1] + b[1]) * 0.5;
      const key = `${Math.round(midLon * 1e5)}_${Math.round(midLat * 1e5)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const mLon = metersPerDegLon(midLat);
      const vx = (b[0] - a[0]) * mLon;
      const vy = (b[1] - a[1]) * METERS_PER_DEG_LAT;

      const est = estimateTrafficAtPoint(
        midLon,
        midLat,
        sensors,
        maxSensorCount,
        vx,
        vy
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
        roadClass,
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

  for (const { coords: line, roadClass } of lines) {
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

    const mLon = metersPerDegLon((first[1] + last[1]) * 0.5);
    const polyVx = (last[0] - first[0]) * mLon;
    const polyVy = (last[1] - first[1]) * METERS_PER_DEG_LAT;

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
        maxSensorCount,
        polyVx,
        polyVy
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
      maxSensorCount,
      polyVx,
      polyVy
    );
    if (lastEst) {
      sumIntensity += lastEst.intensity;
      sumDir += lastEst.directionRatio;
      validSamples++;
    }

    if (validSamples === 0) continue;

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
      roadClass,
    });
  }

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

    const first = fallbackLine[0];
    const last = fallbackLine[fallbackLine.length - 1];
    const mLon = metersPerDegLon(sensor.lat);
    const polyVx = (last[0] - first[0]) * mLon;
    const polyVy = (last[1] - first[1]) * METERS_PER_DEG_LAT;

    const totalDir = sensor.direction1Count + sensor.direction2Count;
    const rawRatio = totalDir > 0 ? sensor.direction1Count / totalDir : 0.5;
    const alignedRatio = alignRatioToPolyline(
      rawRatio,
      sensor.direction_1,
      polyVx,
      polyVy
    );

    paths.push({
      id: `sensor_fallback_${sensor.location_id}`,
      points: fallbackLine,
      cumLengths,
      totalLengthMeters: total,
      avgIntensity: Math.min(1, sensor.count / Math.max(maxSensorCount, 1)),
      directionRatio: alignedRatio,
      roadClass: "pedestrian",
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
