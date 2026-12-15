import * as maplibregl from "maplibre-gl";
import { PbfReader } from "pbf";
import { VectorTile } from "@mapbox/vector-tile";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MELBOURNE_CBD_VIEW } from "@/lib/map-style";

const TILE_JSON_URL = "https://tiles.openfreemap.org/planet";
const SOURCE_ZOOM = 14;
const MIN_3D_ZOOM = 14.1;
const MAX_BUILDINGS = 1600;
const MAX_TREES = 400;
const SENSOR_RADIUS_METERS = 1050;
const SENSOR_RADIUS_SQ = SENSOR_RADIUS_METERS * SENSOR_RADIUS_METERS;
const METERS_PER_DEG_LAT = 111_320;
const METERS_PER_DEG_LON = 111_320 * 0.79; // cos(-37.81 deg) for Melbourne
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

export interface SensorPoint {
  lat: number;
  lon: number;
}

interface DecodedBuilding {
  key: string;
  centroidLon: number;
  centroidLat: number;
  rings: number[][][];
  heightMeters: number;
  baseMeters: number;
}

function hash01(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function pointInRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointToSegmentDistSqMeters(
  lon: number,
  lat: number,
  a: number[],
  b: number[]
): number {
  const px = (lon - a[0]) * METERS_PER_DEG_LON;
  const py = (lat - a[1]) * METERS_PER_DEG_LAT;
  const vx = (b[0] - a[0]) * METERS_PER_DEG_LON;
  const vy = (b[1] - a[1]) * METERS_PER_DEG_LAT;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-6) return px * px + py * py;
  const t = Math.max(0, Math.min(1, (px * vx + py * vy) / lenSq));
  const dx = px - t * vx;
  const dy = py - t * vy;
  return dx * dx + dy * dy;
}

function ringAreaApproxSqMeters(ring: number[][]): number {
  if (ring.length < 3) return 0;
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0] * METERS_PER_DEG_LON;
    const yi = ring[i][1] * METERS_PER_DEG_LAT;
    const xj = ring[j][0] * METERS_PER_DEG_LON;
    const yj = ring[j][1] * METERS_PER_DEG_LAT;
    area += xj * yi - xi * yj;
  }
  return Math.abs(area) * 0.5;
}

function getRingCentroid(ring: number[][]): [number, number] | null {
  if (!ring || ring.length < 3) return null;
  let sumLon = 0;
  let sumLat = 0;
  const count =
    ring.length > 3 &&
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1]
      ? ring.length - 1
      : ring.length;
  for (let i = 0; i < count; i++) {
    sumLon += ring[i][0];
    sumLat += ring[i][1];
  }
  return [sumLon / count, sumLat / count];
}

function lonToTileX(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * (1 << z));
}

