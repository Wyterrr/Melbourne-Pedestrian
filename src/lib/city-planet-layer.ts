import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { CITY_RADIUS_METERS, cityRing, distanceMeters, type CityCenter } from "@/lib/city-map-geometry";

/** Static geometry and a single star texture; no animation loop or remote tile requests. */
export function createCityPlanetLayer(initialCenter: CityCenter): maplibregl.CustomLayerInterface & {
  setCenter: (center: CityCenter) => void;
} {
  let renderer: THREE.WebGLRenderer | null = null;
  let map: maplibregl.Map | null = null;
  let disposed = false;
  let currentCenter = initialCenter;
  let edgeVisible = true;
  function syncVisibility() {
    if (!map) return;
    if (map.getZoom() > 14.2) {
      const c = map.getCenter();
      if (distanceMeters(currentCenter, [c.lng, c.lat]) < CITY_RADIUS_METERS - 1500) {
        edgeVisible = false;
        return;
      }
    }
    const bounds = map.getBounds();
    edgeVisible = [bounds.getNorthWest(), bounds.getNorthEast(), bounds.getSouthEast(), bounds.getSouthWest()]
      .some(p => distanceMeters(currentCenter, [p.lng, p.lat]) > CITY_RADIUS_METERS - 500);
  }
  const camera = new THREE.Camera();
  const scene = new THREE.Scene();
  const model = new THREE.Matrix4();
  const inverseProjection = new THREE.Matrix4();
  const skyScene = new THREE.Scene();
  const skyCamera = new THREE.Camera();
  const skyMaterial = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      inverseProjection: { value: inverseProjection },
      galaxy: { value: null },
      hasTexture: { value: false },
      viewport: { value: new THREE.Vector2(1, 1) },
      imageAspect: { value: 1.5 },
      originY: { value: 0 },
      meterScale: { value: 1 },
      centerLatitude: { value: 0 },
      radiusH: { value: Math.sin(CITY_RADIUS_METERS / (2 * 6_371_008.8)) ** 2 },
    },
    vertexShader: `
      varying vec2 ndc;
      void main() { ndc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: `
      precision highp float;
      varying vec2 ndc;
      uniform mat4 inverseProjection;
      uniform sampler2D galaxy;
      uniform bool hasTexture;
      uniform vec2 viewport;
      uniform float imageAspect, originY, meterScale, centerLatitude, radiusH;
      void main() {
        vec4 a = inverseProjection * vec4(ndc, -1.0, 1.0);
        vec4 b = inverseProjection * vec4(ndc, 1.0, 1.0);
        vec3 start = a.xyz / a.w;
        vec3 ray = b.xyz / b.w - start;
        float t = -start.z / ray.z;
        if (t > 0.0) {
          vec2 ground = start.xy + ray.xy * t;
          float latitude = atan(sinh(3.14159265359 * (1.0 - 2.0 * (originY + ground.y * meterScale))));
          float dLat = latitude - centerLatitude;
          float dLon = ground.x * meterScale * 6.28318530718;
          float h = pow(sin(dLat * 0.5), 2.0) + cos(latitude) * cos(centerLatitude) * pow(sin(dLon * 0.5), 2.0);
          if (h < radiusH) discard;
        }
        vec2 uv = ndc * 0.5 + 0.5;
        float aspect = viewport.x / viewport.y;
        if (aspect > imageAspect) uv.y = (uv.y - 0.5) * imageAspect / aspect + 0.5;
        else uv.x = (uv.x - 0.5) * aspect / imageAspect + 0.5;
        vec3 color = hasTexture ? texture2D(galaxy, uv).rgb : vec3(0.006, 0.009, 0.022);
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
  const skyGeometry = new THREE.PlaneGeometry(2, 2);
  skyScene.add(new THREE.Mesh(skyGeometry, skyMaterial));

  const rockMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 1, metalness: 0, flatShading: true, side: THREE.DoubleSide,
  });
  const rock = new THREE.Mesh(new THREE.BufferGeometry(), rockMaterial);
  rock.frustumCulled = false;
  scene.add(rock);
  const capMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  const cap = new THREE.Mesh(new THREE.BufferGeometry(), capMaterial);
  cap.frustumCulled = false;
  cap.renderOrder = -1;
  scene.add(cap);
  const atmosphereMaterial = new THREE.MeshBasicMaterial({
    color: 0x7ecbff, transparent: true, opacity: 0.13,
    side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const atmosphere = new THREE.Mesh(new THREE.BufferGeometry(), atmosphereMaterial);
  atmosphere.frustumCulled = false;
  scene.add(atmosphere);
  scene.add(new THREE.AmbientLight(0xb6c4da, 2.2));
  const sun = new THREE.DirectionalLight(0xffe6c6, 3);
  sun.position.set(-12000, -8000, 18000);
  scene.add(sun);

  function setCenter(center: CityCenter) {
    currentCenter = center;
    const origin = maplibregl.MercatorCoordinate.fromLngLat(center);
    const scale = origin.meterInMercatorCoordinateUnits();
    model.makeTranslation(origin.x, origin.y, 0).scale(new THREE.Vector3(scale, scale, scale));
    skyMaterial.uniforms.originY.value = origin.y;
    skyMaterial.uniforms.meterScale.value = scale;
    skyMaterial.uniforms.centerLatitude.value = center[1] * Math.PI / 180;
    const rim = cityRing(center).slice(0, -1).map(point => {
      const p = maplibregl.MercatorCoordinate.fromLngLat(point);
      return new THREE.Vector2((p.x - origin.x) / scale, (p.y - origin.y) / scale);
    });
    const count = rim.length;
    const positions: number[] = [];
    const colors: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const depths = [0, 35, 130, 380, 800, 1250, 1800, 2400];
    const palette = [0x69715a, 0x6b5b43, 0x776a57, 0x716b60, 0x55575a, 0x4b4f55, 0x343b47, 0x222936];
    for (let level = 0; level < depths.length; level++) {
      for (let i = 0; i < count; i++) {
        const angle = i / count * Math.PI * 2;
        const strata = Math.sin(angle * 17) * 0.5 + Math.sin(angle * 37 + level) * 0.3 + Math.sin(angle * 71) * 0.2;
        const taper = level === 0 ? 1 : 1 - level * 0.007 + strata * 0.008;
        const depth = depths[level] * (1 + strata * 0.15);
        positions.push(rim[i].x * taper, rim[i].y * taper, -depth);
        const color = new THREE.Color(palette[level]).multiplyScalar(0.8 + (strata + 1) * 0.16);
        colors.push(color.r, color.g, color.b);
        uvs.push(i / count * 48, depth / 400);
        if (level < depths.length - 1) {
          const a = level * count + i, b = level * count + (i + 1) % count;
          indices.push(a, b, a + count, b, b + count, a + count);
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    rock.geometry.dispose();
    rock.geometry = geometry;
    cap.geometry.dispose();
    cap.geometry = new THREE.ShapeGeometry(new THREE.Shape(rim));

    const haloPositions: number[] = [], haloIndices: number[] = [];
    for (let i = 0; i < count; i++) {
      haloPositions.push(rim[i].x, rim[i].y, 4, rim[i].x * 1.012, rim[i].y * 1.012, -30);
      const a = i * 2, b = ((i + 1) % count) * 2;
      haloIndices.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const halo = new THREE.BufferGeometry();
    halo.setAttribute("position", new THREE.Float32BufferAttribute(haloPositions, 3));
    halo.setIndex(haloIndices);
    atmosphere.geometry.dispose();
    atmosphere.geometry = halo;
    syncVisibility();
    map?.triggerRepaint();
  }

  return {
    id: "city-planet-edge", type: "custom", renderingMode: "3d", setCenter,
    onAdd(currentMap, gl) {
      map = currentMap;
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl });
      renderer.autoClear = false;
      setCenter(initialCenter);
      map.on("move", syncVisibility);
      map.on("resize", syncVisibility);
      // Small, static rock albedo: grain, fissures and sediment bands, shared around the rim.
      const stone = document.createElement("canvas");
      stone.width = stone.height = 256;
      const context = stone.getContext("2d");
      if (context) {
        const pixels = context.createImageData(256, 256);
        const hash = (x: number, y: number) => {
          const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
          return n - Math.floor(n);
        };
        for (let y = 0; y < 256; y++) {
          for (let x = 0; x < 256; x++) {
            const grit = hash(x, y);
            const strata = Math.sin(y * 0.38 + Math.sin(x * 0.065) * 2.4);
            const fissure = Math.pow(Math.max(0, Math.sin(x * 0.21 + Math.sin(y * 0.045) * 3)), 28);
            const value = Math.max(35, Math.min(255, 170 + grit * 65 + strata * 18 - fissure * 80));
            const offset = (y * 256 + x) * 4;
            pixels.data[offset] = value;
            pixels.data[offset + 1] = value;
            pixels.data[offset + 2] = value;
            pixels.data[offset + 3] = 255;
          }
        }
        context.putImageData(pixels, 0, 0);
        const texture = new THREE.CanvasTexture(stone);
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.colorSpace = THREE.SRGBColorSpace;
        rockMaterial.map = texture;
        rockMaterial.needsUpdate = true;
      }
      new THREE.TextureLoader().load("/textures/milky-way.webp", texture => {
        if (disposed) { texture.dispose(); return; }
        texture.generateMipmaps = false;
        texture.minFilter = THREE.LinearFilter;
        skyMaterial.uniforms.galaxy.value = texture;
        skyMaterial.uniforms.hasTexture.value = true;
        skyMaterial.uniforms.imageAspect.value = texture.image.width / texture.image.height;
        map?.triggerRepaint();
      });
    },
    render(_gl, options) {
      if (!renderer || !map || !edgeVisible) return;
      camera.projectionMatrix.fromArray(options.defaultProjectionData.mainMatrix).multiply(model);
      inverseProjection.copy(camera.projectionMatrix).invert();
      skyMaterial.uniforms.viewport.value.set(map.getCanvas().width, map.getCanvas().height);
      renderer.resetState();
      renderer.render(skyScene, skyCamera);
      // Independent depth for the cut-away rock, so terrain tiles outside the island cannot hide it.
      renderer.clearDepth();
      renderer.render(scene, camera);
    },
    onRemove() {
      disposed = true;
      map?.off("move", syncVisibility);
      map?.off("resize", syncVisibility);
      rock.geometry.dispose(); cap.geometry.dispose(); atmosphere.geometry.dispose(); skyGeometry.dispose();
      rockMaterial.map?.dispose();
      rockMaterial.dispose(); capMaterial.dispose(); atmosphereMaterial.dispose();
      (skyMaterial.uniforms.galaxy.value as THREE.Texture | null)?.dispose();
      skyMaterial.dispose(); scene.clear(); skyScene.clear();
      renderer?.dispose(); renderer = null; map = null;
    },
  };
}
