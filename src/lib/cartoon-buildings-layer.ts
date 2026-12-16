import { CITY_RADIUS_METERS, COVERAGE_RADIUS_METERS, cityBounds, distanceMeters } from "@/lib/city-map-geometry";
import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MELBOURNE_CBD_VIEW } from "@/lib/map-style";
import type { SolarPosition } from "@/lib/solar";
import { SpatialGrid } from "@/lib/spatial-grid";
import { fetchCachedTileBuffer, hasTileInMemoryCache } from "@/lib/tile-cache";
import { decodeZ14TileInWorker } from "@/lib/tile-decoder-client";
import type { DecodedBuilding, RoadSegmentItem } from "@/lib/tile-decoder";
import {
  loadSavedQualityMode,
  QUALITY_PRESETS,
  resolveInitialQualityConfig,
  type QualityMode,
  type ResolvedQualityConfig,
} from "@/lib/quality-settings";

const TILE_JSON_URL = "https://tiles.openfreemap.org/planet";
const SOURCE_ZOOM = 14;
const MIN_3D_ZOOM = 14.1;
const MAX_BUILDINGS = 1700;
const MAX_TREES = 1200;
const MAX_CACHED_BUILDING_GEOMETRIES = 4000;
const MAX_CACHED_CITIES = 3;
const SENSOR_RADIUS_METERS = COVERAGE_RADIUS_METERS;
const SENSOR_RADIUS_SQ = SENSOR_RADIUS_METERS * SENSOR_RADIUS_METERS;
const METERS_PER_DEG_LAT = 111_320;

function metersPerDegLon(lat: number): number {
  return METERS_PER_DEG_LAT * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
}

const AVENUE_TREE_ROAD_CLASSES = new Set([
  "primary",
  "secondary",
  "tertiary",
  "trunk",
]);

export interface SensorPoint {
  lat: number;
  lon: number;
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
  a: [number, number] | number[],
  b: [number, number] | number[]
): number {
  const mLon = metersPerDegLon(lat);
  const px = (lon - a[0]) * mLon;
  const py = (lat - a[1]) * METERS_PER_DEG_LAT;
  const vx = (b[0] - a[0]) * mLon;
  const vy = (b[1] - a[1]) * METERS_PER_DEG_LAT;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-6) return px * px + py * py;
  const t = Math.max(0, Math.min(1, (px * vx + py * vy) / lenSq));
  const dx = px - t * vx;
  const dy = py - t * vy;
  return dx * dx + dy * dy;
}

function lonToTileX(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * (1 << z));
}

function latToTileY(lat: number, z: number): number {
  const sin = Math.sin((lat * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  return Math.floor(y * (1 << z));
}

const OSM_COLOR_HEX: Record<string, string> = {
  white: "#e8e6e0",
  beige: "#ddd2be",
  tan: "#cbb89c",
  cream: "#e8e0ce",
  ivory: "#eae4d6",
  silver: "#c6ccd3",
  grey: "#adb5be",
  gray: "#adb5be",
  lightgray: "#cdd3da",
  lightgrey: "#cdd3da",
  darkgray: "#6b737e",
  darkgrey: "#6b737e",
  black: "#434b56",
  charcoal: "#4a525d",
  brown: "#8f6d55",
  "red brick": "#9e5c48",
  brick: "#9e5c48",
  terracotta: "#a7644f",
  red: "#98584a",
  blue: "#6e8ca6",
  darkblue: "#4d6780",
  lightblue: "#95b2c9",
  green: "#6e8a78",
  yellow: "#d9c48c",
  orange: "#c4845a",
};

function parseArchitecturalMaterial(b: DecodedBuilding): {
  color: THREE.Color;
  archetype: number;
  seed: number;
} {
  const seed = hash01(
    Math.round(b.centroidLon * 1e5) * 17 + Math.round(b.centroidLat * 1e5) * 31
  );
  const rawCol = b.colour?.trim().toLowerCase() ?? "";

  const col = new THREE.Color(0xdad5cc);
  let parsedCustom = false;
  if (rawCol) {
    if (rawCol in OSM_COLOR_HEX) {
      col.set(OSM_COLOR_HEX[rawCol]);
      parsedCustom = true;
    } else if (/^#[0-9a-f]{3,6}$/i.test(rawCol)) {
      col.set(rawCol);
      parsedCustom = true;
    }
  }

  // Classify architectural archetype:
  // 0 = glass curtain-wall tower, 1 = modern mid-rise office, 2 = heritage masonry/brick,
  // 3 = large civic/podium hall, 4 = rooftop HVAC penthouse
  let archetype = 1;
  const isGlassHue =
    rawCol.includes("blue") ||
    rawCol.includes("silver") ||
    rawCol.includes("black") ||
    rawCol === "#5a81a0";
  const isMasonryHue =
    rawCol.includes("brick") ||
    rawCol.includes("brown") ||
    rawCol.includes("beige") ||
    rawCol.includes("tan") ||
    rawCol.includes("red") ||
    rawCol === "#bd8161" ||
    rawCol === "#85552e" ||
    rawCol === "#eecfaf";

  if (b.heightMeters >= 44 || (b.heightMeters >= 24 && isGlassHue)) {
    archetype = 0;
  } else if (b.areaSqM > 2600 && b.heightMeters < 32) {
    archetype = 3;
  } else if (b.heightMeters < 22 || isMasonryHue) {
    archetype = 2;
  }

  if (!parsedCustom) {
    if (archetype === 0) {
      const glassTones = ["#6c889e", "#5b778e", "#7e95a8", "#506478", "#8aa2b2"];
      col.set(glassTones[Math.floor(seed * glassTones.length) % glassTones.length]);
    } else if (archetype === 2) {
      const heritageTones = ["#d2c5b4", "#c4a78c", "#b88f74", "#dbd3c5", "#ab7a62"];
      col.set(
        heritageTones[Math.floor(seed * heritageTones.length) % heritageTones.length]
      );
    } else if (archetype === 3) {
      const civicTones = ["#d6d2c9", "#c8c5bd", "#dedbd2"];
      col.set(civicTones[Math.floor(seed * civicTones.length) % civicTones.length]);
    } else {
      const midTones = ["#d9d6cf", "#c7cbd1", "#cfc8bc", "#b9c0c8", "#e0ddd6"];
      col.set(midTones[Math.floor(seed * midTones.length) % midTones.length]);
    }
  } else {
    // Gently desaturate raw OSM colours for photorealistic coherence
    const hsl = { h: 0, s: 0, l: 0 };
    col.getHSL(hsl);
    col.setHSL(hsl.h, Math.min(0.42, hsl.s * 0.72), Math.max(0.24, Math.min(0.84, hsl.l)));
  }

  return { color: col, archetype, seed };
}

function prepareBuildingGeometry(
  rawGeo: THREE.BufferGeometry,
  color: THREE.Color,
  baseZ: number,
  roofZ: number,
  seed: number,
  archetype: number
): THREE.BufferGeometry {
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  if (geo !== rawGeo) rawGeo.dispose();
  geo.deleteAttribute("uv");
  if (!geo.getAttribute("normal")) {
    geo.computeVertexNormals();
  }

  const pos = geo.getAttribute("position");
  const count = pos.count;
  const colorArr = new Float32Array(count * 3);
  const dataArr = new Float32Array(count * 4);

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    colorArr[i3] = color.r;
    colorArr[i3 + 1] = color.g;
    colorArr[i3 + 2] = color.b;

    const i4 = i * 4;
    dataArr[i4] = baseZ;
    dataArr[i4 + 1] = roofZ;
    dataArr[i4 + 2] = seed;
    dataArr[i4 + 3] = archetype;
  }

  geo.setAttribute("color", new THREE.BufferAttribute(colorArr, 3));
  geo.setAttribute("aBuildingData", new THREE.BufferAttribute(dataArr, 4));
  return geo;
}

function buildTreeCanopyGeometry(): THREE.BufferGeometry {
  const lobes: Array<{ r: number; x: number; y: number; z: number; sx: number; sy: number; sz: number }> = [
    { r: 2.55, x: 0, y: 0, z: 5.5, sx: 1.05, sy: 1.05, sz: 0.92 },
    { r: 2.0, x: 1.15, y: 0.75, z: 4.9, sx: 1.0, sy: 0.95, sz: 0.85 },
    { r: 1.95, x: -1.1, y: -0.65, z: 5.1, sx: 0.95, sy: 1.05, sz: 0.88 },
  ];

  const parts: THREE.BufferGeometry[] = [];
  for (const l of lobes) {
    const raw = new THREE.IcosahedronGeometry(l.r, 1);
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (g !== raw) raw.dispose();
    g.deleteAttribute("uv");
    g.scale(l.sx, l.sy, l.sz);
    g.translate(l.x, l.y, l.z);
    g.computeVertexNormals();

    const pos = g.getAttribute("position");
    const colArr = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i);
      const shade = Math.max(0.62, Math.min(1.08, 0.62 + ((z - 3.0) / 5.0) * 0.46));
      colArr[i * 3] = shade;
      colArr[i * 3 + 1] = shade;
      colArr[i * 3 + 2] = shade;
    }
    g.setAttribute("color", new THREE.BufferAttribute(colArr, 3));
    parts.push(g);
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged ?? new THREE.IcosahedronGeometry(2.8, 1);
}

