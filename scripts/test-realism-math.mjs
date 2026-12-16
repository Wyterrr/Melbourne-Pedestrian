import test from "node:test";
import assert from "node:assert/strict";
import {
  compareMatchedMonths,
  computeChainedIndex,
  lastCompleteMonth,
  median,
  trailingTwelveMonths,
} from "../src/lib/panel-index.ts";
import { computeSolarPosition } from "../src/lib/solar.ts";

test("computeChainedIndex stays neutral when quiet sensors join later", () => {
  const rows = [];
  // Sensor 1 present 2018-2020 with constant 1000/h across 12 months
  for (const year of [2018, 2019, 2020]) {
    for (let month = 1; month <= 12; month++) {
      rows.push({
        location_id: 1,
        year,
        month,
        avg_hourly: year === 2020 ? 500 : 1000,
        coverage: 1,
      });
    }
  }
  // Quiet sensor 2 joins in 2020 only (50/h) - shouldn't drag down 2020/2019 link
  for (let month = 1; month <= 12; month++) {
    rows.push({
      location_id: 2,
      year: 2020,
      month,
      avg_hourly: 50,
      coverage: 1,
    });
  }
  // In 2021, both sensors double (+100% vs 2020)
  for (let month = 1; month <= 12; month++) {
    rows.push({ location_id: 1, year: 2021, month, avg_hourly: 1000, coverage: 1 });
    rows.push({ location_id: 2, year: 2021, month, avg_hourly: 100, coverage: 1 });
  }

  const idx = computeChainedIndex(rows, 2019);
  assert.equal(idx.get(2019)?.index, 100);
  assert.equal(idx.get(2018)?.index, 100);
  assert.equal(idx.get(2020)?.index, 50);
  assert.equal(idx.get(2020)?.matchedSensors, 1);
  assert.equal(idx.get(2021)?.index, 100);
  assert.equal(idx.get(2021)?.matchedSensors, 2);
});

test("lastCompleteMonth & trailingTwelveMonths handle partial and full months", () => {
  assert.deepEqual(lastCompleteMonth("2026-12-12"), { year: 2026, month: 11 });
  assert.deepEqual(lastCompleteMonth("2026-01-15"), { year: 2025, month: 12 });
  assert.deepEqual(lastCompleteMonth("2024-02-29"), { year: 2024, month: 2 });

  const win = trailingTwelveMonths({ year: 2026, month: 11 });
  assert.equal(win.length, 12);
  assert.deepEqual(win[0], { year: 2025, month: 12 });
  assert.deepEqual(win[11], { year: 2026, month: 11 });
});

test("compareMatchedMonths requires MIN_MATCHED_MONTHS and ignores low coverage", () => {
  const rows = [];
  for (let m = 1; m <= 12; m++) {
    rows.push({ location_id: 10, year: 2019, month: m, avg_hourly: 100, coverage: 0.9 });
    rows.push({
      location_id: 10,
      year: 2026,
      month: m,
      avg_hourly: 120,
      coverage: m <= 8 ? 0.9 : 0.2,
    });
    // Sensor 11 has only 4 valid months -> should be excluded
    if (m <= 4) {
      rows.push({ location_id: 11, year: 2019, month: m, avg_hourly: 100, coverage: 0.9 });
      rows.push({ location_id: 11, year: 2026, month: m, avg_hourly: 150, coverage: 0.9 });
    }
  }
  const win = trailingTwelveMonths({ year: 2026, month: 12 });
  const cmp = compareMatchedMonths(rows, win, 2019);
  const s10 = cmp.get(10);
  assert.ok(s10);
  assert.equal(s10.matchedMonths, 8);
  assert.ok(Math.abs(s10.ratio - 1.2) < 1e-6);
  assert.equal(cmp.get(11), undefined);
});

test("median computes exact odd and even medians", () => {
  assert.equal(median([]), null);
  assert.equal(median([10, 2, 5]), 5);
  assert.equal(median([10, 2, 6, 4]), 5);
});

test("computeSolarPosition produces accurate ENU vector and night/day factors", () => {
  // Melbourne (Southern Hemisphere): solar noon has sun in the North (+Y in ENU)
  const melNoon = computeSolarPosition({
    date: "2026-06-15",
    hour: 12.5,
    lat: -37.8165,
    lon: 144.9655,
    timeZone: "Australia/Melbourne",
  });
  assert.ok(melNoon.altitudeDeg > 25);
  assert.ok(melNoon.enuDirectionVector.y > 0.3, "Melbourne noon sun should be North (+Y)");
  assert.equal(melNoon.nightFactor, 0);

  // Lyon (Northern Hemisphere): solar noon has sun in the South (-Y in ENU)
  const lyonNoon = computeSolarPosition({
    date: "2026-06-15",
    hour: 13.75,
    lat: 45.764,
    lon: 4.8357,
    timeZone: "Europe/Paris",
  });
  assert.ok(lyonNoon.altitudeDeg > 60);
  assert.ok(lyonNoon.enuDirectionVector.y < -0.2, "Lyon noon sun should be South (-Y)");
  assert.equal(lyonNoon.nightFactor, 0);

  // Midnight in Melbourne
  const melNight = computeSolarPosition({
    date: "2026-06-15",
    hour: 0,
    lat: -37.8165,
    lon: 144.9655,
    timeZone: "Australia/Melbourne",
  });
  assert.ok(melNight.altitudeDeg < -20);
  assert.equal(melNight.phase, "night");
  assert.equal(melNight.nightFactor, 1);
  assert.ok(melNight.occupancyFactor > 0.1 && melNight.occupancyFactor < 0.6);
});
