import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MELBOURNE_CBD_VIEW } from "@/lib/map-style";
import type { WeightedStreetPath } from "@/lib/street-network";

const MAX_STICKMEN = 120_000;

interface MeterPath {
  points: [number, number][];
  cumLengths: number[];
  totalLengthMeters: number;
  midX: number;
  midY: number;
  halfSpan: number;
}

interface StickmanAgent {
  path: MeterPath;
  distAlong: number;
  dir: 1 | -1;
  speed: number;
  lateralOffset: number;
  phase: number;
  baseScale: number;
  segHint: number;
  activationThreshold: number;
  fade: number;
}

interface AgentGroup {
  path: MeterPath;
  agents: StickmanAgent[];
}

interface PathSample {
  x: number;
  y: number;
  cosH: number;
  sinH: number;
  nx: number;
  ny: number;
}

function hash01(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Lean ~84-triangle human walking silhouette (~6.0m tall at scale 1)
 * shared by all instances; indexed vertices avoid redundant vertex processing.
 */
function buildWalkingPersonGeometry(strideSign: 1 | -1): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Head
  const head = new THREE.SphereGeometry(0.65, 6, 4);
  head.translate(0.1, 0, 5.4);
  parts.push(head);

  // Torso
  const torso = new THREE.CylinderGeometry(0.52, 0.36, 2.0, 5);
  torso.rotateX(Math.PI / 2);
  torso.translate(0, 0, 3.6);
  parts.push(torso);

  // Hip-pivoted striding legs
  const legLen = 2.4;
  const hipZ = 2.55;
  const legAngle = 0.52 * strideSign;

  const leftLeg = new THREE.CylinderGeometry(0.17, 0.12, legLen, 4);
  leftLeg.rotateX(Math.PI / 2);
  leftLeg.translate(0, 0, -legLen * 0.5);
  leftLeg.rotateY(legAngle);
  leftLeg.translate(0, -0.26, hipZ);
  parts.push(leftLeg);

  const rightLeg = new THREE.CylinderGeometry(0.17, 0.12, legLen, 4);
  rightLeg.rotateX(Math.PI / 2);
  rightLeg.translate(0, 0, -legLen * 0.5);
  rightLeg.rotateY(-legAngle);
  rightLeg.translate(0, 0.26, hipZ);
  parts.push(rightLeg);

  // Shoulder-pivoted swinging arms
  const armLen = 1.8;
  const shoulderZ = 4.45;
  const armAngle = -0.48 * strideSign;

  const leftArm = new THREE.CylinderGeometry(0.13, 0.1, armLen, 4);
  leftArm.rotateX(Math.PI / 2);
  leftArm.translate(0, 0, -armLen * 0.5);
  leftArm.rotateY(armAngle);
  leftArm.translate(0, -0.64, shoulderZ);
  parts.push(leftArm);

  const rightArm = new THREE.CylinderGeometry(0.13, 0.1, armLen, 4);
  rightArm.rotateX(Math.PI / 2);
  rightArm.translate(0, 0, -armLen * 0.5);
  rightArm.rotateY(-armAngle);
  rightArm.translate(0, 0.64, shoulderZ);
  parts.push(rightArm);

  // Keep the indices: expanding every triangle repeats vertex work for every person.
  for (const part of parts) {
    part.deleteAttribute("uv");
    part.deleteAttribute("normal");
  }
  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  return merged ?? new THREE.BufferGeometry();
}

