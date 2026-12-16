import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MELBOURNE_CBD_VIEW } from "@/lib/map-style";
import type { SolarPosition } from "@/lib/solar";
import type { WeightedStreetPath } from "@/lib/street-network";
import {
  loadSavedQualityMode,
  resolveInitialQualityConfig,
  type QualityMode,
} from "@/lib/quality-settings";

const MAX_PEDESTRIANS = 120_000;

interface PathSample {
  x: number;
  y: number;
  cosH: number;
  sinH: number;
  nx: number;
  ny: number;
}

interface MeterPath {
  points: [number, number][];
  cumLengths: number[];
  totalLengthMeters: number;
  midX: number;
  midY: number;
  halfSpan: number;
}

interface PedestrianAgent {
  path: MeterPath;
  distAlong: number;
  dir: 1 | -1;
  speed: number;
  lateralOffset: number;
  phaseOffset: number;
  baseScale: number;
  segHint: number;
  activationThreshold: number;
  fade: number;
}

function hash01(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Wardrobe palette in muted natural tones (coat/jacket colors)
const WARDROBE_PALETTE = [
  0x272a30, // charcoal
  0x1e3a5f, // navy
  0x8b6f4e, // camel
  0x3b4d3e, // olive
  0x6b2d38, // burgundy
  0x4f647a, // denim slate
  0x6e737b, // heather grey
  0xd6cfc2, // ecru / trench
  0x2b2b2b, // black coat
  0x94523c, // terracotta wool
  0x38545c, // petrol
  0x574c45, // espresso
].map((hex) => new THREE.Color(hex));

function tagPartGeometry(
  rawGeo: THREE.BufferGeometry,
  colorHex: number,
  limbTag: number
): THREE.BufferGeometry {
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  if (geo !== rawGeo) rawGeo.dispose();
  geo.deleteAttribute("uv");
  if (!geo.getAttribute("normal")) {
    geo.computeVertexNormals();
  }

  const col = new THREE.Color(colorHex);
  const count = geo.getAttribute("position").count;
  const colorArr = new Float32Array(count * 3);
  const tagArr = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    colorArr[i * 3] = col.r;
    colorArr[i * 3 + 1] = col.g;
    colorArr[i * 3 + 2] = col.b;
    tagArr[i] = limbTag;
  }

  geo.setAttribute("color", new THREE.BufferAttribute(colorArr, 3));
  geo.setAttribute("aLimbTag", new THREE.BufferAttribute(tagArr, 1));
  return geo;
}

/**
 * Sculpted ~1.72m human pedestrian silhouette in right-handed ENU (+Z up, facing +X),
 * animated smoothly via vertex shader using `aLimbTag` and per-instance `aPhase`.
 */
function buildRealisticPersonGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Head + hair cap (limbTag 6.0 preserves skin/hair color)
  const head = new THREE.SphereGeometry(0.115, 7, 5);
  head.translate(0.01, 0, 1.59);
  parts.push(tagPartGeometry(head, 0xdcb89a, 6.0));

  const hair = new THREE.SphereGeometry(0.12, 6, 4);
  hair.scale(1.0, 0.96, 0.65);
  hair.translate(-0.015, 0, 1.635);
  parts.push(tagPartGeometry(hair, 0x3b2f27, 6.0));

  // Jacket / Torso (limbTag 0.0 receives full wardrobe instanceColor)
  const torso = new THREE.CylinderGeometry(0.155, 0.135, 0.52, 6);
  torso.rotateX(Math.PI / 2);
  torso.scale(0.68, 1.18, 1.0);
  torso.translate(0, 0, 1.18);
  parts.push(tagPartGeometry(torso, 0xffffff, 0.0));

  // Pelvis / waistband (limbTag 1.0 trousers)
  const pelvis = new THREE.CylinderGeometry(0.135, 0.125, 0.14, 6);
  pelvis.rotateX(Math.PI / 2);
  pelvis.scale(0.68, 1.12, 1.0);
  pelvis.translate(0, 0, 0.87);
  parts.push(tagPartGeometry(pelvis, 0xd8dce2, 1.0));

  // Left Leg + Shoe (limbTag 2.0, hip pivot at z = 0.84)
  const leftLeg = new THREE.CylinderGeometry(0.062, 0.044, 0.78, 5);
  leftLeg.rotateX(Math.PI / 2);
  leftLeg.translate(0, -0.078, 0.45);
  parts.push(tagPartGeometry(leftLeg, 0xd8dce2, 2.0));

  const leftShoe = new THREE.BoxGeometry(0.18, 0.085, 0.075);
  leftShoe.translate(0.035, -0.078, 0.038);
  parts.push(tagPartGeometry(leftShoe, 0x26292e, 2.0));

  // Right Leg + Shoe (limbTag 3.0, hip pivot at z = 0.84)
  const rightLeg = new THREE.CylinderGeometry(0.062, 0.044, 0.78, 5);
  rightLeg.rotateX(Math.PI / 2);
  rightLeg.translate(0, 0.078, 0.45);
  parts.push(tagPartGeometry(rightLeg, 0xd8dce2, 3.0));

  const rightShoe = new THREE.BoxGeometry(0.18, 0.085, 0.075);
  rightShoe.translate(0.035, 0.078, 0.038);
  parts.push(tagPartGeometry(rightShoe, 0x26292e, 3.0));

  // Left Arm (limbTag 4.0, shoulder pivot at z = 1.38)
  const leftArm = new THREE.CylinderGeometry(0.048, 0.036, 0.52, 5);
  leftArm.rotateX(Math.PI / 2);
  leftArm.translate(0, -0.205, 1.14);
  parts.push(tagPartGeometry(leftArm, 0xdcb89a, 4.0));

  // Right Arm (limbTag 5.0, shoulder pivot at z = 1.38)
  const rightArm = new THREE.CylinderGeometry(0.048, 0.036, 0.52, 5);
  rightArm.rotateX(Math.PI / 2);
  rightArm.translate(0, 0.205, 1.14);
  parts.push(tagPartGeometry(rightArm, 0xdcb89a, 5.0));

  const merged = mergeGeometries(parts, false);
  for (const g of parts) g.dispose();
  return merged ?? new THREE.BufferGeometry();
}

function samplePolylineFast(
  agent: PedestrianAgent,
  out: PathSample
): void {
  const { points, cumLengths, totalLengthMeters } = agent.path;
  const clamped = Math.max(0, Math.min(totalLengthMeters, agent.distAlong));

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

  const cosH = agent.dir === 1 ? ux : -ux;
  const sinH = agent.dir === 1 ? uy : -uy;

  out.x = p0[0] + dx * t;
  out.y = p0[1] + dy * t;
  out.cosH = cosH;
  out.sinH = sinH;
  out.nx = -sinH;
  out.ny = cosH;
}