function latToTileY(lat: number, z: number): number {
  const sin = Math.sin((lat * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  return Math.floor(y * (1 << z));
}

export function createCartoonBuildingsLayer(): maplibregl.CustomLayerInterface & {
  syncBuildings: (map: maplibregl.Map) => void;
  setSensorPoints: (points: SensorPoint[]) => void;
  setEnabled: (enabled: boolean) => void;
} {
  let renderer: THREE.WebGLRenderer | null = null;
  const camera = new THREE.Camera();
  const scene = new THREE.Scene();

  const origin = maplibregl.MercatorCoordinate.fromLngLat(
    MELBOURNE_CBD_VIEW.center,
    0
  );
  const meterScale = origin.meterInMercatorCoordinateUnits();
  const modelMatrix = new THREE.Matrix4()
    .makeTranslation(origin.x, origin.y, 0)
    .scale(new THREE.Vector3(meterScale, meterScale, meterScale));

  const hemiLight = new THREE.HemisphereLight(0xffffff, 0xd8dee6, 2.35);
  const sunLight = new THREE.DirectionalLight(0xfffdf7, 1.35);
  sunLight.position.set(160, -220, 320);
  scene.add(hemiLight);
  scene.add(sunLight);

  const whiteMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });

  const edgeMaterial = new THREE.LineBasicMaterial({
    color: 0x64748b,
    transparent: true,
    opacity: 0.72,
    depthFunc: THREE.LessEqualDepth,
  });

  let mergedBuildingMesh: THREE.Mesh | null = null;
  let mergedEdgeLines: THREE.LineSegments | null = null;

  // Instanced 3D Trees
  const trunkGeo = new THREE.CylinderGeometry(0.45, 0.7, 3.4, 6);
  trunkGeo.rotateX(Math.PI / 2);
  trunkGeo.translate(0, 0, 1.7);
  const trunkMat = new THREE.MeshLambertMaterial({ color: 0x8b6f56 });
  const trunkInstanced = new THREE.InstancedMesh(
    trunkGeo,
    trunkMat,
    MAX_TREES
  );
  trunkInstanced.count = 0;
  trunkInstanced.frustumCulled = false;

  const canopyGeo = new THREE.IcosahedronGeometry(3.2, 1);
  canopyGeo.translate(0, 0, 5.4);
  const canopyMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const canopyInstanced = new THREE.InstancedMesh(
    canopyGeo,
    canopyMat,
    MAX_TREES
  );
  canopyInstanced.count = 0;
  canopyInstanced.frustumCulled = false;

  const treePalette = [
    new THREE.Color(0x6ab461),
    new THREE.Color(0x7ac36f),
    new THREE.Color(0x5ca354),
    new THREE.Color(0x88cc7c),
  ];

  scene.add(trunkInstanced);
  scene.add(canopyInstanced);

  let is3DVisible = true;
  let isEnabled = true;
  let lastViewSignature = "";
  let sensorPoints: SensorPoint[] = [];

  // Native z=14 unclipped building cache
  let tileUrlTemplate: string | null = null;
  let tileJsonPromise: Promise<string | null> | null = null;
  const loadedTileKeys = new Set<string>();
  const loadingTileKeys = new Set<string>();
  const decodedBuildings: DecodedBuilding[] = [];
  const seenBuildingKeys = new Set<string>();

  async function resolveTileTemplate(): Promise<string | null> {
    if (tileUrlTemplate) return tileUrlTemplate;
    if (!tileJsonPromise) {
      tileJsonPromise = fetch(TILE_JSON_URL)
        .then((r) => (r.ok ? r.json() : null))
        .then((json: { tiles?: string[] } | null) => {
          const tpl = json?.tiles?.[0] ?? null;
          tileUrlTemplate = tpl;
          return tpl;
        })
        .catch(() => null);
    }
    return tileJsonPromise;
  }

  async function loadZ14Tile(x: number, y: number, map: maplibregl.Map) {
    const tKey = `${SOURCE_ZOOM}/${x}/${y}`;
    if (loadedTileKeys.has(tKey) || loadingTileKeys.has(tKey)) return;
    loadingTileKeys.add(tKey);

    try {
      const tpl = await resolveTileTemplate();
      if (!tpl) return;
      const url = tpl
        .replace("{z}", String(SOURCE_ZOOM))
        .replace("{x}", String(x))
        .replace("{y}", String(y));

      const res = await fetch(url);
      if (!res.ok) return;
      const buf = await res.arrayBuffer();
      const tile = new VectorTile(
        new PbfReader(new Uint8Array(buf)) as unknown as ConstructorParameters<
          typeof VectorTile
        >[0]
      );

      // Extract walkable road centerlines from the same z=14 tile to filter road shelters
      const roadSegs: [number[], number[]][] = [];
      const tLayer = tile.layers.transportation;
      if (tLayer) {
        for (let i = 0; i < tLayer.length; i++) {
          const rf = tLayer.feature(i);
          const cls = String(rf.properties?.class ?? "");
          if (!ROAD_CLASSES_FOR_CLEARANCE.has(cls)) continue;
          const gj = rf.toGeoJSON(x, y, SOURCE_ZOOM);
          const g = gj.geometry;
          const lines =
            g.type === "LineString"
              ? [g.coordinates]
              : g.type === "MultiLineString"
                ? g.coordinates
                : [];
          for (const line of lines) {
            for (let li = 0; li < line.length - 1; li++) {
              roadSegs.push([line[li], line[li + 1]]);
            }
          }
        }
      }

      const bLayer = tile.layers.building;
      if (bLayer) {
        for (let i = 0; i < bLayer.length; i++) {
          const bf = bLayer.feature(i);
          const props = bf.properties;
          if (props?.hide_3d === true || props?.hide_3d === 1) continue;

          const rawBase = Number(props?.render_min_height ?? 0);
          if (Number.isFinite(rawBase) && rawBase >= 3) continue;
          const baseMeters = Number.isFinite(rawBase) ? rawBase : 0;

          const rawHeight = Number(props?.render_height ?? 12);
          const heightMeters = Number.isFinite(rawHeight) ? rawHeight : 12;

          const gj = bf.toGeoJSON(x, y, SOURCE_ZOOM);
          const g = gj.geometry;
          const polys =
            g.type === "Polygon"
              ? [g.coordinates]
              : g.type === "MultiPolygon"
                ? g.coordinates
                : [];

          for (const poly of polys) {
            if (!poly.length || poly[0].length < 3) continue;
            const centroid = getRingCentroid(poly[0]);
            if (!centroid) continue;

            const areaSqM = ringAreaApproxSqMeters(poly[0]);
            if (heightMeters <= 5.5 && areaSqM < 120 && roadSegs.length > 0) {
              let onRoad = false;
              for (const [ra, rb] of roadSegs) {
                if (
                  Math.max(ra[0], rb[0]) + 0.0001 < centroid[0] ||
                  Math.min(ra[0], rb[0]) - 0.0001 > centroid[0] ||
                  Math.max(ra[1], rb[1]) + 0.0001 < centroid[1] ||
                  Math.min(ra[1], rb[1]) - 0.0001 > centroid[1]
                ) {
                  continue;
                }
                if (
                  pointToSegmentDistSqMeters(centroid[0], centroid[1], ra, rb) <=
                  ROAD_CLEARANCE_METERS_SQ
                ) {
                  onRoad = true;
                  break;
                }
              }
              if (onRoad) continue;
            }

            const bKey = `${Math.round(centroid[0] * 1e5)}_${Math.round(
              centroid[1] * 1e5
            )}_${Math.round(heightMeters)}_${poly[0].length}`;
            if (seenBuildingKeys.has(bKey)) continue;
            seenBuildingKeys.add(bKey);

            decodedBuildings.push({
              key: bKey,
              centroidLon: centroid[0],
              centroidLat: centroid[1],
              rings: poly,
              heightMeters,
              baseMeters,
            });
          }
        }
      }

      loadedTileKeys.add(tKey);
      lastViewSignature = "";
      syncBuildings(map);
    } finally {
      loadingTileKeys.delete(tKey);
    }
  }

  function ensureTilesForBounds(
    west: number,
    south: number,
    east: number,
    north: number,
    map: maplibregl.Map
  ) {
    const xMin = lonToTileX(west, SOURCE_ZOOM);
    const xMax = lonToTileX(east, SOURCE_ZOOM);
    const yMin = latToTileY(north, SOURCE_ZOOM);
    const yMax = latToTileY(south, SOURCE_ZOOM);

    for (let tx = xMin; tx <= xMax; tx++) {
      for (let ty = yMin; ty <= yMax; ty++) {
        const key = `${SOURCE_ZOOM}/${tx}/${ty}`;
        if (!loadedTileKeys.has(key) && !loadingTileKeys.has(key)) {
          void loadZ14Tile(tx, ty, map);
        }
      }
    }
  }

  function isWithinSensorRadius(lon: number, lat: number): boolean {
    if (sensorPoints.length === 0) return true;
    for (const s of sensorPoints) {
      const dLat = (lat - s.lat) * METERS_PER_DEG_LAT;
      const dLon = (lon - s.lon) * METERS_PER_DEG_LON;
      if (dLat * dLat + dLon * dLon <= SENSOR_RADIUS_SQ) {
        return true;
      }
    }
    return false;
  }

  function lngLatToMeters(lon: number, lat: number): [number, number] {
    const mc = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
    return [(mc.x - origin.x) / meterScale, (mc.y - origin.y) / meterScale];
  }

  function ringToMeterPoints(ring: number[][]): THREE.Vector2[] {
    const pts: THREE.Vector2[] = [];
    const end =
      ring.length > 3 &&
      ring[0][0] === ring[ring.length - 1][0] &&
      ring[0][1] === ring[ring.length - 1][1]
        ? ring.length - 1
        : ring.length;

    for (let i = 0; i < end; i++) {
      const coord = ring[i];
      if (coord.length < 2) continue;
      const [mx, my] = lngLatToMeters(coord[0], coord[1]);
      // Skip micro-duplicate vertices (< 0.15m) that can break earcut triangulation
      if (pts.length > 0) {
        const prev = pts[pts.length - 1];
        if (Math.hypot(mx - prev.x, my - prev.y) < 0.15) continue;
      }
      pts.push(new THREE.Vector2(mx, my));
    }
    return pts;
  }

  function buildExtrudedBuilding(
    b: DecodedBuilding,
    buildingGeos: THREE.BufferGeometry[],
    edgeGeos: THREE.BufferGeometry[]
  ) {
    const outerPts = ringToMeterPoints(b.rings[0]);
    if (outerPts.length < 3) return;

    const shape = new THREE.Shape(outerPts);
    for (let i = 1; i < b.rings.length; i++) {
      const holePts = ringToMeterPoints(b.rings[i]);
      if (holePts.length >= 3) {
        shape.holes.push(new THREE.Path(holePts));
      }
    }

    const depth = Math.max(2, b.heightMeters - b.baseMeters);
    const baseZ = Math.max(0, b.baseMeters);

    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: false,
      curveSegments: 1,
    });
    geometry.deleteAttribute("uv");

    if (baseZ > 0) {
      geometry.translate(0, 0, baseZ);
    }

    const edgesGeo = new THREE.EdgesGeometry(geometry, 15);
    buildingGeos.push(geometry);
    edgeGeos.push(edgesGeo);
  }

  function disposeMergedBuildings() {
    if (mergedBuildingMesh) {
      scene.remove(mergedBuildingMesh);
      mergedBuildingMesh.geometry.dispose();
      mergedBuildingMesh = null;
    }
    if (mergedEdgeLines) {
      scene.remove(mergedEdgeLines);
      mergedEdgeLines.geometry.dispose();
      mergedEdgeLines = null;
    }
  }

  function syncTrees(
    map: maplibregl.Map,
    bounds: { west: number; east: number; south: number; north: number }
  ) {
    const parkFeatures = map.querySourceFeatures("openmaptiles", {
      sourceLayer: "park",
    });
    const landcoverFeatures = map
      .querySourceFeatures("openmaptiles", { sourceLayer: "landcover" })
      .filter((f) => {
        const cls = String(
          (f.properties as Record<string, unknown> | undefined)?.class ?? ""
        );
        return ["grass", "wood", "forest"].includes(cls);
      });
    const landuseFeatures = map
      .querySourceFeatures("openmaptiles", { sourceLayer: "landuse" })
      .filter((f) => {
        const cls = String(
          (f.properties as Record<string, unknown> | undefined)?.class ?? ""
        );
        return ["park", "grass", "wood", "forest", "cemetery", "pitch"].includes(
          cls
        );
      });

    const greenFeatures = [
      ...parkFeatures,
      ...landcoverFeatures,
      ...landuseFeatures,
    ];
    const blockerLayers = [
      "water",
      "road-fill-major",
      "road-fill-minor",
      "road-casing-major",
      "road-casing-minor",
    ].filter((id) => Boolean(map.getLayer(id)));

    const dummy = new THREE.Object3D();
    let treeCount = 0;
    const placedKeys = new Set<string>();

    for (const f of greenFeatures) {
      if (treeCount >= MAX_TREES) break;

      const rings =
        f.geometry.type === "Polygon"
          ? [f.geometry.coordinates[0]]
          : f.geometry.type === "MultiPolygon"
            ? f.geometry.coordinates.map((p) => p[0])
            : [];

      for (const ring of rings) {
        if (!ring || ring.length < 3 || treeCount >= MAX_TREES) continue;

        let minLon = Infinity;
        let maxLon = -Infinity;
        let minLat = Infinity;
        let maxLat = -Infinity;
        for (const c of ring) {
          if (c[0] < minLon) minLon = c[0];
          if (c[0] > maxLon) maxLon = c[0];
          if (c[1] < minLat) minLat = c[1];
          if (c[1] > maxLat) maxLat = c[1];
        }

        const cWest = Math.max(minLon, bounds.west);
        const cEast = Math.min(maxLon, bounds.east);
        const cSouth = Math.max(minLat, bounds.south);
        const cNorth = Math.min(maxLat, bounds.north);
        if (cWest >= cEast || cSouth >= cNorth) continue;

        const step = 0.00028;
        const startLon = Math.floor(cWest / step) * step;
        const startLat = Math.floor(cSouth / step) * step;

        for (let lon = startLon; lon <= cEast; lon += step) {
          for (let lat = startLat; lat <= cNorth; lat += step) {
            if (treeCount >= MAX_TREES) break;
            const seed = Math.round(lon * 1e5) * 31 + Math.round(lat * 1e5);
            const jLon = lon + (hash01(seed) - 0.5) * step * 0.7;
            const jLat = lat + (hash01(seed + 7) - 0.5) * step * 0.7;

            if (!pointInRing(jLon, jLat, ring)) continue;

            if (blockerLayers.length > 0) {
              const screenPt = map.project([jLon, jLat]);
              const blocked = map.queryRenderedFeatures(screenPt, {
                layers: blockerLayers,
              });
              if (blocked.length > 0) continue;
            }

            const tKey = `${Math.round(jLon * 1e5)}_${Math.round(jLat * 1e5)}`;
            if (placedKeys.has(tKey)) continue;
            placedKeys.add(tKey);

            const [mx, my] = lngLatToMeters(jLon, jLat);
            const scale = 0.75 + hash01(seed + 13) * 0.6;
            dummy.position.set(mx, my, 0);
            dummy.scale.set(scale, scale, scale);
            dummy.rotation.z = hash01(seed + 19) * Math.PI * 2;
            dummy.updateMatrix();

            trunkInstanced.setMatrixAt(treeCount, dummy.matrix);
            canopyInstanced.setMatrixAt(treeCount, dummy.matrix);
            canopyInstanced.setColorAt(
              treeCount,
              treePalette[Math.floor(hash01(seed + 23) * treePalette.length)]
            );
            treeCount++;
          }
        }
      }
    }

    trunkInstanced.count = treeCount;
    canopyInstanced.count = treeCount;
    trunkInstanced.instanceMatrix.needsUpdate = true;
    canopyInstanced.instanceMatrix.needsUpdate = true;
    if (canopyInstanced.instanceColor) {
      canopyInstanced.instanceColor.needsUpdate = true;
    }
  }

  function syncBuildings(map: maplibregl.Map) {
    if (!isEnabled) {
      is3DVisible = false;
      map.triggerRepaint();
      return;
    }
    const zoom = map.getZoom();
    if (zoom < MIN_3D_ZOOM) {
      is3DVisible = false;
      map.triggerRepaint();
      return;
    }
    is3DVisible = true;

    const center = map.getCenter();
    const maxRadiusDeg = Math.max(0.007, 0.014 * Math.pow(2, 15.5 - zoom));
    ensureTilesForBounds(
      center.lng - maxRadiusDeg,
      center.lat - maxRadiusDeg,
      center.lng + maxRadiusDeg,
      center.lat + maxRadiusDeg,
      map
    );

    const sig = `${decodedBuildings.length}_${loadedTileKeys.size}_${center.lng.toFixed(
      3
    )}_${center.lat.toFixed(3)}_${zoom.toFixed(1)}_${sensorPoints.length}`;
    if (sig === lastViewSignature && mergedBuildingMesh) {
      return;
    }
    lastViewSignature = sig;

    const maxDistSq = maxRadiusDeg * maxRadiusDeg;
    const candidates: { b: DecodedBuilding; distSq: number }[] = [];

    for (const b of decodedBuildings) {
      const dLon = b.centroidLon - center.lng;
      const dLat = b.centroidLat - center.lat;
      const distSq = dLon * dLon + dLat * dLat;
      if (
        distSq <= maxDistSq &&
        isWithinSensorRadius(b.centroidLon, b.centroidLat)
      ) {
        candidates.push({ b, distSq });
      }
    }

    candidates.sort((a, b) => a.distSq - b.distSq);
    const limited = candidates.slice(0, MAX_BUILDINGS);

    const buildingGeos: THREE.BufferGeometry[] = [];
    const edgeGeos: THREE.BufferGeometry[] = [];

    for (const { b } of limited) {
      buildExtrudedBuilding(b, buildingGeos, edgeGeos);
    }

    disposeMergedBuildings();

    if (buildingGeos.length > 0) {
      const mergedMeshGeo = mergeGeometries(buildingGeos, false);
      const mergedEdgeGeo = mergeGeometries(edgeGeos, false);

      for (const g of buildingGeos) g.dispose();
      for (const g of edgeGeos) g.dispose();

      if (mergedMeshGeo) {
        mergedBuildingMesh = new THREE.Mesh(mergedMeshGeo, whiteMaterial);
        mergedBuildingMesh.renderOrder = 0;
        mergedBuildingMesh.frustumCulled = false;
        scene.add(mergedBuildingMesh);
      }
      if (mergedEdgeGeo) {
        mergedEdgeLines = new THREE.LineSegments(mergedEdgeGeo, edgeMaterial);
        mergedEdgeLines.renderOrder = 1;
        mergedEdgeLines.frustumCulled = false;
        scene.add(mergedEdgeLines);
      }
    }

    const mapBounds = map.getBounds();
    syncTrees(map, {
      west: mapBounds.getWest(),
      east: mapBounds.getEast(),
      south: mapBounds.getSouth(),
      north: mapBounds.getNorth(),
    });

    map.triggerRepaint();
  }

  function setSensorPoints(points: SensorPoint[]) {
    sensorPoints = points;
    lastViewSignature = "";
  }

  function setEnabled(enabled: boolean) {
    isEnabled = enabled;
    if (!enabled) {
      is3DVisible = false;
    } else {
      lastViewSignature = "";
    }
  }

  return {
    id: "cartoon-3d-buildings",
    type: "custom",
    renderingMode: "3d",
    syncBuildings,
    setSensorPoints,
    setEnabled,

    onAdd(map, gl) {
      renderer = new THREE.WebGLRenderer({
        canvas: map.getCanvas(),
        context: gl,
        antialias: true,
      });
      renderer.autoClear = false;
    },

    render(_gl, options) {
      if (!renderer || !is3DVisible || !isEnabled) return;
      const matrix = options.defaultProjectionData.mainMatrix;
      camera.projectionMatrix = new THREE.Matrix4()
        .fromArray(matrix)
        .multiply(modelMatrix);

      renderer.resetState();
      renderer.render(scene, camera);
    },

    onRemove() {
      disposeMergedBuildings();
      whiteMaterial.dispose();
      edgeMaterial.dispose();
      trunkGeo.dispose();
      trunkMat.dispose();
      canopyGeo.dispose();
      canopyMat.dispose();
      decodedBuildings.length = 0;
      seenBuildingKeys.clear();
      loadedTileKeys.clear();
      scene.clear();
      renderer = null;
    },
  };
}
