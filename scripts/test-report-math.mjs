import test from "node:test";
import assert from "node:assert/strict";
import {
  computeGini,
  computeParetoCurve,
  computeQuantiles,
  buildHistogram,
  qualifyGini,
  pickArchetypeSensors,
  formatStreetLabel,
  translateDirectionLabel,
  computeDataConfidence,
} from "../src/lib/report-math.ts";

test("computeGini handles empty, single, invalid, uniform, and skewed inputs", () => {
  assert.equal(computeGini([]), 0);
  assert.equal(computeGini([42]), 0);
  assert.equal(computeGini([0, -5, Number.NaN, 10]), 0);
  assert.equal(computeGini([100, 100, 100, 100]), 0);

  const moderate = computeGini([10, 20, 30, 40]);
  const skewed = computeGini([1, 1, 1, 97]);
  assert.ok(moderate > 0 && moderate < skewed);
  assert.ok(skewed > 0.65 && skewed < 1);
  assert.equal(computeGini([1, 1, 1, 97, 0, -10, Number.POSITIVE_INFINITY]), skewed);
});

test("computeParetoCurve handles empty, uniform, and skewed distributions", () => {
  const empty = computeParetoCurve([]);
  assert.equal(empty.top20PctSharePct, 0);
  assert.equal(empty.top5SharePct, 0);
  assert.deepEqual(empty.points[0], { sensorPct: 0, volumePct: 0, sensorCount: 0 });

  const uniform = computeParetoCurve([20, 20, 20, 20, 20]);
  assert.equal(uniform.points.length, 6);
  assert.deepEqual(uniform.points[0], { sensorPct: 0, volumePct: 0, sensorCount: 0 });
  assert.equal(uniform.points.at(-1)?.sensorPct, 100);
  assert.equal(uniform.points.at(-1)?.volumePct, 100);
  assert.equal(uniform.top20PctSharePct, 20);
  assert.equal(uniform.top5SharePct, 100);

  const skewed = computeParetoCurve([5, 5, 10, 10, 10, 10, 10, 10, 10, 820]);
  // Sorted descending: 820, then 10x7, 5x2 => top 20% = 2 of 10 sensors = 830 / 900
  assert.ok(Math.abs(skewed.top20PctSharePct - 92.2) < 0.2);
  // Top 5 of 10: 820 + 4*10 = 860 / 900 = 95.6%
  assert.ok(Math.abs(skewed.top5SharePct - 95.6) < 0.2);
});

test("computeQuantiles handles empty, uniform, and skewed inputs", () => {
  const empty = computeQuantiles([]);
  assert.deepEqual(empty, {
    min: 0,
    p10: 0,
    p25: 0,
    median: 0,
    mean: 0,
    p75: 0,
    p90: 0,
    max: 0,
    skewnessRatio: 1,
  });

  const uniform = computeQuantiles([50, 50, 50, 50]);
  assert.equal(uniform.min, 50);
  assert.equal(uniform.median, 50);
  assert.equal(uniform.mean, 50);
  assert.equal(uniform.max, 50);
  assert.equal(uniform.skewnessRatio, 1);

  const zeroMedian = computeQuantiles([0, 0, 0, 10]);
  assert.equal(zeroMedian.median, 0);
  assert.equal(zeroMedian.skewnessRatio, 1);

  const skewed = computeQuantiles([10, 20, 30, 40, 50, 1000]);
  assert.equal(skewed.min, 10);
  assert.equal(skewed.max, 1000);
  assert.equal(skewed.median, 35);
  assert.ok(skewed.mean > skewed.median);
  assert.ok(skewed.skewnessRatio > 5);
  assert.ok(skewed.min <= skewed.p10 && skewed.p10 <= skewed.p25);
  assert.ok(skewed.p25 <= skewed.median && skewed.median <= skewed.p75);
  assert.ok(skewed.p75 <= skewed.p90 && skewed.p90 <= skewed.max);
});

test("buildHistogram handles empty, constant, and multi-bin distributions", () => {
  assert.deepEqual(buildHistogram([], 8), []);
  assert.deepEqual(buildHistogram([-5, Number.NaN], 8), []);

  const allZero = buildHistogram([0, 0, 0]);
  assert.equal(allZero.length, 1);
  assert.equal(allZero[0].count, 3);

  const constant = buildHistogram([100, 100, 100]);
  assert.ok(constant.length >= 3 && constant.length <= 12);
  assert.equal(constant.reduce((acc, b) => acc + b.count, 0), 3);
  assert.equal(constant.at(-1)?.count, 3);

  const bins = buildHistogram([0, 10, 20, 30, 40, 50, 60, 100], 4);
  assert.equal(bins.length, 4);
  const totalCount = bins.reduce((acc, b) => acc + b.count, 0);
  assert.equal(totalCount, 8);
  for (const bin of bins) {
    assert.ok(bin.min <= bin.max);
    assert.equal(typeof bin.label, "string");
    assert.ok(bin.label.length > 0);
  }
});