function samplePolylineFast(
  agent: StickmanAgent,
  distance: number,
  result: PathSample
): void {
  const { points, cumLengths, totalLengthMeters } = agent.path;
  const clamped = Math.max(0, Math.min(totalLengthMeters, distance));

  let segIdx = agent.segHint;
  if (segIdx < 0 || segIdx >= cumLengths.length - 1) segIdx = 0;

  while (segIdx < cumLengths.length - 2 && cumLengths[segIdx + 1] < clamped) {
    segIdx++;
  }
  while (segIdx > 0 && cumLengths[segIdx] > clamped) {
    segIdx--;
  }
  agent.segHint = segIdx;

  const d0 = cumLengths[segIdx];
  const d1 = cumLengths[segIdx + 1] ?? d0 + 1;
  const t = d1 > d0 ? (clamped - d0) / (d1 - d0) : 0;

  const p0 = points[segIdx];
  const p1 = points[segIdx + 1] ?? p0;

  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const len = Math.max(0.01, Math.hypot(dx, dy));
  const invLen = 1 / len;
  const ux = dx * invLen;
  const uy = dy * invLen;

  result.x = p0[0] + dx * t;
  result.y = p0[1] + dy * t;
  result.cosH = agent.dir === 1 ? ux : -ux;
  result.sinH = agent.dir === 1 ? uy : -uy;
  result.nx = -uy;
  result.ny = ux;
}

