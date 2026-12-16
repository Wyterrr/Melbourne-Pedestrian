// Indicateurs à panel constant : on ne compare que des couples (capteur, mois calendaire)
// mesurés des deux côtés, ce qui neutralise l'extension du réseau (18 → ~100 capteurs),
// les années partielles et la saisonnalité.

export interface MonthlyStatRow {
  location_id: number;
  year: number;
  month: number;
  avg_hourly: number;
  coverage: number;
}

export interface ChainedIndexPoint {
  index: number | null;
  matchedSensors: number;
  matchedMonths: number;
}

export interface MatchedComparison {
  ratio: number;
  matchedMonths: number;
  avgReference: number;
  avgCurrent: number;
}

export const MIN_MONTH_COVERAGE = 0.5;
export const MIN_MATCHED_MONTHS = 6;

function cellKey(locationId: number, year: number, month: number): string {
  return `${locationId}|${year}|${month}`;
}

function indexValidMonths(rows: MonthlyStatRow[]): Map<string, number> {
  const valid = new Map<string, number>();
  for (const r of rows) {
    if (r.coverage >= MIN_MONTH_COVERAGE && r.avg_hourly >= 0) {
      valid.set(cellKey(r.location_id, r.year, r.month), r.avg_hourly);
    }
  }
  return valid;
}

/**
 * Indice réseau chaîné (base 100 = baseYear) : chaque maillon Y/Y-1 est le ratio des sommes
 * sur les couples (capteur, mois) valides les deux années.
 */
export function computeChainedIndex(
  rows: MonthlyStatRow[],
  baseYear: number
): Map<number, ChainedIndexPoint> {
  const valid = indexValidMonths(rows);
  const years = Array.from(new Set(rows.map((r) => r.year))).sort((a, b) => a - b);
  const links = new Map<number, { ratio: number; sensors: number; months: number }>();

  for (const year of years) {
    let num = 0;
    let den = 0;
    let months = 0;
    const sensors = new Set<number>();
    for (const r of rows) {
      if (r.year !== year) continue;
      const cur = valid.get(cellKey(r.location_id, year, r.month));
      const prev = valid.get(cellKey(r.location_id, year - 1, r.month));
      if (cur === undefined || prev === undefined) continue;
      num += cur;
      den += prev;
      months += 1;
      sensors.add(r.location_id);
    }
    if (months > 0 && den > 0) {
      links.set(year, { ratio: num / den, sensors: sensors.size, months });
    }
  }

  const base = years.includes(baseYear) ? baseYear : years[0];
  const index = new Map<number, number | null>();
  if (base !== undefined) {
    index.set(base, 100);
    for (const year of years) {
      if (year <= base) continue;
      const prev = index.get(year - 1);
      const link = links.get(year);
      index.set(year, prev != null && link ? prev * link.ratio : null);
    }
    for (let i = years.length - 1; i >= 0; i -= 1) {
      const year = years[i];
      if (year >= base) continue;
      const next = index.get(year + 1);
      const link = links.get(year + 1);
      index.set(year, next != null && link ? next / link.ratio : null);
    }
  }

  const out = new Map<number, ChainedIndexPoint>();
  for (const year of years) {
    const link = links.get(year);
    out.set(year, {
      index: index.get(year) ?? null,
      matchedSensors: link?.sensors ?? 0,
      matchedMonths: link?.months ?? 0,
    });
  }
  return out;
}

/** Dernier mois complet (YYYY, MM) à partir de la dernière date de mesure. */
export function lastCompleteMonth(lastDate: string): { year: number; month: number } {
  const [y, m, d] = lastDate.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d >= daysInMonth) return { year: y, month: m };
  return m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
}

/** Les 12 mois glissants se terminant au mois donné (inclus). */
export function trailingTwelveMonths(end: { year: number; month: number }): {
  year: number;
  month: number;
}[] {
  const out: { year: number; month: number }[] = [];
  for (let i = 11; i >= 0; i -= 1) {
    const total = end.year * 12 + (end.month - 1) - i;
    out.push({ year: Math.floor(total / 12), month: (total % 12) + 1 });
  }
  return out;
}

/**
 * Compare, capteur par capteur, une fenêtre de mois à ces mêmes mois calendaires d'une
 * année de référence. Retourne null si moins de MIN_MATCHED_MONTHS couples valides.
 */
export function compareMatchedMonths(
  rows: MonthlyStatRow[],
  window: { year: number; month: number }[],
  referenceYear: number
): Map<number, MatchedComparison> {
  const valid = indexValidMonths(rows);
  const sensors = Array.from(new Set(rows.map((r) => r.location_id)));
  const out = new Map<number, MatchedComparison>();

  for (const id of sensors) {
    let sumCur = 0;
    let sumRef = 0;
    let months = 0;
    for (const { year, month } of window) {
      const cur = valid.get(cellKey(id, year, month));
      const ref = valid.get(cellKey(id, referenceYear, month));
      if (cur === undefined || ref === undefined) continue;
      sumCur += cur;
      sumRef += ref;
      months += 1;
    }
    if (months >= MIN_MATCHED_MONTHS && sumRef > 0) {
      out.set(id, {
        ratio: sumCur / sumRef,
        matchedMonths: months,
        avgReference: sumRef / months,
        avgCurrent: sumCur / months,
      });
    }
  }
  return out;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