test("qualifyGini classifies all four concentration thresholds", () => {
  assert.equal(qualifyGini(0.2).label, "Répartition équilibrée");
  assert.equal(qualifyGini(0.299).label, "Répartition équilibrée");
  assert.equal(qualifyGini(0.3).label, "Concentration modérée");
  assert.equal(qualifyGini(0.449).label, "Concentration modérée");
  assert.equal(qualifyGini(0.45).label, "Concentration forte");
  assert.equal(qualifyGini(0.549).label, "Concentration forte");
  assert.equal(qualifyGini(0.55).label, "Concentration très forte");
  assert.equal(qualifyGini(0.8).label, "Concentration très forte");
});

test("pickArchetypeSensors handles empty, small, and skewed sensor lists with distinct picks", () => {
  const emptyQ = computeQuantiles([]);
  assert.deepEqual(pickArchetypeSensors([], emptyQ), []);
  assert.deepEqual(
    pickArchetypeSensors(
      [{ location_id: 1, sensor_description: "Silent", avgHourly: 0 }],
      emptyQ
    ),
    []
  );

  const twoSensors = [
    { location_id: 1, sensor_description: "Calme", avgHourly: 20 },
    { location_id: 2, sensor_description: "Animee", avgHourly: 300 },
  ];
  const qTwo = computeQuantiles(twoSensors.map((s) => s.avgHourly));
  const picksTwo = pickArchetypeSensors(twoSensors, qTwo);
  assert.equal(picksTwo.length, 2);
  assert.notEqual(picksTwo[0].location_id, picksTwo[1].location_id);

  const manySensors = [
    { location_id: 10, sensor_description: "Impasse A", avgHourly: 12 },
    { location_id: 11, sensor_description: "Rue Calme B", avgHourly: 35 },
    { location_id: 12, sensor_description: "Rue Quartier C", avgHourly: 120 },
    { location_id: 13, sensor_description: "Rue Typique D", avgHourly: 250 },
    { location_id: 14, sensor_description: "Avenue E", avgHourly: 480 },
    { location_id: 15, sensor_description: "Place F", avgHourly: 900 },
    { location_id: 16, sensor_description: "Artère Majeure G", avgHourly: 1400 },
    { location_id: 17, sensor_description: "Silencieux", avgHourly: 0 },
  ];
  const qMany = computeQuantiles(
    manySensors.filter((s) => s.avgHourly > 0).map((s) => s.avgHourly)
  );
  const picksMany = pickArchetypeSensors(manySensors, qMany);
  assert.equal(picksMany.length, 3);
  assert.deepEqual(
    picksMany.map((p) => p.role),
    ["calm", "typical", "major"]
  );
  assert.equal(new Set(picksMany.map((p) => p.location_id)).size, 3);
  assert.ok(picksMany[0].avgHourly < picksMany[1].avgHourly);
  assert.ok(picksMany[1].avgHourly < picksMany[2].avgHourly);
});

test("formatStreetLabel normalizes underscores and spacing cleanly", () => {
  assert.equal(
    formatStreetLabel("Lyon 2_Passage France Pejot_Place Carnot"),
    "Lyon 2 · Passage France Pejot · Place Carnot"
  );
  assert.equal(
    formatStreetLabel("  Lyon 6 _Vitton   Pont SNCF  "),
    "Lyon 6 · Vitton Pont SNCF"
  );
  assert.equal(formatStreetLabel("Rue d'Alsace Lorraine"), "Rue d'Alsace Lorraine");
});

test("translateDirectionLabel translates technical codes and preserves custom street names", () => {
  assert.equal(translateDirectionLabel("IN"), "Sens entrant (IN)");
  assert.equal(translateDirectionLabel(" out "), "Sens sortant (OUT)");
  assert.equal(translateDirectionLabel("North"), "Nord");
  assert.equal(translateDirectionLabel("south"), "Sud");
  assert.equal(translateDirectionLabel("EAST"), "Est");
  assert.equal(translateDirectionLabel("West"), "Ouest");
  assert.equal(translateDirectionLabel("Rue Lapeyrouse"), "Rue Lapeyrouse");
  assert.equal(translateDirectionLabel(null), null);
  assert.equal(translateDirectionLabel("   "), null);
});

test("computeDataConfidence computes high, medium, limited tiers and clamps bounds", () => {
  const high = computeDataConfidence({
    yearsCovered: 18,
    validCalendarDays: 6405,
    observedDowCount: 7,
    activeSensorRatePct: 73.9,
    validDayRatePct: 95.9,
  });
  assert.equal(high.level, "high");
  assert.ok(high.score >= 75 && high.score <= 100);
  assert.equal(high.criteria.length, 4);

  const medium = computeDataConfidence({
    yearsCovered: 1,
    validCalendarDays: 3,
    observedDowCount: 3,
    activeSensorRatePct: 100,
    validDayRatePct: 75,
  });
  assert.equal(medium.level, "medium");
  assert.ok(medium.score >= 50 && medium.score < 75);

  const limited = computeDataConfidence({
    yearsCovered: 1,
    validCalendarDays: 2,
    observedDowCount: 2,
    activeSensorRatePct: 39.4,
    validDayRatePct: 77.1,
  });
  assert.equal(limited.level, "limited");
  assert.ok(limited.score < 50);

  const clamped = computeDataConfidence({
    yearsCovered: -5,
    validCalendarDays: -2,
    observedDowCount: 99,
    activeSensorRatePct: 150,
    validDayRatePct: -20,
  });
  assert.ok(clamped.score >= 0 && clamped.score <= 100);
});