function computeSidewalkOffset(
  roadClass: string,
  sideSign: 1 | -1,
  laneOffset: number,
  seed: number
): number {
  if (roadClass === "pedestrian" || roadClass === "path") {
    return (hash01(seed + 7) - 0.5) * 6.0;
  }
  const baseDist =
    roadClass === "primary" || roadClass === "trunk"
      ? 5.6
      : roadClass === "secondary" || roadClass === "tertiary"
        ? 4.4
        : 3.2;
  const jitter = (hash01(seed + 7) - 0.5) * 1.4;
  return sideSign * (baseDist + jitter + laneOffset);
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
  setSunState: (sun: SolarPosition | null) => void;
  setSidewalkSide: (side: "left" | "right") => void;
  setQualityMode: (mode: QualityMode) => void;
} {
  let renderer: THREE.WebGLRenderer | null = null;
  let mapRef: maplibregl.Map | null = null;
  const camera = new THREE.Camera();
  const scene = new THREE.Scene();
  const tempProjection = new THREE.Matrix4();
  const reusableSample: PathSample = { x: 0, y: 0, cosH: 1, sinH: 0, nx: 0, ny: 1 };

  const initialQuality = resolveInitialQualityConfig(loadSavedQualityMode());
  let qualityDensityScale = initialQuality.maxPedestriansScale;
  let targetFps = initialQuality.pedestrianTargetFps;
  let repaintTimer: ReturnType<typeof setTimeout> | null = null;

  let originCenter: [number, number] = initialCenter;
  let origin = maplibregl.MercatorCoordinate.fromLngLat(originCenter, 0);
  let meterScale = origin.meterInMercatorCoordinateUnits();
  // Right-handed ENU (+X = East, +Y = North, +Z = Up)
  let modelMatrix = new THREE.Matrix4()
    .makeTranslation(origin.x, origin.y, 0)
    .scale(new THREE.Vector3(meterScale, -meterScale, meterScale));

  const hemiLight = new THREE.HemisphereLight(0xeef5fc, 0xcfd6df, 1.55);
  hemiLight.position.set(0, 0, 1);
  const sunLight = new THREE.DirectionalLight(0xfffdf6, 1.35);
  sunLight.position.set(160, 220, 320);
  scene.add(hemiLight);
  scene.add(sunLight);

  const pedUniforms = {
    uNightFactor: { value: 0 },
  };

  const material = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.FrontSide,
  });
  material.customProgramCacheKey = () => "realistic-pedestrians-v1";
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, pedUniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute float aLimbTag;
attribute float aPhase;`
      )
      .replace(
        "#include <color_vertex>",
        `vColor = vec4( 1.0 );
#ifdef USE_COLOR
  vColor.rgb *= color;
#endif
#ifdef USE_INSTANCING_COLOR
  if (aLimbTag < 0.5) {
    vColor.rgb *= instanceColor.rgb;
  } else if (aLimbTag < 3.5) {
    vColor.rgb *= mix(vec3(0.20, 0.23, 0.28), instanceColor.rgb * 0.42, 0.22);
  } else if (aLimbTag < 5.5) {
    vColor.rgb *= mix(vec3(1.0), instanceColor.rgb, step(1.12, position.z));
  }
