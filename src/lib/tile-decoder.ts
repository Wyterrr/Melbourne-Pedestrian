import { PbfReader } from "pbf";
import { VectorTile } from "@mapbox/vector-tile";
import { CITY_RADIUS_METERS, distanceMeters } from "@/lib/city-map-geometry";
import { SpatialGrid } from "@/lib/spatial-grid";

const METERS_PER_DEG_LAT = 111_320;
const ROAD_CLEARANCE_METERS_SQ = 3.5 * 3.5;

const ROAD_CLASSES_FOR_CLEARANCE = new Set([
  "primary",
  "secondary",
  "tertiary",
  "trunk",
  "motorway",
  "minor",
  "pedestrian",
]);

export interface DecodedBuilding {
  key: string;
  centroidLon: number;
  centroidLat: number;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  rings: number[][][];
  heightMeters: number;
  baseMeters: number;
  areaSqM: number;
  colour?: string;
}

export interface RoadSegmentItem {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  cls: string;
}

export interface DecodedTileResult {
  buildings: DecodedBuilding[];
  roadSegments: RoadSegmentItem[];
}

function metersPerDegLon(lat: number): number {
  return METERS_PER_DEG_LAT * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
}

function pointToSegmentDistSqMeters(
  lon: number,
  lat: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const mLon = metersPerDegLon(lat);
  const px = (lon - ax) * mLon;
  const py = (lat - ay) * METERS_PER_DEG_LAT;
  const vx = (bx - ax) * mLon;
  const vy = (by - ay) * METERS_PER_DEG_LAT;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-6) return px * px + py * py;
  const t = Math.max(0, Math.min(1, (px * vx + py * vy) / lenSq));
  const dx = px - t * vx;
  const dy = py - t * vy;
  return dx * dx + dy * dy;
}

function ringAreaApproxSqMeters(ring: number[][]): number {
  if (ring.length < 3) return 0;
  const mLon = metersPerDegLon(ring[0][1]);
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0] * mLon;
    const yi = ring[i][1] * METERS_PER_DEG_LAT;
    const xj = ring[j][0] * mLon;
    const yj = ring[j][1] * METERS_PER_DEG_LAT;
    area += xj * yi - xi * yj;
  }
  return Math.abs(area) * 0.5;
}

function getRingInfo(ring: number[][]): {
  centroid: [number, number];
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
} | null {
  if (!ring || ring.length < 3) return null;
  let sumLon = 0;
  let sumLat = 0;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  const count =
    ring.length > 3 &&
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1]
      ? ring.length - 1
      : ring.length;
  for (let i = 0; i < count; i++) {
    const lon = ring[i][0];
    const lat = ring[i][1];
    sumLon += lon;
    sumLat += lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return {
    centroid: [sumLon / count, sumLat / count],
    minLon,
    maxLon,
    minLat,
    maxLat,
  };
}

export function decodeZ14TileBuffer(
  buf: ArrayBuffer,
  x: number,
  y: number,
  zoom: number,
  coverageCenter: [number, number]
): DecodedTileResult {
  const tile = new VectorTile(
    new PbfReader(new Uint8Array(buf)) as unknown as ConstructorParameters<
      typeof VectorTile
    >[0]
  );

  const roadSegments: RoadSegmentItem[] = [];
  const tileRoadGrid = new SpatialGrid<RoadSegmentItem>(0.0005);

  const tLayer = tile.layers.transportation;
  if (tLayer) {
    for (let i = 0; i < tLayer.length; i++) {
      const rf = tLayer.feature(i);
      const cls = String(rf.properties?.class ?? "");
      if (!ROAD_CLASSES_FOR_CLEARANCE.has(cls)) continue;
      const gj = rf.toGeoJSON(x, y, zoom);
      const g = gj.geometry;
      const lines =
        g.type === "LineString"
          ? [g.coordinates]
          : g.type === "MultiLineString"
            ? g.coordinates
            : [];

      for (const line of lines) {
        for (let li = 0; li < line.length - 1; li++) {
          const a = line[li];
          const b = line[li + 1];
          const segItem: RoadSegmentItem = {
            ax: a[0],
            ay: a[1],
            bx: b[0],
            by: b[1],
            minLon: Math.min(a[0], b[0]),
            maxLon: Math.max(a[0], b[0]),
            minLat: Math.min(a[1], b[1]),
            maxLat: Math.max(a[1], b[1]),
            cls,
          };
          roadSegments.push(segItem);
          tileRoadGrid.insertBBox(
            segItem.minLon,
            segItem.maxLon,
            segItem.minLat,
            segItem.maxLat,
            segItem
          );
        }
      }
    }
  }

  const buildings: DecodedBuilding[] = [];
  const bLayer = tile.layers.building;
  if (bLayer) {
    for (let i = 0; i < bLayer.length; i++) {
      const bf = bLayer.feature(i);
      const props = bf.properties;
      if (props?.hide_3d === true || props?.hide_3d === 1) continue;

      const rawBase = Number(props?.render_min_height ?? 0);
      const baseMeters = Number.isFinite(rawBase) ? Math.max(0, rawBase) : 0;

      const rawHeight = Number(props?.render_height ?? 12);
      const heightMeters = Number.isFinite(rawHeight) ? rawHeight : 12;
      if (heightMeters - baseMeters < 2.5) continue;

      const colour =
        typeof props?.colour === "string" ? props.colour : undefined;

      const gj = bf.toGeoJSON(x, y, zoom);
      const g = gj.geometry;
      const polys =
        g.type === "Polygon"
          ? [g.coordinates]
          : g.type === "MultiPolygon"
            ? g.coordinates
            : [];

      for (const poly of polys) {
        if (!poly.length || poly[0].length < 3) continue;
        const info = getRingInfo(poly[0]);
        if (!info) continue;
        const { centroid } = info;
        if (distanceMeters(coverageCenter, centroid) > CITY_RADIUS_METERS) {
          continue;
        }

        const areaSqM = ringAreaApproxSqMeters(poly[0]);
        if (
          baseMeters < 1 &&
          heightMeters <= 5.5 &&
          areaSqM < 120 &&
          roadSegments.length > 0
        ) {
          const nearbyRoads = tileRoadGrid.queryPoint(
            centroid[0],
            centroid[1],
            0.0001
          );
          let onRoad = false;
          for (let ri = 0; ri < nearbyRoads.length; ri++) {
            const rs = nearbyRoads[ri];
            if (
              rs.maxLon + 0.0001 < centroid[0] ||
              rs.minLon - 0.0001 > centroid[0] ||
              rs.maxLat + 0.0001 < centroid[1] ||
              rs.minLat - 0.0001 > centroid[1]
            ) {
              continue;
            }
            if (
              pointToSegmentDistSqMeters(
                centroid[0],
                centroid[1],
                rs.ax,
                rs.ay,
                rs.bx,
                rs.by
              ) <= ROAD_CLEARANCE_METERS_SQ
            ) {
              onRoad = true;
              break;
            }
          }
          if (onRoad) continue;
        }

        const bKey = `${Math.round(centroid[0] * 1e5)}_${Math.round(
          centroid[1] * 1e5
        )}_${Math.round(baseMeters)}_${Math.round(heightMeters)}_${poly[0].length}`;

        buildings.push({
          key: bKey,
          centroidLon: centroid[0],
          centroidLat: centroid[1],
          minLon: info.minLon,
          maxLon: info.maxLon,
          minLat: info.minLat,
          maxLat: info.maxLat,
          rings: poly,
          heightMeters,
          baseMeters,
          areaSqM,
          colour,
        });
      }
    }
  }

  return { buildings, roadSegments };
}
