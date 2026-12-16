import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import * as maplibre from "maplibre-gl";
import * as three from "three";

// Exercise the real map helpers without needing a browser or database.
const modules = new Map();
function load(name) {
  if (modules.has(name)) return modules.get(name);
  const path = new URL(`../src/lib/${name}.ts`, import.meta.url);
  const compiled = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const loadedModule = { exports: {} };
  runInNewContext(compiled.outputText, {
    module: loadedModule, exports: loadedModule.exports,
    require: id => id === "three" ? three : id === "maplibre-gl" ? maplibre : load(id.replace("@/lib/", "")),
  });
  modules.set(name, loadedModule.exports);
  return loadedModule.exports;
}
const { cityBounds, cityRing, clampToCity, distanceMeters } = load("city-map-geometry");
const { cityMapStyle, addCityBoundary, switchCityBoundary, showPlanetOverview } = load("city-map-limits");
const { CITIES, CITY_ORDER } = load("cities");

for (const id of CITY_ORDER) {
  test(`${id}: 10 km border, tile bounds and camera constraint agree`, () => {
    const center = CITIES[id].view.center;
    const bounds = cityBounds(center);
    const ring = cityRing(center);
    assert.equal(ring.length, 193);
    assert.deepEqual(ring[0], ring.at(-1));
    for (const point of ring) {
      assert.ok(Math.abs(distanceMeters(center, point) - 10_000) < 1e-6);
      assert.ok(point[0] >= bounds[0] - 1e-10 && point[0] <= bounds[2] + 1e-10);
      assert.ok(point[1] >= bounds[1] - 1e-10 && point[1] <= bounds[3] + 1e-10);
    }
    for (const point of [[0, 0], [180, 80], [-170, -70], center, ...ring]) {
      assert.ok(distanceMeters(center, clampToCity(center, point)) <= 10_000 + 1e-6);
    }
    assert.equal(clampToCity(center, center), center);
  });
}

class MapDouble {
  constructor() {
    this.style = structuredClone(cityMapStyle(CITIES.melbourne.view.center));
    this.style.layers.push({ id: "custom-buildings", type: "custom" });
  }
  stop() {}
  getStyle() { return structuredClone(this.style); }
  getSource(id) { return this.style.sources[id] && { setData: data => { this.style.sources[id].data = data; } }; }
  addSource(id, source) { assert.ok(!this.style.sources[id]); this.style.sources[id] = structuredClone(source); }
  removeSource(id) { assert.ok(!this.style.layers.some(l => l.source === id)); delete this.style.sources[id]; }
  removeLayer(id) { this.style.layers = this.style.layers.filter(l => l.id !== id); }
  addLayer(layer, before) {
    const value = layer.type === "custom" ? { id: layer.id, type: layer.type } : layer;
    assert.ok(!this.style.layers.some(l => l.id === layer.id));
    if (!before) this.style.layers.push(value);
    else {
      const index = this.style.layers.findIndex(l => l.id === before);
      assert.ok(index >= 0);
      this.style.layers.splice(index, 0, value);
    }
  }
}

test("switching cities preserves custom layers, order and night colors", () => {
  const map = new MapDouble();
  addCityBoundary(map, CITIES.melbourne.view.center);
  const order = map.style.layers.map(l => l.id).join(",");
  map.style.layers.find(l => l.id === "water").paint["fill-color"] = "#123456";
  for (const id of [...CITY_ORDER, ...CITY_ORDER].reverse()) {
    switchCityBoundary(map, CITIES[id].view.center);
    assert.equal(map.style.layers.map(l => l.id).join(","), order);
    assert.equal(map.style.layers.find(l => l.id === "water").paint["fill-color"], "#123456");
    assert.equal(JSON.stringify(map.style.sources.openmaptiles.bounds), JSON.stringify(cityBounds(CITIES[id].view.center)));
  }
});

test("planet overview adapts to a small viewport", () => {
  const camera = [];
  for (const width of [390, 1440]) {
    showPlanetOverview({ getCanvas: () => ({ clientWidth: width, clientHeight: 1000 }), easeTo: value => camera.push(value) }, CITIES.lyon.view.center, -16);
  }
  assert.ok(camera[0].zoom < camera[1].zoom);
  assert.ok(camera[0].zoom >= 9.5);
  assert.equal(camera[0].pitch, 52);
});
