import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MELBOURNE_CBD_VIEW } from "@/lib/map-style";

const MIN_3D_ZOOM = 14.1;
const MAX_BUILDINGS = 950;
const MAX_TREES = 400;
const SENSOR_RADIUS_METERS = 1000;
const SENSOR_RADIUS_SQ = SENSOR_RADIUS_METERS * SENSOR_RADIUS_METERS;
const METERS_PER_DEG_LAT = 111_320;
const METERS_PER_DEG_LON = 111_320 * 0.79; // cos(-37.81 deg) for Melbourne

export interface SensorPoint {
  lat: number;
  lon: number;
}

// Deterministic pseudo-random helper in [0, 1)
function hash01(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// Point-in-ring test for placing trees inside park/landuse polygons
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

export function createCartoonBuildingsLayer(): maplibregl.CustomLayerInterface & {
  syncBuildings: (map: maplibregl.Map) => void;
  setSensorPoints: (points: SensorPoint[]) => void;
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

  // Single merged Mesh + single merged LineSegments (only 2 draw calls for ALL buildings!)
  let mergedBuildingMesh: THREE.Mesh | null = null;
  let mergedEdgeLines: THREE.LineSegments | null = null;

  // Instanced 3D Trees (2 draw calls total for all vegetation)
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
  let lastViewSignature = "";
  let sensorPoints: SensorPoint[] = [];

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
    for (const coord of ring) {
      if (coord.length < 2) continue;
      const [mx, my] = lngLatToMeters(coord[0], coord[1]);
      pts.push(new THREE.Vector2(mx, my));
    }
    return pts;
  }

  function buildExtrudedBuilding(
    rings: number[][][],
    heightMeters: number,
    baseMeters: number,
    seenKeys: Set<string>,
    buildingGeos: THREE.BufferGeometry[],
    edgeGeos: THREE.BufferGeometry[]
  ) {
    if (!rings.length || rings[0].length < 3) return;
    const first = rings[0][0];
    const key = `${Math.round(first[0] * 1e5)}_${Math.round(
      first[1] * 1e5
    )}_${Math.round(heightMeters)}_${rings[0].length}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const outerPts = ringToMeterPoints(rings[0]);
    if (outerPts.length < 3) return;

    const shape = new THREE.Shape(outerPts);
    for (let i = 1; i < rings.length; i++) {
      const holePts = ringToMeterPoints(rings[i]);
      if (holePts.length >= 3) {
        shape.holes.push(new THREE.Path(holePts));
      }
    }

    const depth = Math.max(2, heightMeters - baseMeters);
    const baseZ = Math.max(0, baseMeters);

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

            const screenPt = map.project([jLon, jLat]);
            const blocked = map.queryRenderedFeatures(screenPt, {
              layers: [
                "water",
                "road-fill-major",
                "road-fill-minor",
                "road-casing-major",
                "road-casing-minor",
              ],
            });
            if (blocked.length > 0) continue;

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
    const zoom = map.getZoom();
    if (zoom < MIN_3D_ZOOM) {
      is3DVisible = false;
      map.triggerRepaint();
      return;
    }
    is3DVisible = true;

    // Query buildings inside the visible frustum, skipping the far horizon strip on grazing angles
    const canvas = map.getCanvas();
    const w = canvas.clientWidth || canvas.width;
    const h = canvas.clientHeight || canvas.height;
    const horizonTop = map.getPitch() > 45 ? Math.round(h * 0.14) : 0;

    const features = map.queryRenderedFeatures(
      [
        [0, horizonTop],
        [w, h],
      ],
      { layers: ["building-query"] }
    );

    const center = map.getCenter();
    const sig = `${features.length}_${center.lng.toFixed(4)}_${center.lat.toFixed(
      4
    )}_${zoom.toFixed(2)}_${Math.round(map.getBearing())}_${Math.round(
      map.getPitch()
    )}`;
    if (sig === lastViewSignature && mergedBuildingMesh) {
      return;
    }
    lastViewSignature = sig;

    // Prioritize closest buildings to camera center & enforce view-distance cutoff
    const maxRadiusDeg = Math.max(0.0045, 0.011 * Math.pow(2, 15.5 - zoom));
    const maxDistSq = maxRadiusDeg * maxRadiusDeg;

    const candidates: {
      feature: maplibregl.MapGeoJSONFeature;
      distSq: number;
    }[] = [];

    for (const f of features) {
      const geom = f.geometry;
      let firstCoord: number[] | undefined;
      if (geom.type === "Polygon") {
        firstCoord = geom.coordinates[0]?.[0];
      } else if (geom.type === "MultiPolygon") {
        firstCoord = geom.coordinates[0]?.[0]?.[0];
      }
      if (!firstCoord) continue;

      const dLon = firstCoord[0] - center.lng;
      const dLat = firstCoord[1] - center.lat;
      const distSq = dLon * dLon + dLat * dLat;
      if (
        distSq <= maxDistSq &&
        isWithinSensorRadius(firstCoord[0], firstCoord[1])
      ) {
        candidates.push({ feature: f, distSq });
      }
    }

    candidates.sort((a, b) => a.distSq - b.distSq);
    const limited = candidates.slice(0, MAX_BUILDINGS);

    const seenKeys = new Set<string>();
    const buildingGeos: THREE.BufferGeometry[] = [];
    const edgeGeos: THREE.BufferGeometry[] = [];

    for (const { feature: f } of limited) {
      const props = f.properties as Record<string, unknown> | undefined;
      const rawHeight = Number(props?.render_height ?? 12);
      const rawBase = Number(props?.render_min_height ?? 0);
      const heightMeters = Number.isFinite(rawHeight) ? rawHeight : 12;
      const baseMeters = Number.isFinite(rawBase) ? rawBase : 0;

      const geom = f.geometry;
      if (geom.type === "Polygon") {
        buildExtrudedBuilding(
          geom.coordinates,
          heightMeters,
          baseMeters,
          seenKeys,
          buildingGeos,
          edgeGeos
        );
      } else if (geom.type === "MultiPolygon") {
        for (const poly of geom.coordinates) {
          buildExtrudedBuilding(
            poly,
            heightMeters,
            baseMeters,
            seenKeys,
            buildingGeos,
            edgeGeos
          );
        }
      }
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

  return {
    id: "cartoon-3d-buildings",
    type: "custom",
    renderingMode: "3d",
    syncBuildings,
    setSensorPoints,

    onAdd(map, gl) {
      renderer = new THREE.WebGLRenderer({
        canvas: map.getCanvas(),
        context: gl,
        antialias: true,
      });
      renderer.autoClear = false;
    },

    render(_gl, options) {
      if (!renderer || !is3DVisible) return;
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
      scene.clear();
      renderer = null;
    },
  };
}