export function createPedestrianStickmenLayer(
  initialCenter: [number, number] = MELBOURNE_CBD_VIEW.center
): maplibregl.CustomLayerInterface & {
  setPaths: (
    paths: WeightedStreetPath[],
    dataKey: string,
    totalCount: number,
    densityScale: number
  ) => void;
  setLiveCount: (liveTotalCount: number, densityScale: number) => void;
  syncView: (map: maplibregl.Map) => void;
  setEnabled: (enabled: boolean) => void;
  setOrigin: (center: [number, number]) => void;
  setNightMode: (isNight: boolean) => void;
} {
  let renderer: THREE.WebGLRenderer | null = null;
  let mapRef: maplibregl.Map | null = null;
  const camera = new THREE.Camera();
  const scene = new THREE.Scene();

  let originCenter: [number, number] = initialCenter;
  let origin = maplibregl.MercatorCoordinate.fromLngLat(originCenter, 0);
  let meterScale = origin.meterInMercatorCoordinateUnits();
  let modelMatrix = new THREE.Matrix4()
    .makeTranslation(origin.x, origin.y, 0)
    .scale(new THREE.Vector3(meterScale, meterScale, meterScale));

  const material = new THREE.MeshBasicMaterial({
    color: 0x18181b,
    side: THREE.DoubleSide,
  });

  const poseAGeo = buildWalkingPersonGeometry(1);
  const poseBGeo = buildWalkingPersonGeometry(-1);

  const instancedPoseA = new THREE.InstancedMesh(
    poseAGeo,
    material,
    MAX_STICKMEN
  );
  const instancedPoseB = new THREE.InstancedMesh(
    poseBGeo,
    material,
    MAX_STICKMEN
  );
  instancedPoseA.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  instancedPoseB.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  instancedPoseA.count = 0;
  instancedPoseB.count = 0;
  instancedPoseA.frustumCulled = false;
  instancedPoseB.frustumCulled = false;

  scene.add(instancedPoseA);
  scene.add(instancedPoseB);

  let enabled = false;
  let agents: StickmanAgent[] = [];
  let groups: AgentGroup[] = [];
  let simulationTime = 0;
  const sample: PathSample = { x: 0, y: 0, cosH: 1, sinH: 0, nx: 0, ny: 1 };
  const viewFrustum = new THREE.Frustum();
  // Includes the full height and width of either walking pose.
  const personBounds = new THREE.Sphere(new THREE.Vector3(), 5);
  let currentSig = "";
  let poolMaxTotal = 1;
  let targetActiveRatio = 1;
  let viewX = 0;
  let viewY = 0;
  let viewRadiusMeters = 500;
  let viewVisibleByZoom = true;
  let lastFrameMs = 0;

  function lngLatToMeters(lon: number, lat: number): [number, number] {
    const mc = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
    return [(mc.x - origin.x) / meterScale, (mc.y - origin.y) / meterScale];
  }

  function setPaths(
    paths: WeightedStreetPath[],
    dataKey: string,
    totalCount: number,
    densityScale: number
  ) {
    const clampedScale = Math.max(0.05, Math.min(1, densityScale));
    const sig = `${dataKey}_${clampedScale.toFixed(2)}`;
    // Prevent rollback on camera pan/idle when data + density haven't changed
    if (sig === currentSig && agents.length > 0) {
      return;
    }
    currentSig = sig;
    poolMaxTotal = Math.max(1, totalCount);
    targetActiveRatio = 1;

    if (paths.length === 0 || totalCount <= 0) {
      agents = [];
      groups = [];
      instancedPoseA.count = 0;
      instancedPoseB.count = 0;
      return;
    }

    const totalWeight = paths.reduce(
      (sum, p) =>
        sum +
        Math.pow(p.avgIntensity, 1.2) * Math.min(p.totalLengthMeters, 280),
      0
    );
    if (totalWeight <= 0) {
      agents = [];
      groups = [];
      return;
    }

    // Real 1:1 count at densityScale = 1, reducible down to 5% for performance
    const targetTotal = Math.min(
      MAX_STICKMEN,
      Math.max(1, Math.round(totalCount * clampedScale))
    );

    const nextAgents: StickmanAgent[] = [];
    const nextGroups: AgentGroup[] = [];

    for (let idx = 0; idx < paths.length; idx++) {
      if (nextAgents.length >= targetTotal) break;
      const p = paths[idx];
      const weight =
        Math.pow(p.avgIntensity, 1.2) * Math.min(p.totalLengthMeters, 280);
      const countForPath = Math.max(
        p.avgIntensity > 0.15 ? 1 : 0,
        Math.round((weight / totalWeight) * targetTotal)
      );
      if (countForPath === 0) continue;

      const meterPts = p.points.map((pt) => lngLatToMeters(pt[0], pt[1]));
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const [mx, my] of meterPts) {
        if (mx < minX) minX = mx;
        if (mx > maxX) maxX = mx;
        if (my < minY) minY = my;
        if (my > maxY) maxY = my;
      }
      const midX = (minX + maxX) * 0.5;
      const midY = (minY + maxY) * 0.5;
      const halfSpan = Math.hypot(maxX - minX, maxY - minY) * 0.5;

      const meterPath: MeterPath = {
        points: meterPts,
        cumLengths: p.cumLengths,
        totalLengthMeters: p.totalLengthMeters,
        midX,
        midY,
        halfSpan,
      };

      const group: AgentGroup = { path: meterPath, agents: [] };
      nextGroups.push(group);
      for (let i = 0; i < countForPath; i++) {
        if (nextAgents.length >= targetTotal) break;
        const seed = idx * 131 + i * 19 + 1;
        const dir: 1 | -1 = hash01(seed) < p.directionRatio ? 1 : -1;

        const agent: StickmanAgent = {
          path: meterPath,
          distAlong: hash01(seed + 3) * p.totalLengthMeters,
          dir,
          speed: 4.5 + hash01(seed + 5) * 3.5,
          lateralOffset: (hash01(seed + 7) - 0.5) * 6.0,
          phase: hash01(seed + 11) * Math.PI * 2,
          baseScale: 0.54 + hash01(seed + 13) * 0.1,
          segHint: 0,
          activationThreshold: hash01(seed + 97),
          fade: 1,
        };
        nextAgents.push(agent);
        group.agents.push(agent);
      }
    }

    agents = nextAgents;
    groups = nextGroups;
    simulationTime = 0;
    lastFrameMs = performance.now();
    if (enabled) {
      mapRef?.triggerRepaint();
    }
  }

  function setLiveCount(liveTotalCount: number, densityScale: number) {
    const clampedScale = Math.max(0.05, Math.min(1, densityScale));
    const maxAtScale = Math.max(1, poolMaxTotal * clampedScale);
    const liveAtScale = Math.max(0, liveTotalCount * clampedScale);
    targetActiveRatio = Math.min(1, liveAtScale / maxAtScale);
  }

  function syncView(map: maplibregl.Map) {
    const zoom = map.getZoom();
    viewVisibleByZoom = zoom >= 13.3;
    const center = map.getCenter();
    const [vx, vy] = lngLatToMeters(center.lng, center.lat);
    viewX = vx;
    viewY = vy;
    // View-distance radius scaled by zoom (~820m at default zoom 15.8, up to 1400m)
    viewRadiusMeters = Math.max(
      450,
      Math.min(1400, 820 * Math.pow(2, 15.8 - zoom))
    );
  }

  function setEnabled(next: boolean) {
    enabled = next;
    lastFrameMs = performance.now();
    if (!next) {
      instancedPoseA.count = 0;
      instancedPoseB.count = 0;
    } else if (mapRef) {
      syncView(mapRef);
    }
    mapRef?.triggerRepaint();
  }

  function setOrigin(center: [number, number]) {
    if (
      Math.abs(center[0] - originCenter[0]) < 0.05 &&
      Math.abs(center[1] - originCenter[1]) < 0.05
    ) {
      return;
    }
    originCenter = center;
    origin = maplibregl.MercatorCoordinate.fromLngLat(center, 0);
    meterScale = origin.meterInMercatorCoordinateUnits();
    modelMatrix = new THREE.Matrix4()
      .makeTranslation(origin.x, origin.y, 0)
      .scale(new THREE.Vector3(meterScale, meterScale, meterScale));
    agents = [];
    groups = [];
    currentSig = "";
    instancedPoseA.count = 0;
    instancedPoseB.count = 0;
    if (mapRef) syncView(mapRef);
  }

  function setNightMode(isNight: boolean) {
    material.color.setHex(isNight ? 0xf8fafc : 0x18181b);
    mapRef?.triggerRepaint();
  }

  return {
    id: "pedestrian-stickmen-3d",
    type: "custom",
    renderingMode: "3d",
    setPaths,
    setLiveCount,
    syncView,
    setEnabled,
    setOrigin,
    setNightMode,

    onAdd(map, gl) {
      mapRef = map;
      syncView(map);
      renderer = new THREE.WebGLRenderer({
        canvas: map.getCanvas(),
        context: gl,
        antialias: true,
      });
      renderer.autoClear = false;
    },

    render(_gl, options) {
      if (!renderer || !enabled || !viewVisibleByZoom || agents.length === 0)
        return;

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameMs) / 1000));
      lastFrameMs = now;
      const timeSec = now * 0.001;
      simulationTime += dt;
      camera.projectionMatrix
        .fromArray(options.defaultProjectionData.mainMatrix)
        .multiply(modelMatrix);
      viewFrustum.setFromProjectionMatrix(camera.projectionMatrix);

      const viewRadiusSq = viewRadiusMeters * viewRadiusMeters;
      const fadeInner = viewRadiusMeters * 0.85;

      const arrA = instancedPoseA.instanceMatrix.array as Float32Array;
      const arrB = instancedPoseB.instanceMatrix.array as Float32Array;
      let countA = 0;
      let countB = 0;

      for (const group of groups) {
        // Reject a whole street once, before touching any of its pedestrians.
        const path = group.path;
        const pdx = path.midX - viewX;
        const pdy = path.midY - viewY;
        const maxPathDist = viewRadiusMeters + path.halfSpan + 8;
        if (pdx * pdx + pdy * pdy > maxPathDist * maxPathDist) continue;
        personBounds.center.set(path.midX, path.midY, 2);
        personBounds.radius = path.halfSpan + 8;
        if (!viewFrustum.intersectsSphere(personBounds)) continue;
        personBounds.radius = 5;

        for (const a of group.agents) {
          const totalLen = Math.max(10, a.path.totalLengthMeters);
          const wantActive = a.activationThreshold <= targetActiveRatio;
          a.fade += ((wantActive ? 1 : 0) - a.fade) * Math.min(1, dt * 7);
          if (a.fade < 0.03) continue;

          // Absolute simulation time lets hidden streets keep moving without updates.
          const distance = ((a.distAlong + a.dir * a.speed * simulationTime) % totalLen + totalLen) % totalLen;
          const progress = distance / totalLen;
          const fadeMeters = Math.min(18, totalLen * 0.18);
          const fadeFrac = fadeMeters / totalLen;
          const fadeIn = smoothstep(0, fadeFrac, progress);
          const fadeOut = smoothstep(0, fadeFrac, 1 - progress);

          samplePolylineFast(a, distance, sample);
          const px = sample.x + sample.nx * a.lateralOffset;
          const py = sample.y + sample.ny * a.lateralOffset;

          personBounds.center.set(px, py, 2);
          if (!viewFrustum.intersectsSphere(personBounds)) continue;

          // Exact view-distance cull & smooth edge fade
          const dVx = px - viewX;
          const dVy = py - viewY;
          const distSq = dVx * dVx + dVy * dVy;
          if (distSq > viewRadiusSq) continue;

          let distFade = 1;
          if (distSq > fadeInner * fadeInner) {
            const dist = Math.sqrt(distSq);
            distFade = 1 - smoothstep(fadeInner, viewRadiusMeters, dist);
          }

          const s = a.baseScale * a.fade * distFade * Math.min(fadeIn, fadeOut);
          if (s < 0.04) continue;

          const cs = sample.cosH * s;
          const ss = sample.sinH * s;

          if (Math.sin(timeSec * 9 + a.phase) >= 0) {
            const off = countA * 16;
            arrA[off] = cs;
            arrA[off + 1] = ss;
            arrA[off + 2] = 0;
            arrA[off + 3] = 0;
            arrA[off + 4] = -ss;
            arrA[off + 5] = cs;
            arrA[off + 6] = 0;
            arrA[off + 7] = 0;
            arrA[off + 8] = 0;
            arrA[off + 9] = 0;
            arrA[off + 10] = s;
            arrA[off + 11] = 0;
            arrA[off + 12] = px;
            arrA[off + 13] = py;
            arrA[off + 14] = 0;
            arrA[off + 15] = 1;
            countA++;
          } else {
            const off = countB * 16;
            arrB[off] = cs;
            arrB[off + 1] = ss;
            arrB[off + 2] = 0;
            arrB[off + 3] = 0;
            arrB[off + 4] = -ss;
            arrB[off + 5] = cs;
            arrB[off + 6] = 0;
            arrB[off + 7] = 0;
            arrB[off + 8] = 0;
            arrB[off + 9] = 0;
            arrB[off + 10] = s;
            arrB[off + 11] = 0;
            arrB[off + 12] = px;
            arrB[off + 13] = py;
            arrB[off + 14] = 0;
            arrB[off + 15] = 1;
            countB++;
          }
        }
      }

      instancedPoseA.count = countA;
      instancedPoseB.count = countB;

      instancedPoseA.instanceMatrix.clearUpdateRanges();
      if (countA > 0) instancedPoseA.instanceMatrix.addUpdateRange(0, countA * 16);
      if (countA > 0) instancedPoseA.instanceMatrix.needsUpdate = true;

      instancedPoseB.instanceMatrix.clearUpdateRanges();
      if (countB > 0) instancedPoseB.instanceMatrix.addUpdateRange(0, countB * 16);
      if (countB > 0) instancedPoseB.instanceMatrix.needsUpdate = true;

      renderer.resetState();
      renderer.render(scene, camera);

      mapRef?.triggerRepaint();
    },

    onRemove() {
      instancedPoseA.dispose();
      instancedPoseB.dispose();
      poseAGeo.dispose();
      poseBGeo.dispose();
      material.dispose();
      scene.clear();
      agents = [];
      groups = [];
      renderer?.dispose();
      renderer = null;
      mapRef = null;
    },
  };
}
