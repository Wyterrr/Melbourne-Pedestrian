import type {
  ReportArchetypeSensor,
  ReportConfidenceCriterion,
  ReportDataConfidence,
  ReportHistogramBin,
  ReportLorenzPoint,
  ReportQuantiles,
} from "@/types/report";

/**
 * Coefficient de Gini sur des valeurs strictement positives (0 = égalité parfaite, 1 = concentration maximale).
 */
export function computeGini(values: number[]): number {
  const clean = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  const n = clean.length;
  if (n < 2) return 0;

  const total = clean.reduce((acc, v) => acc + v, 0);
  if (total <= 0) return 0;

  let weightedSum = 0;
  for (let i = 0; i < n; i++) {
    weightedSum += (2 * (i + 1) - n - 1) * clean[i];
  }
  const gini = weightedSum / (n * total);
  return Math.max(0, Math.min(1, Math.round(gini * 1000) / 1000));
}

/**
 * Courbe de Pareto décroissante (X = % des capteurs les plus fréquentés, Y = % du flux cumulé).
 */
export function computeParetoCurve(values: number[]): {
  points: ReportLorenzPoint[];
  top20PctSharePct: number;
  top5SharePct: number;
} {
  const clean = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => b - a);
  const n = clean.length;
  if (n === 0) {
    return {
      points: [{ sensorPct: 0, volumePct: 0, sensorCount: 0 }],
      top20PctSharePct: 0,
      top5SharePct: 0,
    };
  }

  const total = clean.reduce((acc, v) => acc + v, 0);
  if (total <= 0) {
    return {
      points: [{ sensorPct: 0, volumePct: 0, sensorCount: 0 }],
      top20PctSharePct: 0,
      top5SharePct: 0,
    };
  }

  const points: ReportLorenzPoint[] = [
    { sensorPct: 0, volumePct: 0, sensorCount: 0 },
  ];
  let cum = 0;
  for (let i = 0; i < n; i++) {
    cum += clean[i];
    points.push({
      sensorPct: Math.round(((i + 1) / n) * 1000) / 10,
      volumePct: Math.round((cum / total) * 1000) / 10,
      sensorCount: i + 1,
    });
  }

  // Exact interpolated share at 20% of sensors
  const exactCount20 = 0.2 * n;
  const lo = Math.floor(exactCount20);
  const hi = Math.min(n, Math.ceil(exactCount20));
  const frac = exactCount20 - lo;
  const volLo = points[lo]?.volumePct ?? 0;
  const volHi = points[hi]?.volumePct ?? volLo;
  const top20PctSharePct = Math.round((volLo + (volHi - volLo) * frac) * 10) / 10;

  const top5Idx = Math.min(5, n);
  const top5SharePct = points[top5Idx]?.volumePct ?? 0;

  return { points, top20PctSharePct, top5SharePct };
}

function interpolateSorted(sorted: number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0];
  const idx = p * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

export function computeQuantiles(values: number[]): ReportQuantiles {
  const sorted = values
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);

  if (sorted.length === 0) {
    return {
      min: 0,
      p10: 0,
      p25: 0,
      median: 0,
      mean: 0,
      p75: 0,
      p90: 0,
      max: 0,
      skewnessRatio: 1,
    };
  }

  const mean = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
  const median = interpolateSorted(sorted, 0.5);
  const round1 = (x: number) => Math.round(x * 10) / 10;

  return {
    min: round1(sorted[0]),
    p10: round1(interpolateSorted(sorted, 0.1)),
    p25: round1(interpolateSorted(sorted, 0.25)),
    median: round1(median),
    mean: round1(mean),
    p75: round1(interpolateSorted(sorted, 0.75)),
    p90: round1(interpolateSorted(sorted, 0.9)),
    max: round1(sorted[sorted.length - 1]),
    skewnessRatio:
      median > 0 ? Math.round((mean / median) * 100) / 100 : 1,
  };
}