#endif`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
float swing = sin(aPhase) * 0.46;
float bounce = abs(sin(aPhase)) * 0.032;
float origX = transformed.x;
if (aLimbTag > 1.5 && aLimbTag < 2.5) {
  float relZ = transformed.z - 0.84;
  float c = cos(swing);
  float s = sin(swing);
  transformed.x = origX * c + relZ * s;
  transformed.z = -origX * s + relZ * c + 0.84;
} else if (aLimbTag > 2.5 && aLimbTag < 3.5) {
  float relZ = transformed.z - 0.84;
  float c = cos(-swing);
  float s = sin(-swing);
  transformed.x = origX * c + relZ * s;
  transformed.z = -origX * s + relZ * c + 0.84;
} else if (aLimbTag > 3.5 && aLimbTag < 4.5) {
  float relZ = transformed.z - 1.36;
  float c = cos(-swing * 0.78);
  float s = sin(-swing * 0.78);
  transformed.x = origX * c + relZ * s;
  transformed.z = -origX * s + relZ * c + 1.36;
} else if (aLimbTag > 4.5 && aLimbTag < 5.5) {
  float relZ = transformed.z - 1.36;
  float c = cos(swing * 0.78);
  float s = sin(swing * 0.78);
  transformed.x = origX * c + relZ * s;
  transformed.z = -origX * s + relZ * c + 1.36;
}
transformed.z += bounce;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform float uNightFactor;`
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
totalEmissiveRadiance += diffuseColor.rgb * (0.28 * uNightFactor);`
      );
  };

  const personGeo = buildRealisticPersonGeometry();
  const phaseAttr = new THREE.InstancedBufferAttribute(
    new Float32Array(MAX_PEDESTRIANS),
    1
  );
  phaseAttr.setUsage(THREE.DynamicDrawUsage);
  personGeo.setAttribute("aPhase", phaseAttr);

  const instancedPeople = new THREE.InstancedMesh(
    personGeo,
    material,
    MAX_PEDESTRIANS
  );
  instancedPeople.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // Pre-allocate instanceColor so USE_INSTANCING_COLOR compiles on first render
  const colorArray = new Float32Array(MAX_PEDESTRIANS * 3);
  for (let i = 0; i < MAX_PEDESTRIANS; i++) {
    const col = WARDROBE_PALETTE[i % WARDROBE_PALETTE.length];
    colorArray[i * 3] = col.r;
    colorArray[i * 3 + 1] = col.g;
    colorArray[i * 3 + 2] = col.b;
  }
  instancedPeople.instanceColor = new THREE.InstancedBufferAttribute(
    colorArray,
    3
  );
  instancedPeople.count = 0;
  instancedPeople.frustumCulled = false;

  scene.add(instancedPeople);

  let enabled = false;
  let agents: PedestrianAgent[] = [];
  let currentSig = "";
  let poolMaxTotal = 1;
  let targetActiveRatio = 1;
  let viewX = 0;
  let viewY = 0;
  let viewRadiusMeters = 500;
  let zoomScaleMultiplier = 1.15;
  let viewVisibleByZoom = true;
  let lastFrameMs = 0;
  let sidewalkSide: "left" | "right" = "left";

  function lngLatToMeters(lon: number, lat: number): [number, number] {
    const mc = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
    return [(mc.x - origin.x) / meterScale, (origin.y - mc.y) / meterScale];
  }

  function setPaths(
    paths: WeightedStreetPath[],
    dataKey: string,
    totalCount: number,
    densityScale: number
  ) {
    const clampedScale = Math.max(0.05, Math.min(1, densityScale));
    const sig = `${dataKey}_${clampedScale.toFixed(2)}_${sidewalkSide}`;
    if (sig === currentSig && agents.length > 0) {
      return;
    }
    currentSig = sig;
    poolMaxTotal = Math.max(1, totalCount);
    targetActiveRatio = 1;

    if (paths.length === 0 || totalCount <= 0) {
      agents = [];
      instancedPeople.count = 0;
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
      return;
    }

    const targetTotal = Math.min(
      MAX_PEDESTRIANS,
      Math.max(1, Math.round(totalCount * clampedScale))
    );

    const nextAgents: PedestrianAgent[] = [];
    const laneSignBias = sidewalkSide === "left" ? 0.35 : -0.35;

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

      for (let i = 0; i < countForPath; i++) {
        if (nextAgents.length >= targetTotal) break;
        const seed = idx * 131 + i * 19 + 1;

        // ~25% walk in natural side-by-side pairs sharing speed & direction
        const isPartner = i > 0 && hash01(seed + 41) < 0.25;
        if (isPartner && nextAgents.length > 0) {
          const prev = nextAgents[nextAgents.length - 1];
          if (prev.path === meterPath) {
            nextAgents.push({
              path: meterPath,
              distAlong: Math.max(
                0,
                Math.min(
                  p.totalLengthMeters,
                  prev.distAlong + (hash01(seed + 3) - 0.5) * 0.55
                )
              ),
              dir: prev.dir,
              speed: prev.speed,
              lateralOffset: prev.lateralOffset + (prev.lateralOffset >= 0 ? -0.68 : 0.68),
              phaseOffset: prev.phaseOffset + 0.9,
              baseScale: 0.92 + hash01(seed + 13) * 0.14,
              segHint: prev.segHint,
              activationThreshold: prev.activationThreshold,
              fade: 1,
            });
            continue;
          }
        }

        const dir: 1 | -1 = hash01(seed) < p.directionRatio ? 1 : -1;
        const sideSign: 1 | -1 = hash01(seed + 29) < 0.5 ? 1 : -1;
        const lateralOffset = computeSidewalkOffset(
          p.roadClass,
          sideSign,
          laneSignBias,
          seed
        );

        nextAgents.push({
          path: meterPath,
          distAlong: hash01(seed + 3) * p.totalLengthMeters,
          dir,
          speed: 1.35 + hash01(seed + 5) * 0.8,
          lateralOffset,
          phaseOffset: hash01(seed + 11) * Math.PI * 2,
          baseScale: 0.92 + hash01(seed + 13) * 0.14,
          segHint: 0,
          activationThreshold: hash01(seed + 97),
          fade: 1,
        });
      }
    }

    agents = nextAgents;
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
    zoomScaleMultiplier =
      zoom >= 16.8 ? 1.0 : Math.min(1.85, 1.0 + (16.8 - zoom) * 0.3);
    const center = map.getCenter();
    const [vx, vy] = lngLatToMeters(center.lng, center.lat);
    viewX = vx;
    viewY = vy;
    viewRadiusMeters = Math.max(
      450,
      Math.min(1400, 820 * Math.pow(2, 15.8 - zoom))
    );
  }

  function setEnabled(next: boolean) {
    enabled = next;
    lastFrameMs = performance.now();
    if (!next) {
      instancedPeople.count = 0;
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
      .scale(new THREE.Vector3(meterScale, -meterScale, meterScale));
    agents = [];
    currentSig = "";
    instancedPeople.count = 0;
    if (mapRef) syncView(mapRef);
  }

  function setSunState(sun: SolarPosition | null) {
    if (!sun) {
      pedUniforms.uNightFactor.value = 0;
      hemiLight.color.setHex(0xeef5fc);
      hemiLight.groundColor.setHex(0xcfd6df);
      hemiLight.intensity = 1.55;
      sunLight.intensity = 1.35;
      mapRef?.triggerRepaint();
      return;
    }
    const { enuDirectionVector, sunColorHex, sunIntensity, ambientSkyHex, ambientGroundHex, ambientIntensity, nightFactor } = sun;
    pedUniforms.uNightFactor.value = nightFactor;
    hemiLight.color.set(ambientSkyHex);
    hemiLight.groundColor.set(ambientGroundHex);
    hemiLight.intensity = Math.max(1.1, ambientIntensity);
    sunLight.color.set(sunColorHex);
    sunLight.intensity = sunIntensity;
    sunLight.position.set(
      enuDirectionVector.x * 500,
      enuDirectionVector.y * 500,
      Math.max(0.08, enuDirectionVector.z) * 500
    );
    mapRef?.triggerRepaint();
  }

  function setNightMode(isNight: boolean) {
    pedUniforms.uNightFactor.value = isNight ? 1 : 0;
    hemiLight.intensity = isNight ? 1.15 : 1.55;
    sunLight.intensity = isNight ? 0.35 : 1.35;
    mapRef?.triggerRepaint();
  }

  function setSidewalkSide(side: "left" | "right") {
    if (sidewalkSide === side) return;
    sidewalkSide = side;
    currentSig = "";
  }

  function setQualityMode(mode: QualityMode) {
    const cfg = resolveInitialQualityConfig(mode);
    qualityDensityScale = cfg.maxPedestriansScale;
    targetFps = cfg.pedestrianTargetFps;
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
    setSunState,
    setSidewalkSide,
    setQualityMode,

    onAdd(map, gl) {
      mapRef = map;
      syncView(map);
      renderer = new THREE.WebGLRenderer({
        canvas: map.getCanvas(),
        context: gl,
        antialias: true,
      });
      renderer.autoClear = false;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;
    },

    render(_gl, options) {
      if (!renderer || !enabled || !viewVisibleByZoom || agents.length === 0)
        return;

      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameMs) / 1000));
      lastFrameMs = now;

      const viewRadiusSq = viewRadiusMeters * viewRadiusMeters;
      const fadeInner = viewRadiusMeters * 0.85;

      const matArr = instancedPeople.instanceMatrix.array as Float32Array;
      const phArr = phaseAttr.array as Float32Array;
      let count = 0;

      for (let i = 0; i < agents.length; i++) {
        const a = agents[i];
        const totalLen = Math.max(10, a.path.totalLengthMeters);

        const wantActive = a.activationThreshold <= targetActiveRatio * qualityDensityScale;
        a.fade += ((wantActive ? 1 : 0) - a.fade) * Math.min(1, dt * 7);

        a.distAlong += a.dir * a.speed * dt;
        if (a.distAlong > totalLen) a.distAlong -= totalLen;
        if (a.distAlong < 0) a.distAlong += totalLen;

        if (a.fade < 0.03) continue;

        const pdx = a.path.midX - viewX;
        const pdy = a.path.midY - viewY;
        const maxPathDist = viewRadiusMeters + a.path.halfSpan + 8;
        if (pdx * pdx + pdy * pdy > maxPathDist * maxPathDist) continue;

        const progress = a.distAlong / totalLen;
        const fadeMeters = Math.min(16, totalLen * 0.16);
        const fadeFrac = fadeMeters / totalLen;
        const fadeIn = smoothstep(0, fadeFrac, progress);
        const fadeOut = smoothstep(0, fadeFrac, 1 - progress);

        samplePolylineFast(a, reusableSample);
        const px = reusableSample.x + reusableSample.nx * a.lateralOffset;
        const py = reusableSample.y + reusableSample.ny * a.lateralOffset;

        const dVx = px - viewX;
        const dVy = py - viewY;
        const distSq = dVx * dVx + dVy * dVy;
        if (distSq > viewRadiusSq) continue;

        let distFade = 1;
        if (distSq > fadeInner * fadeInner) {
          const dist = Math.sqrt(distSq);
          distFade = 1 - smoothstep(fadeInner, viewRadiusMeters, dist);
        }

        const s =
          a.baseScale *
          zoomScaleMultiplier *
          a.fade *
          distFade *
          Math.min(fadeIn, fadeOut);
        if (s < 0.04) continue;

        const cs = reusableSample.cosH * s;
        const ss = reusableSample.sinH * s;

        const off = count * 16;
        matArr[off] = cs;
        matArr[off + 1] = ss;
        matArr[off + 2] = 0;
        matArr[off + 3] = 0;
        matArr[off + 4] = -ss;
        matArr[off + 5] = cs;
        matArr[off + 6] = 0;
        matArr[off + 7] = 0;
        matArr[off + 8] = 0;
        matArr[off + 9] = 0;
        matArr[off + 10] = s;
        matArr[off + 11] = 0;
        matArr[off + 12] = px;
        matArr[off + 13] = py;
        matArr[off + 14] = 0;
        matArr[off + 15] = 1;

        // Stride phase locked directly to distance walked so feet never slide
        phArr[count] = a.distAlong * 2.1 + a.phaseOffset;
        count++;
      }

      instancedPeople.count = count;

      instancedPeople.instanceMatrix.clearUpdateRanges();
      if (count > 0) instancedPeople.instanceMatrix.addUpdateRange(0, count * 16);
      instancedPeople.instanceMatrix.needsUpdate = true;

      phaseAttr.clearUpdateRanges();
      if (count > 0) phaseAttr.addUpdateRange(0, count);
      phaseAttr.needsUpdate = true;

      const matrix = options.defaultProjectionData.mainMatrix;
      tempProjection.fromArray(matrix).multiply(modelMatrix);
      camera.projectionMatrix.copy(tempProjection);

      renderer.resetState();
      renderer.render(scene, camera);

      if (typeof document !== "undefined" && document.hidden) return;
      if (targetFps >= 60) {
        mapRef?.triggerRepaint();
      } else if (!repaintTimer) {
        repaintTimer = setTimeout(() => {
          repaintTimer = null;
          if (enabled && viewVisibleByZoom && agents.length > 0) {
            mapRef?.triggerRepaint();
          }
        }, Math.round(1000 / targetFps));
      }
    },

    onRemove() {
      if (repaintTimer) {
        clearTimeout(repaintTimer);
        repaintTimer = null;
      }
      personGeo.dispose();
      material.dispose();
      scene.clear();
      agents = [];
      renderer = null;
      mapRef = null;
    },
  };
}