export function createCartoonBuildingsLayer(
  initialCenter: [number, number] = MELBOURNE_CBD_VIEW.center
): maplibregl.CustomLayerInterface & {
  syncBuildings: (map: maplibregl.Map) => void;
  setSensorPoints: (points: SensorPoint[]) => void;
  setCoverageCenter: (center: [number, number]) => void;
  setEnabled: (enabled: boolean) => void;
  setOrigin: (center: [number, number]) => void;
  setSunState: (sun: SolarPosition | null) => void;
  setQualityMode: (mode: QualityMode) => void;
  preloadCityTiles: (center: [number, number]) => void;
} {
  let renderer: THREE.WebGLRenderer | null = null;
  let mapRef: maplibregl.Map | null = null;
  const camera = new THREE.Camera();
  const scene = new THREE.Scene();
  const tempProjection = new THREE.Matrix4();

  let qualityMode: QualityMode = loadSavedQualityMode();
  let resolvedQuality: ResolvedQualityConfig = resolveInitialQualityConfig(qualityMode);
  let autoTierDegraded = false;
  let emaFrameMs = 16;
  let lastRenderStartMs = 0;
  let lastAdaptiveSwitchMs = 0;

  let coverageCenter = initialCenter;
  let originVersion = 0;
  let originCenter: [number, number] = initialCenter;
  let origin = maplibregl.MercatorCoordinate.fromLngLat(originCenter, 0);
  let meterScale = origin.meterInMercatorCoordinateUnits();
  // Right-handed ENU local coordinates: +X = East, +Y = North, +Z = Up
  let modelMatrix = new THREE.Matrix4()
    .makeTranslation(origin.x, origin.y, 0)
    .scale(new THREE.Vector3(meterScale, -meterScale, meterScale));

  const hemiLight = new THREE.HemisphereLight(0xeef5fc, 0xcfd6df, 1.55);
  hemiLight.position.set(0, 0, 1);
  const sunLight = new THREE.DirectionalLight(0xfffdf6, 1.65);
  sunLight.position.set(160, 220, 320);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(resolvedQuality.shadowMapSize, resolvedQuality.shadowMapSize);
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 2800;
  sunLight.shadow.camera.left = -1050;
  sunLight.shadow.camera.right = 1050;
  sunLight.shadow.camera.top = 1050;
  sunLight.shadow.camera.bottom = -1050;
  sunLight.shadow.bias = -0.0002;
  sunLight.shadow.normalBias = 0.7;
  sunLight.shadow.radius = 2.5;
  scene.add(hemiLight);
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Ground shadow catcher in right-handed ENU (+Z up)
  const shadowPlaneGeo = new THREE.PlaneGeometry(3200, 3200);
  const shadowPlaneMat = new THREE.ShadowMaterial({
    color: 0x0f172a,
    opacity: 0.34,
    side: THREE.FrontSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const shadowPlane = new THREE.Mesh(shadowPlaneGeo, shadowPlaneMat);
  shadowPlane.position.set(0, 0, 0.2);
  shadowPlane.receiveShadow = true;
  shadowPlane.frustumCulled = false;
  shadowPlane.renderOrder = 2;
  scene.add(shadowPlane);

  // Visible 3D Sun Disc + Soft Radial Corona
  const sunGroup = new THREE.Group();
  const sunCoreGeo = new THREE.SphereGeometry(26, 20, 14);
  const sunCoreMat = new THREE.MeshBasicMaterial({
    color: 0xfff7d6,
    fog: false,
  });
  const sunCoreMesh = new THREE.Mesh(sunCoreGeo, sunCoreMat);
  sunCoreMesh.frustumCulled = false;
  sunGroup.add(sunCoreMesh);

  let sunHaloTex: THREE.CanvasTexture | null = null;
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
      grad.addColorStop(0, "rgba(255, 248, 214, 0.95)");
      grad.addColorStop(0.28, "rgba(255, 214, 130, 0.55)");
      grad.addColorStop(0.65, "rgba(255, 178, 92, 0.16)");
      grad.addColorStop(1, "rgba(255, 160, 70, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 128, 128);
    }
    sunHaloTex = new THREE.CanvasTexture(canvas);
  }
  const sunHaloMat = new THREE.SpriteMaterial({
    map: sunHaloTex,
    color: 0xffdf9e,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const sunHaloSprite = new THREE.Sprite(sunHaloMat);
  sunHaloSprite.scale.set(190, 190, 1);
  sunHaloSprite.frustumCulled = false;
  sunGroup.add(sunHaloSprite);
  sunGroup.visible = false;
  scene.add(sunGroup);

  let currentSunState: SolarPosition | null = null;
  let camFocusX = 0;
  let camFocusY = 0;

  const shaderUniforms = {
    uSunDir: { value: new THREE.Vector3(0.4, 0.4, 0.8) },
    uCameraPos: { value: new THREE.Vector3(0, -400, 500) },
    uSkyColor: { value: new THREE.Color(0x8ec0ec) },
    uHorizonColor: { value: new THREE.Color(0xdce8f2) },
    uFogColor: { value: new THREE.Color(0xe5e6e1) },
    uSunColor: { value: new THREE.Color(0xfffdf6) },
    uNightFactor: { value: 0 },
    uOccupancyFactor: { value: 0.25 },
    uFocusPos: { value: new THREE.Vector2(0, 0) },
  };

  const buildingMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.FrontSide,
    shadowSide: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  buildingMaterial.customProgramCacheKey = () => "realistic-arch-buildings-v1";
  buildingMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shaderUniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec4 aBuildingData;
varying vec3 vWorldPos;
varying vec3 vObjNormal;
varying vec4 vBuildingData;`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vWorldPos = position;
vObjNormal = normalize(objectNormal);
vBuildingData = aBuildingData;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform vec3 uSunDir;
uniform vec3 uCameraPos;
uniform vec3 uSkyColor;
uniform vec3 uHorizonColor;
uniform vec3 uFogColor;
uniform vec3 uSunColor;
uniform float uNightFactor;
uniform float uOccupancyFactor;
uniform vec2 uFocusPos;
varying vec3 vWorldPos;
varying vec3 vObjNormal;
varying vec4 vBuildingData;

float bHash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}`
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
vec3 nrm = normalize(vObjNormal);
float baseZ = vBuildingData.x;
float roofZ = vBuildingData.y;
float bSeed = vBuildingData.z;
float archetype = vBuildingData.w;
float bHeight = max(2.0, roofZ - baseZ);
float hLocal = max(0.0, vWorldPos.z - baseZ);
float isRoof = smoothstep(0.65, 0.88, abs(nrm.z));

// Coordinate along facade wall using dominant horizontal normal axis
float uFacade = abs(nrm.x) > abs(nrm.y) ? vWorldPos.y : vWorldPos.x;
float wallId = floor(dot(abs(nrm.xy), vec2(1.0, 2.0)) + bSeed * 13.0);

// Contact AO near street level and roof parapet band
float groundAO = mix(0.74, 1.0, smoothstep(0.0, 12.0, vWorldPos.z));
float roofEdgeDist = roofZ - vWorldPos.z;
float parapetBand = 1.0 - smoothstep(0.45, 0.85, roofEdgeDist);

if (isRoof > 0.5) {
  // Architectural roof membrane / gravel texture
  float gNoise = bHash21(floor(vWorldPos.xy * 0.75) + bSeed * 19.0);
  vec3 roofTone = archetype > 3.5
    ? vec3(0.28, 0.30, 0.34)
    : mix(vec3(0.40, 0.41, 0.43), vec3(0.56, 0.55, 0.53), gNoise);
  diffuseColor.rgb = mix(diffuseColor.rgb * 0.58, roofTone, 0.65);
} else if (archetype > 3.5) {
  // Rooftop HVAC penthouse louvers
  float louver = step(0.45, fract(hLocal * 2.1));
  diffuseColor.rgb *= mix(0.72, 0.92, louver);
} else {
  // Floor & bay fenestration grid adapted per archetype
  float floorH = archetype < 0.5 ? 3.55 : (archetype < 1.5 ? 3.45 : (archetype < 2.5 ? 3.25 : 4.2));
  float bayW = archetype < 0.5 ? 2.4 : (archetype < 1.5 ? 2.7 : (archetype < 2.5 ? 2.6 : 4.0));
  float isGroundShop = step(hLocal, 4.0) * (1.0 - step(1.0, baseZ));

  float floorIdx = floor(hLocal / floorH);
  float fy = fract(hLocal / floorH);
  float bayIdx = floor(uFacade / bayW);
  float fx = fract(uFacade / bayW);

  float winMask = 0.0;
  float mullionMask = 0.0;
  if (archetype < 0.5) {
    // Glass curtain-wall tower
    float vSpan = smoothstep(0.12, 0.16, fy) * (1.0 - smoothstep(0.86, 0.90, fy));
    float hSpan = smoothstep(0.07, 0.11, fx) * (1.0 - smoothstep(0.89, 0.93, fx));
    winMask = vSpan * hSpan;
    mullionMask = 1.0 - winMask;
  } else if (archetype < 1.5) {
    // Contemporary ribbon-window office
    float vSpan = smoothstep(0.26, 0.31, fy) * (1.0 - smoothstep(0.80, 0.85, fy));
    float hSpan = smoothstep(0.08, 0.13, fx) * (1.0 - smoothstep(0.87, 0.92, fx));
    winMask = vSpan * hSpan;
  } else if (archetype < 2.5) {
    // Heritage masonry punched windows
    float vSpan = smoothstep(0.24, 0.29, fy) * (1.0 - smoothstep(0.76, 0.81, fy));
    float hSpan = smoothstep(0.24, 0.29, fx) * (1.0 - smoothstep(0.71, 0.76, fx));
    winMask = vSpan * hSpan;
  } else {
    // Large civic / podium colonnade
    float vSpan = smoothstep(0.20, 0.26, fy) * (1.0 - smoothstep(0.82, 0.88, fy));
    float hSpan = smoothstep(0.16, 0.22, fx) * (1.0 - smoothstep(0.78, 0.84, fx));
    winMask = vSpan * hSpan;
  }

  // Shopfront glazing at street level
  if (isGroundShop > 0.5) {
    float gV = smoothstep(0.10, 0.16, fy) * (1.0 - smoothstep(0.86, 0.92, fy));
    float gH = smoothstep(0.06, 0.10, fx) * (1.0 - smoothstep(0.90, 0.94, fx));
    winMask = max(winMask, gV * gH * 0.92);
  }

  // Zero out windows on top parapet edge and very top slice
  winMask *= (1.0 - parapetBand) * step(hLocal, bHeight - 0.35);

  float paneRand = bHash21(vec2(bayIdx + wallId * 11.0, floorIdx + bSeed * 97.0));
  float floorLit = bHash21(vec2(floorIdx + bSeed * 53.0, bSeed * 19.0));

  // Glass vs solid cladding albedo
  vec3 darkGlass = mix(vec3(0.08, 0.13, 0.19), vec3(0.15, 0.22, 0.29), paneRand);
  vec3 wallColor = diffuseColor.rgb * groundAO;
  if (archetype < 0.5) {
    wallColor *= mix(0.62, 0.78, mullionMask);
  }
  // Subtle masonry variation per floor
  wallColor *= (0.94 + 0.08 * bHash21(vec2(floorIdx, bSeed * 41.0)));
  diffuseColor.rgb = mix(wallColor, darkGlass, winMask * 0.88);

  // Daytime / golden-hour sky Fresnel + directional solar glint on glass
  vec3 viewDir = normalize(uCameraPos - vWorldPos);
  float fresnel = pow(1.0 - max(dot(nrm, viewDir), 0.0), 3.0);
  vec3 reflDir = reflect(-viewDir, nrm);
  float skyFactor = clamp(reflDir.z * 0.5 + 0.5, 0.0, 1.0);
  vec3 skyRefl = mix(uHorizonColor, uSkyColor, skyFactor);
  float dayVisibility = 1.0 - uNightFactor * 0.72;
  totalEmissiveRadiance += skyRefl * (0.14 + 0.55 * fresnel) * winMask * dayVisibility;

  float sunSpec = pow(max(dot(reflDir, normalize(uSunDir)), 0.0), 28.0);
  totalEmissiveRadiance += uSunColor * sunSpec * 0.65 * winMask * (1.0 - uNightFactor);

  // Nighttime lit windows (Kelvin warmth + floor correlation + street-level shopfronts)
  float litChance = mix(uOccupancyFactor * 0.78, uOccupancyFactor * 1.05, floorLit);
  float isLit = step(1.0 - litChance, paneRand);
  if (isGroundShop > 0.5) {
    isLit = max(isLit, step(0.42, paneRand));
  }
  vec3 kelvinWarm = vec3(1.0, 0.74, 0.40);   // ~2700K
  vec3 kelvinNeutral = vec3(1.0, 0.89, 0.72); // ~3500K
  vec3 kelvinCool = vec3(0.80, 0.90, 1.0);   // ~5000K
  float tempHash = bHash21(vec2(bayIdx * 3.0 + bSeed * 71.0, floorIdx * 5.0));
  vec3 lampColor = tempHash < 0.55
    ? mix(kelvinWarm, kelvinNeutral, tempHash / 0.55)
    : mix(kelvinNeutral, kelvinCool, (tempHash - 0.55) / 0.45);
  if (isGroundShop > 0.5) lampColor = mix(kelvinWarm, kelvinNeutral, 0.35);

  float nightGlow = uNightFactor * winMask * isLit * (isGroundShop > 0.5 ? 1.45 : 1.05);
  totalEmissiveRadiance += lampColor * nightGlow;
}

if (uNightFactor > 0.01) {
  // Gently dim non-lit architectural surfaces at night so lit windows read crisply
  diffuseColor.rgb *= mix(1.0, 0.72, uNightFactor);
}`
      )
      .replace(
        "#include <opaque_fragment>",
        `float distFromFocus = length(vWorldPos.xy - uFocusPos);
float aerialFog = smoothstep(550.0, 1500.0, distFromFocus) * 0.38;
outgoingLight = mix(outgoingLight, uFogColor, aerialFog);
#include <opaque_fragment>`
      );
  };

  const edgeMaterial = new THREE.LineBasicMaterial({
    color: 0x64748b,
    transparent: true,
    opacity: 0.12,
    depthFunc: THREE.LessEqualDepth,
  });

  let mergedBuildingMesh: THREE.Mesh | null = null;
  let mergedEdgeLines: THREE.LineSegments | null = null;

  // Instanced 3D Trees (tapered trunk + multi-lobe organic canopy, shadow-casting)
  const trunkGeo = new THREE.CylinderGeometry(0.28, 0.52, 3.2, 6);
  trunkGeo.rotateX(Math.PI / 2);
  trunkGeo.translate(0, 0, 1.6);
  const trunkMat = new THREE.MeshLambertMaterial({
    color: 0x7a5c44,
    side: THREE.FrontSide,
    shadowSide: THREE.FrontSide,
  });
  const trunkInstanced = new THREE.InstancedMesh(
    trunkGeo,
    trunkMat,
    MAX_TREES
  );
  trunkInstanced.count = 0;
  trunkInstanced.castShadow = true;
  trunkInstanced.receiveShadow = true;
  trunkInstanced.frustumCulled = false;

  const canopyGeo = buildTreeCanopyGeometry();
  const canopyMat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.FrontSide,
    shadowSide: THREE.FrontSide,
  });
  const canopyInstanced = new THREE.InstancedMesh(
    canopyGeo,
    canopyMat,
    MAX_TREES
  );
  canopyInstanced.count = 0;
  canopyInstanced.castShadow = true;
  canopyInstanced.receiveShadow = true;
  canopyInstanced.frustumCulled = false;

  const treePalette = [
    new THREE.Color(0x528f48),
    new THREE.Color(0x63a157),
    new THREE.Color(0x477d40),
    new THREE.Color(0x70ad63),
    new THREE.Color(0x6c9c4e),
  ];

  scene.add(trunkInstanced);
  scene.add(canopyInstanced);

  interface CachedBuildingGeo {
    building: THREE.BufferGeometry;
    edges: THREE.BufferGeometry | null;
    penthouse: THREE.BufferGeometry | null;
  }

  interface WaterRingItem {
    minLon: number;
    maxLon: number;
    minLat: number;
    maxLat: number;
    ring: number[][];
  }

  interface CityBuildingStore {
    key: string;
    loadedTileKeys: Set<string>;
    loadingTileKeys: Set<string>;
    decodedBuildings: DecodedBuilding[];
    seenBuildingKeys: Set<string>;
    buildingGrid: SpatialGrid<DecodedBuilding>;
    decodedRoadSegments: RoadSegmentItem[];
    seenRoadKeys: Set<string>;
    roadGrid: SpatialGrid<RoadSegmentItem>;
    geometryCache: Map<string, CachedBuildingGeo>;
    waterGrid: SpatialGrid<WaterRingItem>;
    waterTileCount: number;
  }

  function createCityStore(key: string): CityBuildingStore {
    return {
      key,
      loadedTileKeys: new Set<string>(),
      loadingTileKeys: new Set<string>(),
      decodedBuildings: [],
      seenBuildingKeys: new Set<string>(),
      buildingGrid: new SpatialGrid<DecodedBuilding>(0.0005),
      decodedRoadSegments: [],
      seenRoadKeys: new Set<string>(),
      roadGrid: new SpatialGrid<RoadSegmentItem>(0.0005),
      geometryCache: new Map<string, CachedBuildingGeo>(),
      waterGrid: new SpatialGrid<WaterRingItem>(0.001),
      waterTileCount: -1,
    };
  }

  function disposeCityStore(store: CityBuildingStore) {
    for (const entry of store.geometryCache.values()) {
      entry.building.dispose();
      entry.edges?.dispose();
      entry.penthouse?.dispose();
    }
    store.geometryCache.clear();
    store.buildingGrid.clear();
    store.roadGrid.clear();
    store.waterGrid.clear();
  }

  function cityStoreKey(center: [number, number]): string {
    return `${center[0].toFixed(2)}_${center[1].toFixed(2)}`;
  }

  const cityStores = new Map<string, CityBuildingStore>();
  function getOrCreateCityStore(center: [number, number]): CityBuildingStore {
    const key = cityStoreKey(center);
    const existing = cityStores.get(key);
    if (existing) {
      cityStores.delete(key);
      cityStores.set(key, existing);
      return existing;
    }
    const created = createCityStore(key);
    cityStores.set(key, created);
    while (cityStores.size > MAX_CACHED_CITIES) {
      const oldestKey = cityStores.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestStore = cityStores.get(oldestKey);
      if (oldestStore) disposeCityStore(oldestStore);
      cityStores.delete(oldestKey);
    }
    return created;
  }

  let activeStore = getOrCreateCityStore(initialCenter);

  let is3DVisible = true;
  let isEnabled = true;
  let lastViewSignature = "";
  let lastTreeSignature = "";
  let sensorPoints: SensorPoint[] = [];
  let selectedBuildingsSignature = "";
  let tileSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let lastAppliedFocusX = Infinity;
  let lastAppliedFocusY = Infinity;
  let lastShadowFocusX = Infinity;
  let lastShadowFocusY = Infinity;
  let sunDirty = true;

  function markShadowDirty() {
    if (renderer) {
      renderer.shadowMap.needsUpdate = true;
    }
  }

  function applyResolvedQuality(next: ResolvedQualityConfig) {
    const prevShadowSize = resolvedQuality.shadowMapSize;
    const prevShadowsEnabled = resolvedQuality.shadowsEnabled;
    resolvedQuality = next;
    sunLight.castShadow = next.shadowsEnabled && (currentSunState ? currentSunState.altitudeDeg > -2 : true);
    if (next.shadowMapSize !== prevShadowSize || next.shadowsEnabled !== prevShadowsEnabled) {
      sunLight.shadow.mapSize.set(next.shadowMapSize, next.shadowMapSize);
      if (sunLight.shadow.map) {
        sunLight.shadow.map.dispose();
        sunLight.shadow.map = null;
      }
    }
    lastViewSignature = "";
    lastTreeSignature = "";
    sunDirty = true;
    markShadowDirty();
  }

  function setQualityMode(mode: QualityMode) {
    qualityMode = mode;
    autoTierDegraded = false;
    applyResolvedQuality(resolveInitialQualityConfig(mode));
    if (mapRef) syncBuildings(mapRef);
  }

  // Native z=14 unclipped building & road cache
  let tileUrlTemplate: string | null = null;
  let tileJsonPromise: Promise<string | null> | null = null;
  let preloadAbortToken = 0;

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

  function preloadCityTiles(center: [number, number]) {
    if (typeof window === "undefined") return;
    const token = ++preloadAbortToken;
    const limits = cityBounds(center);
    const xMin = lonToTileX(limits[0], SOURCE_ZOOM);
    const xMax = lonToTileX(limits[2], SOURCE_ZOOM);
    const yMin = latToTileY(limits[3], SOURCE_ZOOM);
    const yMax = latToTileY(limits[1], SOURCE_ZOOM);

    const coords: Array<[number, number]> = [];
    for (let tx = xMin; tx <= xMax; tx++) {
      for (let ty = yMin; ty <= yMax; ty++) {
        coords.push([tx, ty]);
      }
    }

    void resolveTileTemplate().then((tpl) => {
      if (!tpl || token !== preloadAbortToken) return;
      const urls = coords
        .map(([tx, ty]) =>
          tpl
            .replace("{z}", String(SOURCE_ZOOM))
            .replace("{x}", String(tx))
            .replace("{y}", String(ty))
        )
        .filter((u) => !hasTileInMemoryCache(u));

      let index = 0;
      const scheduleNext = () => {
        if (token !== preloadAbortToken || index >= urls.length) return;
        const runBatch = () => {
          if (token !== preloadAbortToken || index >= urls.length) return;
          const batch = urls.slice(index, index + 2);
          index += 2;
          void Promise.all(batch.map((u) => fetchCachedTileBuffer(u))).finally(
            scheduleNext
          );
        };
        const ric = (
          window as unknown as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          }
        ).requestIdleCallback;
        if (ric) {
          ric(runBatch, { timeout: 1500 });
        } else {
          setTimeout(runBatch, 180);
        }
      };
      scheduleNext();
    });
  }

  async function loadZ14Tile(x: number, y: number, map: maplibregl.Map) {
    const reqOriginVersion = originVersion;
    const targetStore = activeStore;
    const reqCoverageCenter: [number, number] = [coverageCenter[0], coverageCenter[1]];
    const tKey = `${SOURCE_ZOOM}/${x}/${y}`;
    if (
      targetStore.loadedTileKeys.has(tKey) ||
      targetStore.loadingTileKeys.has(tKey)
    ) {
      return;
    }
    targetStore.loadingTileKeys.add(tKey);

    try {
      const tpl = await resolveTileTemplate();
      if (!tpl || reqOriginVersion !== originVersion) return;
      const url = tpl
        .replace("{z}", String(SOURCE_ZOOM))
        .replace("{x}", String(x))
        .replace("{y}", String(y));

      const buf = await fetchCachedTileBuffer(url);
      if (!buf || reqOriginVersion !== originVersion) return;

      const decoded = await decodeZ14TileInWorker(
        buf,
        x,
        y,
        SOURCE_ZOOM,
        reqCoverageCenter
      );
      if (reqOriginVersion !== originVersion) return;

      for (const segItem of decoded.roadSegments) {
        const rKey = `${Math.round(segItem.ax * 1e5)}_${Math.round(
          segItem.ay * 1e5
        )}_${Math.round(segItem.bx * 1e5)}_${Math.round(segItem.by * 1e5)}`;
        if (!targetStore.seenRoadKeys.has(rKey)) {
          targetStore.seenRoadKeys.add(rKey);
          targetStore.decodedRoadSegments.push(segItem);
          targetStore.roadGrid.insertBBox(
            segItem.minLon,
            segItem.maxLon,
            segItem.minLat,
            segItem.maxLat,
            segItem
          );
        }
      }

      for (const b of decoded.buildings) {
        if (targetStore.seenBuildingKeys.has(b.key)) continue;
        targetStore.seenBuildingKeys.add(b.key);
        targetStore.decodedBuildings.push(b);
        targetStore.buildingGrid.insertBBox(
          b.minLon,
          b.maxLon,
          b.minLat,
          b.maxLat,
          b
        );
      }

      targetStore.loadedTileKeys.add(tKey);
      lastViewSignature = "";
      // Many tile requests finish together; rebuild once after the burst.
      if (tileSyncTimer) clearTimeout(tileSyncTimer);
      tileSyncTimer = setTimeout(() => {
        tileSyncTimer = null;
        if (mapRef === map && reqOriginVersion === originVersion) syncBuildings(map);
      }, 60);
    } catch (error) {
      console.warn("Unable to load 3D building tile", error);
    } finally {
      targetStore.loadingTileKeys.delete(tKey);
    }
  }

  function ensureTilesForBounds(
    west: number,
    south: number,
    east: number,
    north: number,
    map: maplibregl.Map
  ) {
    const limits = cityBounds(coverageCenter);
    west = Math.max(west, limits[0]);
    south = Math.max(south, limits[1]);
    east = Math.min(east, limits[2]);
    north = Math.min(north, limits[3]);
    if (west > east || south > north) return;
    const xMin = lonToTileX(west, SOURCE_ZOOM);
    const xMax = lonToTileX(east, SOURCE_ZOOM);
    const yMin = latToTileY(north, SOURCE_ZOOM);
    const yMax = latToTileY(south, SOURCE_ZOOM);

    for (let tx = xMin; tx <= xMax; tx++) {
      for (let ty = yMin; ty <= yMax; ty++) {
        const key = `${SOURCE_ZOOM}/${tx}/${ty}`;
        if (
          !activeStore.loadedTileKeys.has(key) &&
          !activeStore.loadingTileKeys.has(key)
        ) {
          void loadZ14Tile(tx, ty, map);
        }
      }
    }
  }

  function isWithinSensorRadius(lon: number, lat: number): boolean {
    if (sensorPoints.length === 0) return true;
    const mLon = metersPerDegLon(lat);
    for (const s of sensorPoints) {
      const dLat = (lat - s.lat) * METERS_PER_DEG_LAT;
      const dLon = (lon - s.lon) * mLon;
      if (dLat * dLat + dLon * dLon <= SENSOR_RADIUS_SQ) {
        return true;
      }
    }
    return false;
  }

  // Right-handed ENU (+X East, +Y North) in meters from origin
  function lngLatToMeters(lon: number, lat: number): [number, number] {
    const mc = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
    return [(mc.x - origin.x) / meterScale, (origin.y - mc.y) / meterScale];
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
    const cache = activeStore.geometryCache;
    const cached = cache.get(b.key);
    if (cached) {
      cache.delete(b.key);
      cache.set(b.key, cached);
      buildingGeos.push(cached.building);
      if (resolvedQuality.enablePenthouses && cached.penthouse) {
        buildingGeos.push(cached.penthouse);
      }
      if (resolvedQuality.enableEdges && cached.edges) {
        edgeGeos.push(cached.edges);
      }
      return;
    }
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
    const roofZ = baseZ + depth;

    const rawGeo = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: false,
      curveSegments: 1,
    });
    if (baseZ > 0) {
      rawGeo.translate(0, 0, baseZ);
    }

    const { color, archetype, seed } = parseArchitecturalMaterial(b);
    const edgesGeo = new THREE.EdgesGeometry(rawGeo, 24);
    if (resolvedQuality.enableEdges) {
      edgeGeos.push(edgesGeo);
    }

    const prepared = prepareBuildingGeometry(
      rawGeo,
      color,
      baseZ,
      roofZ,
      seed,
      archetype
    );
    buildingGeos.push(prepared);

    let pentGeo: THREE.BufferGeometry | null = null;
    // Rooftop mechanical penthouse / HVAC volume on mid-to-tall flat buildings
    if (b.heightMeters >= 16 && b.areaSqM >= 220 && baseZ < 2) {
      const [cx, cy] = lngLatToMeters(b.centroidLon, b.centroidLat);
      if (pointInRing(b.centroidLon, b.centroidLat, b.rings[0])) {
        const pW = Math.min(11, Math.max(4.5, Math.sqrt(b.areaSqM) * 0.24));
        const pD = Math.min(9, Math.max(4.0, pW * 0.78));
        const pH = b.heightMeters >= 45 ? 3.8 : 2.6;
        const pentRaw = new THREE.BoxGeometry(pW, pD, pH);
        pentRaw.rotateZ(seed * Math.PI);
        pentRaw.translate(cx, cy, roofZ + pH * 0.5);
        const pentColor = new THREE.Color(0x5b636e);
        pentGeo = prepareBuildingGeometry(
          pentRaw,
          pentColor,
          roofZ,
          roofZ + pH,
          seed,
          4.0
        );
        if (resolvedQuality.enablePenthouses) {
          buildingGeos.push(pentGeo);
        }
      }
    }

    cache.set(b.key, {
      building: prepared,
      edges: edgesGeo,
      penthouse: pentGeo,
    });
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

  function isPointInsideBuilding(lon: number, lat: number): boolean {
    const pad = 0.00003;
    const candidates = activeStore.buildingGrid.queryPoint(lon, lat, pad);
    for (let i = 0; i < candidates.length; i++) {
      const b = candidates[i];
      if (
        lon < b.minLon - pad ||
        lon > b.maxLon + pad ||
        lat < b.minLat - pad ||
        lat > b.maxLat + pad
      ) {
        continue;
      }
      if (pointInRing(lon, lat, b.rings[0])) return true;
    }
    return false;
  }

  function minDistSqToRoads(lon: number, lat: number): number {
    const pad = 0.00018;
    const candidates = activeStore.roadGrid.queryPoint(lon, lat, pad);
    let best = Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const rs = candidates[i];
      if (
        lon < rs.minLon - pad ||
        lon > rs.maxLon + pad ||
        lat < rs.minLat - pad ||
        lat > rs.maxLat + pad
      ) {
        continue;
      }
      const dSq = pointToSegmentDistSqMeters(
        lon,
        lat,
        [rs.ax, rs.ay],
        [rs.bx, rs.by]
      );
      if (dSq < best) best = dSq;
    }
    return best;
  }

  function refreshWaterGrid(map: maplibregl.Map) {
    const tileCount = activeStore.loadedTileKeys.size;
    if (activeStore.waterTileCount === tileCount) return;
    activeStore.waterTileCount = tileCount;
    activeStore.waterGrid.clear();

    const waterFeatures = map.querySourceFeatures("openmaptiles", {
      sourceLayer: "water",
    });
    for (const wf of waterFeatures) {
      const g = wf.geometry;
      const rings =
        g.type === "Polygon"
          ? [g.coordinates[0]]
          : g.type === "MultiPolygon"
            ? g.coordinates.map((p) => p[0])
            : [];
      for (const ring of rings) {
        if (!ring || ring.length < 3) continue;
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
        activeStore.waterGrid.insertBBox(minLon, maxLon, minLat, maxLat, {
          minLon,
          maxLon,
          minLat,
          maxLat,
          ring,
        });
      }
    }
  }

  function isPointInWater(lon: number, lat: number): boolean {
    const candidates = activeStore.waterGrid.queryPoint(lon, lat, 0.00005);
    for (let i = 0; i < candidates.length; i++) {
      const w = candidates[i];
      if (
        lon < w.minLon ||
        lon > w.maxLon ||
        lat < w.minLat ||
        lat > w.maxLat
      ) {
        continue;
      }
      if (pointInRing(lon, lat, w.ring)) return true;
    }
    return false;
  }

  function syncTrees(
    map: maplibregl.Map,
    bounds: { west: number; east: number; south: number; north: number }
  ) {
    const maxTrees = Math.min(MAX_TREES, resolvedQuality.maxTrees);
    const treeSig = `${activeStore.key}_${activeStore.loadedTileKeys.size}_${bounds.west.toFixed(
      3
    )}_${bounds.south.toFixed(3)}_${bounds.east.toFixed(3)}_${bounds.north.toFixed(
      3
    )}_${maxTrees}`;
    if (treeSig === lastTreeSignature) return;
    lastTreeSignature = treeSig;

    refreshWaterGrid(map);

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
    const placedGrid = new SpatialGrid<[number, number]>(0.0003);

    const tryPlaceTree = (
      lon: number,
      lat: number,
      seed: number,
      scaleMin: number,
      scaleRange: number,
      minSpacingMeters: number
    ) => {
      if (treeCount >= maxTrees) return;
      if (isPointInsideBuilding(lon, lat)) return;
      if (isPointInWater(lon, lat)) return;

      const tKey = `${Math.round(lon * 1e5)}_${Math.round(lat * 1e5)}`;
      if (placedKeys.has(tKey)) return;

      const [mx, my] = lngLatToMeters(lon, lat);
      const minSpSq = minSpacingMeters * minSpacingMeters;
      const nearby = placedGrid.queryPoint(lon, lat, 0.00025);
      for (let i = 0; i < nearby.length; i++) {
        const dx = mx - nearby[i][0];
        const dy = my - nearby[i][1];
        if (dx * dx + dy * dy < minSpSq) return;
      }

      placedKeys.add(tKey);
      placedGrid.insertPoint(lon, lat, [mx, my]);

      const scale = scaleMin + hash01(seed + 13) * scaleRange;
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
    };

    // 1. Park & green-space canopy clusters
    for (const f of greenFeatures) {
      if (treeCount >= maxTrees) break;

      const rings =
        f.geometry.type === "Polygon"
          ? [f.geometry.coordinates[0]]
          : f.geometry.type === "MultiPolygon"
            ? f.geometry.coordinates.map((p) => p[0])
            : [];

      for (const ring of rings) {
        if (!ring || ring.length < 3 || treeCount >= maxTrees) continue;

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

        const step = 0.00024;
        const startLon = Math.floor(cWest / step) * step;
        const startLat = Math.floor(cSouth / step) * step;

        for (let lon = startLon; lon <= cEast; lon += step) {
          for (let lat = startLat; lat <= cNorth; lat += step) {
            if (treeCount >= maxTrees) break;
            const seed = Math.round(lon * 1e5) * 31 + Math.round(lat * 1e5);
            const jLon = lon + (hash01(seed) - 0.5) * step * 0.7;
            const jLat = lat + (hash01(seed + 7) - 0.5) * step * 0.7;

            if (distanceMeters(coverageCenter, [jLon, jLat]) > CITY_RADIUS_METERS || !pointInRing(jLon, jLat, ring)) continue;
            if (minDistSqToRoads(jLon, jLat) < 30) continue;
            tryPlaceTree(jLon, jLat, seed, 0.85, 0.65, 11);
          }
        }
      }
    }

    // 2. Boulevard & street-alignment trees along major arteries
    const avenueQuota = Math.min(maxTrees, treeCount + 480);
    for (const rs of activeStore.decodedRoadSegments) {
      if (treeCount >= avenueQuota) break;
      if (!AVENUE_TREE_ROAD_CLASSES.has(rs.cls)) continue;
      if (
        rs.maxLon < bounds.west ||
        rs.minLon > bounds.east ||
        rs.maxLat < bounds.south ||
        rs.minLat > bounds.north
      ) {
        continue;
      }

      const mLon = metersPerDegLon((rs.ay + rs.by) * 0.5);
      const dxM = (rs.bx - rs.ax) * mLon;
      const dyM = (rs.by - rs.ay) * METERS_PER_DEG_LAT;
      const segLen = Math.hypot(dxM, dyM);
      if (segLen < 18) continue;

      const nxM = -dyM / segLen;
      const nyM = dxM / segLen;
      const offsetM = 6.9;
      const steps = Math.floor(segLen / 26);

      for (let si = 1; si <= steps; si++) {
        if (treeCount >= avenueQuota) break;
        const t = si / (steps + 1);
        const midLon = rs.ax + (rs.bx - rs.ax) * t;
        const midLat = rs.ay + (rs.by - rs.ay) * t;

        for (const sideSign of [-1, 1] as const) {
          if (treeCount >= avenueQuota) break;
          const treeLon = midLon + (nxM * offsetM * sideSign) / mLon;
          const treeLat =
            midLat + (nyM * offsetM * sideSign) / METERS_PER_DEG_LAT;
          if (
            treeLon < bounds.west ||
            treeLon > bounds.east ||
            treeLat < bounds.south ||
            treeLat > bounds.north
          ) {
            continue;
          }
          // Ensure tree is clear of intersecting roads at corners
          if (minDistSqToRoads(treeLon, treeLat) < 27) continue;
          const seed =
            Math.round(treeLon * 1e5) * 37 +
            Math.round(treeLat * 1e5) * 13 +
            sideSign;
          tryPlaceTree(treeLon, treeLat, seed, 0.72, 0.36, 22);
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
    markShadowDirty();
  }

  function updateCameraUniform(map: maplibregl.Map) {
    const center = map.getCenter();
    const [cx, cy] = lngLatToMeters(center.lng, center.lat);
    const zoom = map.getZoom();
    const pitchRad = (map.getPitch() * Math.PI) / 180;
    const bearingRad = (map.getBearing() * Math.PI) / 180;
    const canvasHeight = map.getCanvas().clientHeight || 800;
    const worldPx = 512 * Math.pow(2, zoom);
    const metersPerPx =
      (40075016.686 * Math.cos((center.lat * Math.PI) / 180)) / worldPx;
    const fovRad = 0.6435;
    const distMeters =
      ((0.5 * canvasHeight) / Math.tan(fovRad / 2)) * metersPerPx;
    const horiz = distMeters * Math.sin(pitchRad);

    shaderUniforms.uCameraPos.value.set(
      cx - horiz * Math.sin(bearingRad),
      cy - horiz * Math.cos(bearingRad),
      Math.max(20, distMeters * Math.cos(pitchRad))
    );
    shaderUniforms.uFocusPos.value.set(cx, cy);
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
    const [focusX, focusY] = lngLatToMeters(center.lng, center.lat);
    camFocusX = focusX;
    camFocusY = focusY;
    applySunTransform();

    const maxRadiusDeg = Math.max(0.007, 0.014 * Math.pow(2, 15.5 - zoom));
    ensureTilesForBounds(
      center.lng - maxRadiusDeg,
      center.lat - maxRadiusDeg,
      center.lng + maxRadiusDeg,
      center.lat + maxRadiusDeg,
      map
    );

    const maxBuildings = Math.min(MAX_BUILDINGS, resolvedQuality.maxBuildings);
    const sig = `${activeStore.key}_${activeStore.decodedBuildings.length}_${activeStore.loadedTileKeys.size}_${center.lng.toFixed(
      3
    )}_${center.lat.toFixed(3)}_${zoom.toFixed(1)}_${sensorPoints.length}_${maxBuildings}_${resolvedQuality.enableEdges ? 1 : 0}_${resolvedQuality.enablePenthouses ? 1 : 0}`;
    if (sig === lastViewSignature && mergedBuildingMesh) {
      return;
    }
    lastViewSignature = sig;

    const maxDistSq = maxRadiusDeg * maxRadiusDeg;
    const candidates: { b: DecodedBuilding; distSq: number }[] = [];

    for (const b of activeStore.decodedBuildings) {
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
    const limited = candidates.slice(0, maxBuildings);

    const selection = `${limited.map(({ b }) => b.key).sort().join("|")}_${resolvedQuality.enableEdges ? 1 : 0}_${resolvedQuality.enablePenthouses ? 1 : 0}`;
    if (selection !== selectedBuildingsSignature) {
      const buildingGeos: THREE.BufferGeometry[] = [];
      const edgeGeos: THREE.BufferGeometry[] = [];

      for (const { b } of limited) {
        buildExtrudedBuilding(b, buildingGeos, edgeGeos);
      }

      disposeMergedBuildings();

      if (buildingGeos.length > 0) {
        const mergedMeshGeo = mergeGeometries(buildingGeos, false);
        const mergedEdgeGeo =
          resolvedQuality.enableEdges && edgeGeos.length > 0
            ? mergeGeometries(edgeGeos, false)
            : null;

        if (mergedMeshGeo) {
          mergedBuildingMesh = new THREE.Mesh(mergedMeshGeo, buildingMaterial);
          mergedBuildingMesh.castShadow = true;
          mergedBuildingMesh.receiveShadow = true;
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

      selectedBuildingsSignature = selection;

      // Evict stale geometryCache entries AFTER merging so geometries used above stay alive
      while (activeStore.geometryCache.size > MAX_CACHED_BUILDING_GEOMETRIES) {
        const oldest = activeStore.geometryCache.keys().next().value;
        if (oldest === undefined) break;
        const entry = activeStore.geometryCache.get(oldest)!;
        entry.building.dispose();
        entry.edges?.dispose();
        entry.penthouse?.dispose();
        activeStore.geometryCache.delete(oldest);
      }

      markShadowDirty();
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
    const changed = points.length !== sensorPoints.length || points.some((point, i) =>
      point.lat !== sensorPoints[i].lat || point.lon !== sensorPoints[i].lon
    );
    sensorPoints = points;
    if (changed) lastViewSignature = "";
  }

  function setEnabled(enabled: boolean) {
    isEnabled = enabled;
    if (!enabled) {
      is3DVisible = false;
    } else {
      lastViewSignature = "";
    }
  }

  function applySunTransform() {
    lastAppliedFocusX = camFocusX;
    lastAppliedFocusY = camFocusY;
    sunDirty = false;
    if (
      Math.hypot(camFocusX - lastShadowFocusX, camFocusY - lastShadowFocusY) > 35
    ) {
      lastShadowFocusX = camFocusX;
      lastShadowFocusY = camFocusY;
      markShadowDirty();
    }

    shadowPlane.position.set(camFocusX, camFocusY, 0.2);
    shaderUniforms.uFocusPos.value.set(camFocusX, camFocusY);

    if (!currentSunState) {
      sunGroup.visible = false;
      shadowPlane.visible = false;
      return;
    }

    const {
      enuDirectionVector,
      altitudeDeg,
      sunColorHex,
      sunIntensity,
      ambientSkyHex,
      ambientGroundHex,
      ambientIntensity,
      shadowOpacity,
      skyColorHex,
      horizonColorHex,
      fogColorHex,
      nightFactor,
      occupancyFactor,
    } = currentSunState;

    const lightDist = 1100;
    const clampedLightZ = Math.max(0.08, enuDirectionVector.z);
    sunLight.position.set(
      camFocusX + enuDirectionVector.x * lightDist,
      camFocusY + enuDirectionVector.y * lightDist,
      clampedLightZ * lightDist
    );
    sunLight.target.position.set(camFocusX, camFocusY, 0);
    sunLight.target.updateMatrixWorld();

    sunLight.color.set(sunColorHex);
    sunLight.intensity = sunIntensity;
    sunLight.castShadow = resolvedQuality.shadowsEnabled && altitudeDeg > -2;

    hemiLight.color.set(ambientSkyHex);
    hemiLight.groundColor.set(ambientGroundHex);
    hemiLight.intensity = ambientIntensity;

    shadowPlane.visible =
      isEnabled &&
      is3DVisible &&
      resolvedQuality.shadowsEnabled &&
      altitudeDeg > -2;
    shadowPlaneMat.opacity = shadowOpacity;

    edgeMaterial.color.setHex(nightFactor > 0.5 ? 0x94a3b8 : 0x475569);
    edgeMaterial.opacity = 0.12 - nightFactor * 0.07;

    shaderUniforms.uSunDir.value
      .set(enuDirectionVector.x, enuDirectionVector.y, clampedLightZ)
      .normalize();
    shaderUniforms.uSkyColor.value.set(skyColorHex);
    shaderUniforms.uHorizonColor.value.set(horizonColorHex);
    shaderUniforms.uFogColor.value.set(fogColorHex);
    shaderUniforms.uSunColor.value.set(sunColorHex);
    shaderUniforms.uNightFactor.value = nightFactor;
    shaderUniforms.uOccupancyFactor.value = occupancyFactor;

    // Keep the 3D sun orb hidden so it doesn't float among buildings when navigating in 3D.
    sunGroup.visible = false;
  }

  function setSunState(sun: SolarPosition | null) {
    currentSunState = sun;
    sunDirty = true;
    applySunTransform();
    markShadowDirty();
  }

  function setOrigin(center: [number, number]) {
    if (
      Math.abs(center[0] - originCenter[0]) < 0.05 &&
      Math.abs(center[1] - originCenter[1]) < 0.05
    ) {
      return;
    }
    originVersion += 1;
    originCenter = center;
    origin = maplibregl.MercatorCoordinate.fromLngLat(center, 0);
    meterScale = origin.meterInMercatorCoordinateUnits();
    modelMatrix = new THREE.Matrix4()
      .makeTranslation(origin.x, origin.y, 0)
      .scale(new THREE.Vector3(meterScale, -meterScale, meterScale));
    camFocusX = 0;
    camFocusY = 0;
    lastAppliedFocusX = Infinity;
    lastAppliedFocusY = Infinity;
    lastShadowFocusX = Infinity;
    lastShadowFocusY = Infinity;
    if (tileSyncTimer) clearTimeout(tileSyncTimer);
    tileSyncTimer = null;
    disposeMergedBuildings();
    selectedBuildingsSignature = "";
    trunkInstanced.count = 0;
    canopyInstanced.count = 0;
    activeStore = getOrCreateCityStore(center);
    lastViewSignature = "";
    lastTreeSignature = "";
    sunDirty = true;
    applySunTransform();
    markShadowDirty();
  }

  return {
    id: "cartoon-3d-buildings",
    type: "custom",
    renderingMode: "3d",
    syncBuildings,
    setSensorPoints,
    setCoverageCenter(center) {
      coverageCenter = center;
      sensorPoints = [];
    },
    setEnabled,
    setOrigin,
    setSunState,
    setQualityMode,
    preloadCityTiles,

    onAdd(map, gl) {
      mapRef = map;
      renderer = new THREE.WebGLRenderer({
        canvas: map.getCanvas(),
        context: gl,
        antialias: true,
      });
      renderer.autoClear = false;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;
      sunDirty = true;
      applySunTransform();
    },

    render(_gl, options) {
      if (!renderer || !is3DVisible || !isEnabled) return;
      const frameStart = performance.now();
      if (lastRenderStartMs > 0) {
        const delta = frameStart - lastRenderStartMs;
        if (delta > 0 && delta < 250) {
          emaFrameMs = emaFrameMs * 0.85 + delta * 0.15;
          if (
            qualityMode === "auto" &&
            frameStart - lastAdaptiveSwitchMs > 2500
          ) {
            if (!autoTierDegraded && emaFrameMs > 32) {
              autoTierDegraded = true;
              lastAdaptiveSwitchMs = frameStart;
              applyResolvedQuality({
                ...QUALITY_PRESETS.eco,
                maxBuildings: 1100,
                maxTrees: 600,
                enableEdges: false,
                enablePenthouses: false,
              });
            } else if (autoTierDegraded && emaFrameMs < 18) {
              autoTierDegraded = false;
              lastAdaptiveSwitchMs = frameStart;
              applyResolvedQuality(resolveInitialQualityConfig("auto"));
            }
          }
        }
      }
      lastRenderStartMs = frameStart;

      if (mapRef) {
        const c = mapRef.getCenter();
        const [fx, fy] = lngLatToMeters(c.lng, c.lat);
        camFocusX = fx;
        camFocusY = fy;
        updateCameraUniform(mapRef);
      }
      if (
        sunDirty ||
        Math.hypot(camFocusX - lastAppliedFocusX, camFocusY - lastAppliedFocusY) > 1
      ) {
        applySunTransform();
      }
      const matrix = options.defaultProjectionData.mainMatrix;
      tempProjection.fromArray(matrix).multiply(modelMatrix);
      camera.projectionMatrix.copy(tempProjection);

      renderer.resetState();
      renderer.render(scene, camera);
    },

    onRemove() {
      mapRef = null;
      originVersion += 1;
      preloadAbortToken += 1;
      if (tileSyncTimer) clearTimeout(tileSyncTimer);
      tileSyncTimer = null;
      disposeMergedBuildings();
      for (const store of cityStores.values()) {
        disposeCityStore(store);
      }
      cityStores.clear();
      buildingMaterial.dispose();
      edgeMaterial.dispose();
      trunkGeo.dispose();
      trunkMat.dispose();
      canopyGeo.dispose();
      canopyMat.dispose();
      shadowPlaneGeo.dispose();
      shadowPlaneMat.dispose();
      sunCoreGeo.dispose();
      sunCoreMat.dispose();
      sunHaloMat.dispose();
      sunHaloTex?.dispose();
      scene.clear();
      renderer = null;
    },
  };
}