function niceBinStep(rawStep: number): number {
  if (rawStep <= 0) return 50;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  if (norm <= 1) return mag;
  if (norm <= 2) return 2 * mag;
  if (norm <= 2.5) return 2.5 * mag;
  if (norm <= 5) return 5 * mag;
  return 10 * mag;
}

export function buildHistogram(
  values: number[],
  binCount = 8
): ReportHistogramBin[] {
  const clean = values.filter((v) => Number.isFinite(v) && v >= 0);
  if (clean.length === 0) return [];

  const maxVal = Math.max(...clean);
  if (maxVal === 0) {
    return [{ label: "0", min: 0, max: 1, count: clean.length }];
  }

  const countBins = Math.max(3, Math.min(12, binCount));
  const step = niceBinStep(maxVal / countBins);
  const actualBins = Math.max(3, Math.min(12, Math.ceil(maxVal / step) || 1));

  const bins: ReportHistogramBin[] = Array.from({ length: actualBins }, (_, i) => {
    const min = Math.round(i * step);
    const max = Math.round((i + 1) * step);
    return {
      label: `${min}–${max}`,
      min,
      max,
      count: 0,
    };
  });

  for (const v of clean) {
    const idx = Math.min(actualBins - 1, Math.floor(v / step));
    bins[idx].count += 1;
  }

  return bins;
}

/**
 * Traduit l'indice de Gini (0..1) en qualification lisible en français.
 */
export function qualifyGini(gini: number): {
  label: string;
  description: string;
} {
  if (gini < 0.3) {
    return {
      label: "Répartition équilibrée",
      description:
        "Les piétons sont assez bien répartis entre les rues mesurées.",
    };
  }
  if (gini < 0.45) {
    return {
      label: "Concentration modérée",
      description:
        "Quelques rues dominent, mais le reste du réseau reste bien fréquenté.",
    };
  }
  if (gini < 0.55) {
    return {
      label: "Concentration forte",
      description:
        "Une minorité d'artères majeures absorbe une grande part du trafic.",
    };
  }
  return {
    label: "Concentration très forte",
    description:
      "Le trafic est très polarisé sur une poignée de pôles centraux.",
  };
}

/**
 * Sélectionne jusqu'à 3 capteurs réels distincts représentatifs (calme ≈ P10, typique ≈ médiane, majeur ≈ P90).
 */
export function pickArchetypeSensors(
  sensors: Array<{
    location_id: number;
    sensor_description: string;
    avgHourly: number;
  }>,
  quantiles: ReportQuantiles
): ReportArchetypeSensor[] {
  const active = sensors.filter(
    (s) => Number.isFinite(s.avgHourly) && s.avgHourly > 0
  );
  if (active.length === 0) return [];

  const targets: Array<{
    role: ReportArchetypeSensor["role"];
    label: string;
    quantileLabel: string;
    target: number;
  }> = [
    {
      role: "calm",
      label: "Rue calme",
      quantileLabel: "Repère bas (P10)",
      target: quantiles.p10,
    },
    {
      role: "typical",
      label: "Rue typique",
      quantileLabel: "Repère médian (50 %)",
      target: quantiles.median,
    },
    {
      role: "major",
      label: "Artère majeure",
      quantileLabel: "Repère haut (P90)",
      target: quantiles.p90,
    },
  ];

  const used = new Set<number>();
  const result: ReportArchetypeSensor[] = [];

  for (const t of targets) {
    const candidates = active.filter((s) => !used.has(s.location_id));
    if (candidates.length === 0) break;

    let best = candidates[0];
    let bestDist = Math.abs(best.avgHourly - t.target);
    for (let i = 1; i < candidates.length; i++) {
      const cur = candidates[i];
      const dist = Math.abs(cur.avgHourly - t.target);
      if (
        dist < bestDist ||
        (dist === bestDist && cur.location_id < best.location_id)
      ) {
        best = cur;
        bestDist = dist;
      }
    }

    used.add(best.location_id);
    result.push({
      role: t.role,
      label: t.label,
      quantileLabel: t.quantileLabel,
      location_id: best.location_id,
      sensor_description: best.sensor_description,
      avgHourly: best.avgHourly,
    });
  }

  return result;
}

/**
 * Nettoie les noms de rues / capteurs (remplace `_` par ` · ` et normalise les espaces).
 */
export function formatStreetLabel(raw: string): string {
  return raw
    .replaceAll("_", " · ")
    .replace(/\s*·\s*/g, " · ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Traduit les libellés techniques de sens de passage (`IN`, `OUT`, points cardinaux) en français clair.
 */
export function translateDirectionLabel(dir: string | null): string | null {
  if (!dir) return null;
  const trimmed = dir.trim();
  if (!trimmed) return null;
  switch (trimmed.toLowerCase()) {
    case "in":
      return "Sens entrant (IN)";
    case "out":
      return "Sens sortant (OUT)";
    case "north":
      return "Nord";
    case "south":
      return "Sud";
    case "east":
      return "Est";
    case "west":
      return "Ouest";
    default:
      return trimmed;
  }
}

/**
 * Calcule un score transparent de fiabilité des données sur 100 points (4 critères × 25 pts).
 */
export function computeDataConfidence(params: {
  yearsCovered: number;
  validCalendarDays: number;
  observedDowCount: number;
  activeSensorRatePct: number;
  validDayRatePct: number;
}): ReportDataConfidence {
  const validDays = Math.max(0, Math.round(params.validCalendarDays));
  const years = Math.max(0, Math.round(params.yearsCovered));
  const obsDow = Math.min(7, Math.max(0, Math.round(params.observedDowCount)));
  const activePct = Math.min(100, Math.max(0, params.activeSensorRatePct));
  const validPct = Math.min(100, Math.max(0, params.validDayRatePct));

  const historyScore =
    years >= 2 || validDays >= 365
      ? 25
      : validDays >= 90
        ? 20
        : validDays >= 30
          ? 15
          : validDays >= 7
            ? 10
            : validDays >= 1
              ? 5
              : 0;

  const weekScore = Math.round((obsDow / 7) * 25);
  const sensorScore = Math.round((activePct / 100) * 25);
  const qualityScore = Math.round((validPct / 100) * 25);

  const score = Math.min(
    100,
    Math.max(0, historyScore + weekScore + sensorScore + qualityScore)
  );

  const criteria: ReportConfidenceCriterion[] = [
    {
      id: "history",
      label: "Profondeur historique",
      score: historyScore,
      max: 25,
      detail:
        years >= 2
          ? `${years} ans (${validDays.toLocaleString("fr-FR")} j complets)`
          : `${validDays} jour${validDays > 1 ? "s" : ""} complet${validDays > 1 ? "s" : ""}`,
    },
    {
      id: "week_coverage",
      label: "Couverture semaine / WE",
      score: weekScore,
      max: 25,
      detail: `${obsDow}/7 jours de la semaine observés`,
    },
    {
      id: "sensor_health",
      label: "Capteurs actifs",
      score: sensorScore,
      max: 25,
      detail: `${Math.round(activePct)} % du parc installé actif`,
    },
    {
      id: "day_quality",
      label: "Journées complètes",
      score: qualityScore,
      max: 25,
      detail: `${validPct.toFixed(1).replace(".", ",")} % des journées retenues (≥ 20 h)`,
    },
  ];

  if (score >= 75) {
    return {
      score,
      level: "high",
      label: "Fiabilité élevée",
      summary:
        "Historique long, semaine complète et qualité de mesure solide : les tendances structurelles sont fiables.",
      criteria,
    };
  }
  if (score >= 50) {
    return {
      score,
      level: "medium",
      label: "Fiabilité modérée (période courte)",
      summary:
        "Les ordres de grandeur et pics horaires sont fiables sur la fenêtre mesurée, mais la couverture temporelle reste courte.",
      criteria,
    };
  }
  return {
    score,
    level: "limited",
    label: "Données partielles — prudence",
    summary:
      "Fenêtre courte et/ou part importante de capteurs silencieux : lire les résultats comme une photographie partielle.",
    criteria,
  };
}
