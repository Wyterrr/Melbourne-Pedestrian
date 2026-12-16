import { DEFAULT_CITY_ID, resolveCityId, type CityId } from "@/lib/cities";
import { getDbPool } from "@/lib/db";
import { LruCache } from "@/lib/lru-cache";
import {
  compareMatchedMonths,
  computeChainedIndex,
  lastCompleteMonth,
  median,
  trailingTwelveMonths,
  type MonthlyStatRow,
} from "@/lib/panel-index";
import { classifySensorCategory } from "@/lib/sensor-category";
import type {
  AnalyticsKpis,
  AnalyticsMapResponse,
  AnalyticsMode,
  AnalyticsSensorPoint,
  HeatmapCell,
  MonthlySeasonalityPoint,
  NetworkYearPoint,
  SensorDetailAnalyticsResponse,
  SensorHourlyDirectionPoint,
  SensorYearlyPoint,
} from "@/types/analytics";

interface SensorBaseRow {
  city?: string | null;
  location_id: number;
  sensor_name: string | null;
  sensor_description: string | null;
  status: string | null;
  installation_date: string | null;
  direction_1: string | null;
  direction_2: string | null;
  latitude: number;
  longitude: number;
}

interface SummaryJoinRow extends SensorBaseRow {
  avg_all_time: number | null;
  avg_2019: number | null;
  avg_recent: number | null;
  avg_weekday: number | null;
  avg_weekend: number | null;
}

interface DirectionJoinRow extends SensorBaseRow {
  avg_total: number | null;
  avg_dir1: number | null;
  avg_dir2: number | null;
}

interface NightlifeJoinRow extends SensorBaseRow {
  avg_total: number | null;
  night_vol: number | null;
  total_vol: number | null;
  night_share_pct: number | null;
}

interface CommuteJoinRow extends SensorBaseRow {
  avg_total: number | null;
  lunch_avg: number | null;
  evening_avg: number | null;
}

interface TimelineJoinRow extends SensorBaseRow {
  year_avg: number | null;
  year_total: string | number | null;
  year_valid_days: number | null;
  year_coverage: number | null;
  all_time_avg: number | null;
}

const INDEX_BASE_YEAR = 2019;
// Une moyenne annuelle sur moins d'un mois de jours valides n'est pas représentative
const MIN_VALID_DAYS_FOR_YEAR = 30;

const MONTH_LABELS_FR = [
  "janv.",
  "févr.",
  "mars",
  "avr.",
  "mai",
  "juin",
  "juil.",
  "août",
  "sept.",
  "oct.",
  "nov.",
  "déc.",
];

const monthlyCache = new Map<
  CityId,
  { rows: MonthlyStatRow[]; lastDate: string | null; expiresAt: number }
>();

async function getCityMonthlyStats(
  city: CityId
): Promise<{ rows: MonthlyStatRow[]; lastDate: string | null }> {
  const now = Date.now();
  const cached = monthlyCache.get(city);
  if (cached && cached.expiresAt > now) return cached;

  const pool = getDbPool();
  const [rowsRes, lastRes] = await Promise.all([
    pool.query<MonthlyStatRow>(
      `SELECT m.location_id, m.year::INTEGER AS year, m.month::INTEGER AS month,
              m.avg_hourly, m.coverage
       FROM mv_sensor_monthly_stats m
       JOIN sensors s ON s.location_id = m.location_id
       WHERE s.city = $1`,
      [city]
    ),
    pool.query<{ last_date: string | null }>(
      `SELECT TO_CHAR(MAX(m.last_date), 'YYYY-MM-DD') AS last_date
       FROM mv_sensor_summary m
       JOIN sensors s ON s.location_id = m.location_id
       WHERE s.city = $1`,
      [city]
    ),
  ]);

  const entry = {
    rows: rowsRes.rows.map((r) => ({
      location_id: Number(r.location_id),
      year: Number(r.year),
      month: Number(r.month),
      avg_hourly: Number(r.avg_hourly),
      coverage: Number(r.coverage),
    })),
    lastDate: lastRes.rows[0]?.last_date ?? null,
    expiresAt: now + 10 * 60 * 1000,
  };
  monthlyCache.set(city, entry);
  return entry;
}

function recentWindow(lastDate: string | null) {
  if (!lastDate) return null;
  const end = lastCompleteMonth(lastDate);
  const months = trailingTwelveMonths(end);
  const first = months[0];
  const label = `${MONTH_LABELS_FR[first.month - 1]} ${first.year} – ${MONTH_LABELS_FR[end.month - 1]} ${end.year}`;
  return { months, label };
}

function formatSignedPct(val: number): string {
  const rounded = Math.round(val);
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

function shortDirectionLabel(dir: string | null, fallback: string): string {
  if (!dir) return fallback;
  const trimmed = dir.trim();
  if (trimmed.length <= 2) return trimmed.toUpperCase();
  return trimmed[0].toUpperCase();
}

function directionToBearingDeg(dir: string | null): number | null {
  if (!dir) return null;
  const norm = dir.trim().toLowerCase();
  if (norm === "north" || norm === "nord" || norm === "n") return 0;
  if (norm === "ne" || norm === "northeast" || norm === "nord-est") return 45;
  if (norm === "east" || norm === "est" || norm === "e") return 90;
  if (norm === "se" || norm === "southeast" || norm === "sud-est") return 135;
  if (norm === "south" || norm === "sud" || norm === "s") return 180;
  if (norm === "sw" || norm === "so" || norm === "southwest" || norm === "sud-ouest")
    return 225;
  if (norm === "west" || norm === "ouest" || norm === "w" || norm === "o")
    return 270;
  if (norm === "nw" || norm === "no" || norm === "northwest" || norm === "nord-ouest")
    return 315;
  return null;
}

const analyticsMapCache = new LruCache<string, AnalyticsMapResponse>(
  200,
  5 * 60 * 1000
);
const sensorDetailCache = new LruCache<
  number,
  SensorDetailAnalyticsResponse | null
>(150, 5 * 60 * 1000);

export async function getAnalyticsMapData(
  mode: AnalyticsMode,
  year: number,
  hour: number,
  city: CityId = DEFAULT_CITY_ID
): Promise<AnalyticsMapResponse> {
  return analyticsMapCache.getOrCompute(
    `${city}:${mode}:${year}:${hour}`,
    async () => {
  const pool = getDbPool();

  const [networkResult, monthly] = await Promise.all([
    pool.query<{
      year: number;
      active_sensors: number;
      avg_per_sensor: number;
      total_count: string;
      avg_coverage: number;
    }>(
      `
      SELECT
        y.year::INTEGER AS year,
        COUNT(*)::INTEGER AS active_sensors,
        ROUND(AVG(y.avg_hourly)::NUMERIC, 1)::DOUBLE PRECISION AS avg_per_sensor,
        SUM(y.total_count)::TEXT AS total_count,
        AVG(y.coverage)::DOUBLE PRECISION AS avg_coverage
      FROM mv_sensor_yearly_stats y
      JOIN sensors s ON s.location_id = y.location_id
      WHERE s.city = $1
      GROUP BY y.year
      ORDER BY y.year ASC
    `,
      [city]
    ),
    getCityMonthlyStats(city),
  ]);

  const chained = computeChainedIndex(monthly.rows, INDEX_BASE_YEAR);
  const indexBaseYear = chained.has(INDEX_BASE_YEAR)
    ? INDEX_BASE_YEAR
    : (Array.from(chained.keys())[0] ?? null);

  const networkHistory: NetworkYearPoint[] = networkResult.rows.map((r) => {
    const point = chained.get(Number(r.year));
    return {
      year: Number(r.year),
      activeSensors: Number(r.active_sensors),
      avgPerSensor: Number(r.avg_per_sensor),
      totalCount: Number(r.total_count),
      coverage: Number(r.avg_coverage),
      index: point?.index != null ? Math.round(point.index * 10) / 10 : null,
      matchedSensors: point?.matchedSensors ?? 0,
    };
  });

  const availableYears = networkHistory.map((p) => p.year);
  const resolvedYear = availableYears.includes(year)
    ? year
    : (availableYears[availableYears.length - 1] ?? 2026);

  let sensors: AnalyticsSensorPoint[] = [];
  let kpis: AnalyticsKpis;
  let comparisonWindowLabel: string | null = null;
  let methodologyNote =
    "Moyennes calculées exclusivement sur jours valides (≥ 20 h publiées et total > 0).";

  if (mode === "recovery") {
    const res = await pool.query<SummaryJoinRow>(
      `
      SELECT
        s.location_id,
        s.sensor_name,
        s.sensor_description,
        s.status,
        s.installation_date::TEXT AS installation_date,
        s.direction_1,
        s.direction_2,
        s.latitude,
        s.longitude,
        m.avg_all_time,
        m.avg_2019,
        m.avg_recent,
        m.avg_weekday,
        m.avg_weekend
      FROM sensors s
      LEFT JOIN mv_sensor_summary m ON m.location_id = s.location_id
      WHERE s.city = $1 AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL
      ORDER BY s.location_id ASC
    `,
      [city]
    );

    // 12 derniers mois complets vs ces mêmes mois en 2019, capteur par capteur
    const window = recentWindow(monthly.lastDate);
    comparisonWindowLabel = window?.label ?? null;
    methodologyNote =
      "Comparaison à mois calendaires appariés (≥ 6 mois valides, couverture ≥ 50 %) · Évolution réseau pondérée par le volume.";

    const matched = window
      ? compareMatchedMonths(monthly.rows, window.months, INDEX_BASE_YEAR)
      : new Map<
          number,
          ReturnType<typeof compareMatchedMonths> extends Map<number, infer V>
            ? V
            : never
        >();

    const validValues: number[] = [];
    let positiveCount = 0;
    let negativeCount = 0;
    let sumCurrent = 0;
    let sumReference = 0;

    sensors = res.rows.map((row) => {
      const cmp = matched.get(row.location_id);
      const recoveryPct = cmp ? (cmp.ratio - 1) * 100 : null;

      if (cmp && recoveryPct !== null) {
        validValues.push(recoveryPct);
        sumCurrent += cmp.avgCurrent * cmp.matchedMonths;
        sumReference += cmp.avgReference * cmp.matchedMonths;
        if (recoveryPct >= 0) positiveCount += 1;
        else negativeCount += 1;
      }

      return {
        location_id: row.location_id,
        sensor_name: row.sensor_name ?? `Capteur ${row.location_id}`,
        sensor_description:
          row.sensor_description ?? row.sensor_name ?? `Capteur ${row.location_id}`,
        status: row.status ?? "A",
        installation_date: row.installation_date,
        direction_1: row.direction_1,
        direction_2: row.direction_2,
        lat: Number(row.latitude),
        lon: Number(row.longitude),
        metricValue: recoveryPct !== null ? Math.round(recoveryPct * 10) / 10 : null,
        metricLabel:
          recoveryPct !== null
            ? formatSignedPct(recoveryPct)
            : row.avg_recent !== null
              ? "Post-2019"
              : "Inactif",
        volumeAvg: Number(cmp?.avgCurrent ?? row.avg_recent ?? row.avg_all_time ?? 0),
        secondaryValue: cmp?.avgReference ?? row.avg_2019,
        hasData: recoveryPct !== null,
        avg2019: cmp ? Math.round(cmp.avgReference * 10) / 10 : row.avg_2019,
        avgRecent: cmp ? Math.round(cmp.avgCurrent * 10) / 10 : row.avg_recent,
        matchedMonths: cmp?.matchedMonths ?? null,
      };
    });

    // Évolution du réseau = ratio des sommes (pondéré par le volume), pas moyenne des %
    const networkPct =
      sumReference > 0 ? (sumCurrent / sumReference - 1) * 100 : null;
    const medianPct = median(validValues);

    kpis = {
      headlineLabel: window
        ? `Fréquentation ${window.label} vs mêmes mois 2019`
        : "Évolution vs 2019",
      headlineValue: networkPct !== null ? formatSignedPct(networkPct) : "—",
      subLabel:
        validValues.length > 0
          ? `${validValues.length} capteurs appariés · médiane ${formatSignedPct(medianPct ?? 0)} · ${positiveCount} en hausse · ${negativeCount} en retrait`
          : "Aucun capteur mesuré à la fois en 2019 et sur les 12 derniers mois",
      sensorsWithMetric: validValues.length,
      totalSensors: sensors.length,
      positiveCount,
      negativeCount,
    };
  } else if (mode === "profile") {
    methodologyNote =
      "Jours valides ≥ 20 h publiées · Écart réseau pondéré par le volume (période récente 2024–2026).";
    const res = await pool.query<SummaryJoinRow>(
      `
      SELECT
        s.location_id,
        s.sensor_name,
        s.sensor_description,
        s.status,
        s.installation_date::TEXT AS installation_date,
        s.direction_1,
        s.direction_2,
        s.latitude,
        s.longitude,
        m.avg_all_time,
        m.avg_2019,
        m.avg_recent,
        m.avg_weekday,
        m.avg_weekend
      FROM sensors s
      LEFT JOIN mv_sensor_summary m ON m.location_id = s.location_id
      WHERE s.city = $1 AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL
      ORDER BY s.location_id ASC
    `,
      [city]
    );

    const diffs: number[] = [];
    let leisureCount = 0;
    let commuterCount = 0;
    let sumWeekday = 0;
    let sumWeekend = 0;

    sensors = res.rows.map((row) => {
      const hasProfile =
        row.avg_weekday !== null &&
        row.avg_weekday > 0 &&
        row.avg_weekend !== null;
      const diffPct = hasProfile
        ? ((row.avg_weekend! - row.avg_weekday!) / row.avg_weekday!) * 100
        : null;

      if (diffPct !== null) {
        diffs.push(diffPct);
        sumWeekday += row.avg_weekday!;
        sumWeekend += row.avg_weekend!;
        if (diffPct >= 0) leisureCount += 1;
        else commuterCount += 1;
      }

      return {
        location_id: row.location_id,
        sensor_name: row.sensor_name ?? `Capteur ${row.location_id}`,
        sensor_description:
          row.sensor_description ?? row.sensor_name ?? `Capteur ${row.location_id}`,
        status: row.status ?? "A",
        installation_date: row.installation_date,
        direction_1: row.direction_1,
        direction_2: row.direction_2,
        lat: Number(row.latitude),
        lon: Number(row.longitude),
        metricValue: diffPct !== null ? Math.round(diffPct * 10) / 10 : null,
        metricLabel: diffPct !== null ? formatSignedPct(diffPct) : "N/A",
        volumeAvg: Number(row.avg_recent ?? row.avg_all_time ?? 0),
        secondaryValue: row.avg_weekday,
        hasData: diffPct !== null,
        avgWeekday: row.avg_weekday,
        avgWeekend: row.avg_weekend,
      };
    });

    const weightedDiff =
      sumWeekday > 0 ? ((sumWeekend - sumWeekday) / sumWeekday) * 100 : 0;
    const medianDiff = median(diffs);

    kpis = {
      headlineLabel: "Écart réseau Week-end vs Semaine",
      headlineValue: diffs.length > 0 ? formatSignedPct(weightedDiff) : "—",
      subLabel:
        diffs.length > 0
          ? `médiane ${formatSignedPct(medianDiff ?? 0)} · ${commuterCount} bureaux · ${leisureCount} loisirs`
          : "Données insuffisantes",
      sensorsWithMetric: diffs.length,
      totalSensors: sensors.length,
      positiveCount: leisureCount,
      negativeCount: commuterCount,
    };
  } else if (mode === "direction") {
    methodologyNote =
      "Direction mesurée depuis fin 2022 sur jours valides · Flèches orientées vers le flux dominant à l'heure choisie.";
    const res = await pool.query<DirectionJoinRow>(
      `
      SELECT
        s.location_id,
        s.sensor_name,
        s.sensor_description,
        s.status,
        s.installation_date::TEXT AS installation_date,
        s.direction_1,
        s.direction_2,
        s.latitude,
        s.longitude,
        ROUND(
          (SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
            / NULLIF(SUM(d.sample_count), 0))::NUMERIC,
          1
        )::DOUBLE PRECISION AS avg_total,
        ROUND(
          (SUM(d.avg_dir1 * d.sample_count) FILTER (WHERE d.avg_dir1 IS NOT NULL)
            / NULLIF(SUM(d.sample_count) FILTER (WHERE d.avg_dir1 IS NOT NULL), 0))::NUMERIC,
          1
        )::DOUBLE PRECISION AS avg_dir1,
        ROUND(
          (SUM(d.avg_dir2 * d.sample_count) FILTER (WHERE d.avg_dir2 IS NOT NULL)
            / NULLIF(SUM(d.sample_count) FILTER (WHERE d.avg_dir2 IS NOT NULL), 0))::NUMERIC,
          1
        )::DOUBLE PRECISION AS avg_dir2
      FROM sensors s
      LEFT JOIN mv_sensor_dow_hour_stats d
        ON d.location_id = s.location_id AND d.hourday = $1
      WHERE s.city = $2 AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL
      GROUP BY
        s.location_id, s.sensor_name, s.sensor_description, s.status,
        s.installation_date, s.direction_1, s.direction_2, s.latitude, s.longitude
      ORDER BY s.location_id ASC
    `,
      [hour, city]
    );

    const dir1Shares: number[] = [];
    const dominantShares: number[] = [];
    let dir1DominantCount = 0;
    let dir2DominantCount = 0;

    sensors = res.rows.map((row) => {
      const d1 = row.avg_dir1 ?? 0;
      const d2 = row.avg_dir2 ?? 0;
      const sum = d1 + d2;
      const hasDir =
        row.avg_dir1 !== null && row.avg_dir2 !== null && sum > 0;

      const dir1Pct = hasDir ? (d1 / sum) * 100 : null;
      const dir2Pct = hasDir ? (d2 / sum) * 100 : null;
      // Bias in [-100, +100]: positive = Direction 1 dominant, negative = Direction 2 dominant
      const biasPct = hasDir ? ((d1 - d2) / sum) * 100 : null;

      if (dir1Pct !== null && dir2Pct !== null && biasPct !== null) {
        dir1Shares.push(dir1Pct);
        dominantShares.push(Math.max(dir1Pct, dir2Pct));
        if (biasPct >= 0) dir1DominantCount += 1;
        else dir2DominantCount += 1;
      }

      const d1Short = shortDirectionLabel(row.direction_1, "D1");
      const d2Short = shortDirectionLabel(row.direction_2, "D2");
      let label = "Sans dir.";
      let dominantDirection: string | null = null;
      let bearingDeg: number | null = null;

      if (dir1Pct !== null && dir2Pct !== null) {
        const isD1 = dir1Pct >= dir2Pct;
        dominantDirection = isD1 ? row.direction_1 : row.direction_2;
        bearingDeg = directionToBearingDeg(dominantDirection);
        label = isD1
          ? `${Math.round(dir1Pct)}% ${d1Short}`
          : `${Math.round(dir2Pct)}% ${d2Short}`;
      }

      return {
        location_id: row.location_id,
        sensor_name: row.sensor_name ?? `Capteur ${row.location_id}`,
        sensor_description:
          row.sensor_description ?? row.sensor_name ?? `Capteur ${row.location_id}`,
        status: row.status ?? "A",
        installation_date: row.installation_date,
        direction_1: row.direction_1,
        direction_2: row.direction_2,
        lat: Number(row.latitude),
        lon: Number(row.longitude),
        metricValue: biasPct !== null ? Math.round(biasPct * 10) / 10 : null,
        metricLabel: label,
        volumeAvg: Number(row.avg_total ?? 0),
        secondaryValue: dir1Pct !== null ? Math.round(dir1Pct * 10) / 10 : null,
        hasData: hasDir,
        dir1Pct: dir1Pct !== null ? Math.round(dir1Pct * 10) / 10 : null,
        dir2Pct: dir2Pct !== null ? Math.round(dir2Pct * 10) / 10 : null,
        dir1Avg: row.avg_dir1,
        dir2Avg: row.avg_dir2,
        dominantDirection,
        bearingDeg,
      };
    });

    const avgShare =
      dir1Shares.length > 0
        ? dir1Shares.reduce((a, b) => a + b, 0) / dir1Shares.length
        : 50;
    const medianDom = median(dominantShares);

    kpis = {
      headlineLabel: `Part moyenne Direction 1 à ${String(hour).padStart(2, "0")}:00`,
      headlineValue: `${Math.round(avgShare)}%`,
      subLabel:
        dir1Shares.length > 0
          ? `${dir1DominantCount} Dir.1 · ${dir2DominantCount} Dir.2 · asymétrie médiane ${Math.round(medianDom ?? 50)}%`
          : "Aucun capteur directionnel actif",
      sensorsWithMetric: dir1Shares.length,
      totalSensors: sensors.length,
      positiveCount: dir1DominantCount,
      negativeCount: dir2DominantCount,
    };
  } else if (mode === "nightlife") {
    methodologyNote =
      "Tranche 20h–02h sur jours valides ≥ 20 h · Heures nocturnes omises depuis 2023 comptées à 0.";
    const res = await pool.query<NightlifeJoinRow>(
      `
      SELECT
        s.location_id,
        s.sensor_name,
        s.sensor_description,
        s.status,
        s.installation_date::TEXT AS installation_date,
        s.direction_1,
        s.direction_2,
        s.latitude,
        s.longitude,
        ROUND(
          (SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
            / NULLIF(SUM(d.sample_count), 0))::NUMERIC,
          1
        )::DOUBLE PRECISION AS avg_total,
        SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
          FILTER (WHERE d.hourday IN (20, 21, 22, 23, 0, 1))::DOUBLE PRECISION AS night_vol,
        SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)::DOUBLE PRECISION AS total_vol,
        (
          SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
            FILTER (WHERE d.hourday IN (20, 21, 22, 23, 0, 1))
          / NULLIF(SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count), 0) * 100.0
        )::DOUBLE PRECISION AS night_share_pct
      FROM sensors s
      LEFT JOIN mv_sensor_dow_hour_stats d ON d.location_id = s.location_id
      WHERE s.city = $1 AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL
      GROUP BY
        s.location_id, s.sensor_name, s.sensor_description, s.status,
        s.installation_date, s.direction_1, s.direction_2, s.latitude, s.longitude
      ORDER BY s.location_id ASC
    `,
      [city]
    );

    let sumNightVol = 0;
    let sumTotalVol = 0;
    const shares: number[] = [];
    for (const r of res.rows) {
      if (
        r.night_share_pct !== null &&
        Number.isFinite(r.night_share_pct) &&
        r.total_vol !== null &&
        r.total_vol > 0
      ) {
        shares.push(r.night_share_pct);
        sumNightVol += r.night_vol ?? 0;
        sumTotalVol += r.total_vol;
      }
    }

    const networkNightShare =
      sumTotalVol > 0 ? (sumNightVol / sumTotalVol) * 100 : 13.5;
    const medianShare = median(shares);

    let nightlifeCount = 0;
    let daytimeCount = 0;

    sensors = res.rows.map((row) => {
      const hasNight =
        row.night_share_pct !== null &&
        Number.isFinite(row.night_share_pct) &&
        networkNightShare > 0;
      const relPct = hasNight
        ? ((row.night_share_pct! - networkNightShare) / networkNightShare) * 100
        : null;

      if (relPct !== null) {
        if (relPct >= 0) nightlifeCount += 1;
        else daytimeCount += 1;
      }

      return {
        location_id: row.location_id,
        sensor_name: row.sensor_name ?? `Capteur ${row.location_id}`,
        sensor_description:
          row.sensor_description ?? row.sensor_name ?? `Capteur ${row.location_id}`,
        status: row.status ?? "A",
        installation_date: row.installation_date,
        direction_1: row.direction_1,
        direction_2: row.direction_2,
        lat: Number(row.latitude),
        lon: Number(row.longitude),
        metricValue: relPct !== null ? Math.round(relPct * 10) / 10 : null,
        metricLabel: relPct !== null ? formatSignedPct(relPct) : "N/A",
        volumeAvg: Number(row.avg_total ?? 0),
        secondaryValue:
          row.night_share_pct !== null
            ? Math.round(row.night_share_pct * 10) / 10
            : null,
        hasData: hasNight,
      };
    });

    kpis = {
      headlineLabel: "Part nocturne réseau (20h–02h)",
      headlineValue: shares.length > 0 ? `${networkNightShare.toFixed(1)}%` : "—",
      subLabel:
        shares.length > 0
          ? `médiane ${(medianShare ?? networkNightShare).toFixed(1)}% · ${nightlifeCount} nocturnes · ${daytimeCount} diurnes`
          : "Données insuffisantes",
      sensorsWithMetric: shares.length,
      totalSensors: sensors.length,
      positiveCount: nightlifeCount,
      negativeCount: daytimeCount,
    };
  } else if (mode === "commute") {
    methodologyNote =
      "Jours ouvrés (lun–ven) sur jours valides · Comparaison pondérée 17h–19h vs 12h–14h.";
    const res = await pool.query<CommuteJoinRow>(
      `
      SELECT
        s.location_id,
        s.sensor_name,
        s.sensor_description,
        s.status,
        s.installation_date::TEXT AS installation_date,
        s.direction_1,
        s.direction_2,
        s.latitude,
        s.longitude,
        ROUND(
          (SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
            / NULLIF(SUM(d.sample_count), 0))::NUMERIC,
          1
        )::DOUBLE PRECISION AS avg_total,
        ROUND(
          (SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
              FILTER (WHERE d.isodow BETWEEN 1 AND 5 AND d.hourday BETWEEN 12 AND 14)
            / NULLIF(SUM(d.sample_count) FILTER (WHERE d.isodow BETWEEN 1 AND 5 AND d.hourday BETWEEN 12 AND 14), 0))::NUMERIC,
          1
        )::DOUBLE PRECISION AS lunch_avg,
        ROUND(
          (SUM(COALESCE(d.avg_count_recent, d.avg_count_all) * d.sample_count)
              FILTER (WHERE d.isodow BETWEEN 1 AND 5 AND d.hourday BETWEEN 17 AND 19)
            / NULLIF(SUM(d.sample_count) FILTER (WHERE d.isodow BETWEEN 1 AND 5 AND d.hourday BETWEEN 17 AND 19), 0))::NUMERIC,
          1
        )::DOUBLE PRECISION AS evening_avg
      FROM sensors s
      LEFT JOIN mv_sensor_dow_hour_stats d ON d.location_id = s.location_id
      WHERE s.city = $1 AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL
      GROUP BY
        s.location_id, s.sensor_name, s.sensor_description, s.status,
        s.installation_date, s.direction_1, s.direction_2, s.latitude, s.longitude
      ORDER BY s.location_id ASC
    `,
      [city]
    );

    const diffs: number[] = [];
    let eveningCount = 0;
    let lunchCount = 0;
    let sumLunch = 0;
    let sumEvening = 0;

    sensors = res.rows.map((row) => {
      const hasCommute =
        row.lunch_avg !== null &&
        row.lunch_avg > 0 &&
        row.evening_avg !== null;
      const diffPct = hasCommute
        ? ((row.evening_avg! - row.lunch_avg!) / row.lunch_avg!) * 100
        : null;

      if (diffPct !== null) {
        diffs.push(diffPct);
        sumLunch += row.lunch_avg!;
        sumEvening += row.evening_avg!;
        if (diffPct >= 0) eveningCount += 1;
        else lunchCount += 1;
      }

      return {
        location_id: row.location_id,
        sensor_name: row.sensor_name ?? `Capteur ${row.location_id}`,
        sensor_description:
          row.sensor_description ?? row.sensor_name ?? `Capteur ${row.location_id}`,
        status: row.status ?? "A",
        installation_date: row.installation_date,
        direction_1: row.direction_1,
        direction_2: row.direction_2,
        lat: Number(row.latitude),
        lon: Number(row.longitude),
        metricValue: diffPct !== null ? Math.round(diffPct * 10) / 10 : null,
        metricLabel: diffPct !== null ? formatSignedPct(diffPct) : "N/A",
        volumeAvg: Number(row.avg_total ?? 0),
        secondaryValue: row.lunch_avg,
        hasData: hasCommute,
      };
    });

    const weightedDiff =
      sumLunch > 0 ? ((sumEvening - sumLunch) / sumLunch) * 100 : 0;
    const medianDiff = median(diffs);

    kpis = {
      headlineLabel: "Écart réseau Soir (17h–19h) vs Midi",
      headlineValue: diffs.length > 0 ? formatSignedPct(weightedDiff) : "—",
      subLabel:
        diffs.length > 0
          ? `médiane ${formatSignedPct(medianDiff ?? 0)} · ${eveningCount} soir · ${lunchCount} midi`
          : "Données insuffisantes",
      sensorsWithMetric: diffs.length,
      totalSensors: sensors.length,
      positiveCount: eveningCount,
      negativeCount: lunchCount,
    };
  } else {
    // timeline mode: selected year vs sensor historical average
    methodologyNote =
      "Indice chaîné à panel et mois constants (neutralise l'extension 18 → ~100 capteurs) · Moyennes sur jours valides ≥ 20 h.";
    const res = await pool.query<TimelineJoinRow>(
      `
      SELECT
        s.location_id,
        s.sensor_name,
        s.sensor_description,
        s.status,
        s.installation_date::TEXT AS installation_date,
        s.direction_1,
        s.direction_2,
        s.latitude,
        s.longitude,
        y.avg_hourly AS year_avg,
        y.total_count AS year_total,
        y.valid_days AS year_valid_days,
        y.coverage AS year_coverage,
        m.avg_all_time AS all_time_avg
      FROM sensors s
      LEFT JOIN mv_sensor_yearly_stats y
        ON y.location_id = s.location_id AND y.year = $1
      LEFT JOIN mv_sensor_summary m
        ON m.location_id = s.location_id
      WHERE s.city = $2 AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL
      ORDER BY s.location_id ASC
    `,
      [resolvedYear, city]
    );

    const deltas: number[] = [];
    let aboveCount = 0;
    let belowCount = 0;

    sensors = res.rows.map((row) => {
      const validDays =
        row.year_valid_days !== null ? Number(row.year_valid_days) : null;
      const coverage =
        row.year_coverage !== null ? Number(row.year_coverage) : null;
      const hasEnoughDays = (validDays ?? 0) >= MIN_VALID_DAYS_FOR_YEAR;
      const hasYear =
        hasEnoughDays &&
        row.year_avg !== null &&
        row.all_time_avg !== null &&
        row.all_time_avg > 0;
      const diffPct = hasYear
        ? ((row.year_avg! - row.all_time_avg!) / row.all_time_avg!) * 100
        : null;

      if (diffPct !== null) {
        deltas.push(diffPct);
        if (diffPct >= 0) aboveCount += 1;
        else belowCount += 1;
      }

      const label =
        diffPct !== null
          ? formatSignedPct(diffPct)
          : validDays !== null && validDays > 0
            ? `${validDays}j (<30j)`
            : `Absent ${resolvedYear}`;

      return {
        location_id: row.location_id,
        sensor_name: row.sensor_name ?? `Capteur ${row.location_id}`,
        sensor_description:
          row.sensor_description ?? row.sensor_name ?? `Capteur ${row.location_id}`,
        status: row.status ?? "A",
        installation_date: row.installation_date,
        direction_1: row.direction_1,
        direction_2: row.direction_2,
        lat: Number(row.latitude),
        lon: Number(row.longitude),
        metricValue: diffPct !== null ? Math.round(diffPct * 10) / 10 : null,
        metricLabel: label,
        volumeAvg: Number(hasEnoughDays ? (row.year_avg ?? 0) : 0),
        secondaryValue: row.all_time_avg,
        hasData: hasYear,
        yearAvg: row.year_avg,
        allTimeAvg: row.all_time_avg,
        validDays,
        coverage,
      };
    });

    const yearPoint = networkHistory.find((n) => n.year === resolvedYear);
    const hasIndex = yearPoint?.index != null && indexBaseYear !== null;

    kpis = {
      headlineLabel: hasIndex
        ? `Indice réseau ${resolvedYear} (base 100 = ${indexBaseYear})`
        : `Moyenne réseau en ${resolvedYear}`,
      headlineValue: hasIndex
        ? yearPoint!.index!.toFixed(1)
        : yearPoint
          ? `${Math.round(yearPoint.avgPerSensor)} piétons/h`
          : "—",
      subLabel: yearPoint
        ? `Moy. brute ${Math.round(yearPoint.avgPerSensor)}/h · ${deltas.length} capteurs (≥ 30 j) · ${aboveCount} ≥ moy.`
        : `${deltas.length} capteurs actifs`,
      sensorsWithMetric: deltas.length,
      totalSensors: sensors.length,
      positiveCount: aboveCount,
      negativeCount: belowCount,
    };
  }

  return {
    mode,
    year: resolvedYear,
    hour,
    availableYears,
    indexBaseYear,
    comparisonWindowLabel,
    methodologyNote,
    kpis,
    sensors,
    networkHistory,
  };
  });
}

export async function getSensorAnalyticsDetail(
  locationId: number
): Promise<SensorDetailAnalyticsResponse | null> {
  return sensorDetailCache.getOrCompute(locationId, async () => {
  const pool = getDbPool();

  const [sensorRes, summaryRes, yearlyRes, heatmapRes, monthlySeasonRes] =
    await Promise.all([
      pool.query<SensorBaseRow>(
        `
      SELECT
        city,
        location_id,
        sensor_name,
        sensor_description,
        status,
        installation_date::TEXT AS installation_date,
        direction_1,
        direction_2,
        latitude,
        longitude
      FROM sensors
      WHERE location_id = $1
    `,
        [locationId]
      ),
      pool.query<{
        first_date: string | null;
        last_date: string | null;
        valid_days: number;
        total_all_time: string;
        avg_all_time: number;
        avg_2019: number | null;
        avg_recent: number | null;
        avg_weekday: number | null;
        avg_weekend: number | null;
        record_day_date: string | null;
        record_day_total: string | null;
      }>(
        `
      SELECT
        first_date::TEXT AS first_date,
        last_date::TEXT AS last_date,
        valid_days,
        total_all_time::TEXT AS total_all_time,
        avg_all_time,
        avg_2019,
        avg_recent,
        avg_weekday,
        avg_weekend,
        record_day_date::TEXT AS record_day_date,
        record_day_total::TEXT AS record_day_total
      FROM mv_sensor_summary
      WHERE location_id = $1
    `,
        [locationId]
      ),
      pool.query<{
        year: number;
        avg_hourly: number;
        weekday_avg: number | null;
        weekend_avg: number | null;
        total_count: string;
        peak_hourly: number;
        valid_days: number;
        coverage: number;
      }>(
        `
      SELECT
        year::INTEGER AS year,
        avg_hourly,
        weekday_avg,
        weekend_avg,
        total_count::TEXT AS total_count,
        peak_hourly,
        valid_days,
        coverage
      FROM mv_sensor_yearly_stats
      WHERE location_id = $1
      ORDER BY year ASC
    `,
        [locationId]
      ),
      pool.query<{
        isodow: number;
        hourday: number;
        avg_count: number;
        avg_dir1: number | null;
        avg_dir2: number | null;
        sample_count: number;
      }>(
        `
      SELECT
        isodow::INTEGER AS isodow,
        hourday::INTEGER AS hourday,
        COALESCE(avg_count_recent, avg_count_all) AS avg_count,
        avg_dir1,
        avg_dir2,
        sample_count
      FROM mv_sensor_dow_hour_stats
      WHERE location_id = $1
      ORDER BY isodow ASC, hourday ASC
    `,
        [locationId]
      ),
      pool.query<{
        month: number;
        avg_hourly: number;
        valid_years: number;
      }>(
        `
      SELECT
        month::INTEGER AS month,
        ROUND(AVG(avg_hourly)::NUMERIC, 1)::DOUBLE PRECISION AS avg_hourly,
        COUNT(*)::INTEGER AS valid_years
      FROM mv_sensor_monthly_stats
      WHERE location_id = $1 AND coverage >= 0.5
      GROUP BY month
      ORDER BY month ASC
    `,
        [locationId]
      ),
    ]);

  if (sensorRes.rows.length === 0) return null;
  const s = sensorRes.rows[0];
  const sum = summaryRes.rows[0];
  const city = resolveCityId(s.city);

  const cityMonthly = await getCityMonthlyStats(city);
  const window = recentWindow(cityMonthly.lastDate);
  const matched = window
    ? compareMatchedMonths(
        cityMonthly.rows.filter((r) => r.location_id === locationId),
        window.months,
        INDEX_BASE_YEAR
      ).get(locationId)
    : undefined;

  const avg2019 = matched
    ? Math.round(matched.avgReference * 10) / 10
    : (sum?.avg_2019 ?? null);
  const avgRecent = matched
    ? Math.round(matched.avgCurrent * 10) / 10
    : (sum?.avg_recent ?? null);
  const recoveryPct = matched
    ? Math.round((matched.ratio - 1) * 1000) / 10
    : avg2019 !== null && avg2019 > 0 && avgRecent !== null
      ? Math.round(((avgRecent - avg2019) / avg2019) * 1000) / 10
      : null;

  const avgWeekday = sum?.avg_weekday ?? null;
  const avgWeekend = sum?.avg_weekend ?? null;
  const weekendDiffPct =
    avgWeekday !== null && avgWeekday > 0 && avgWeekend !== null
      ? Math.round(((avgWeekend - avgWeekday) / avgWeekday) * 1000) / 10
      : null;

  const yearlyHistory: SensorYearlyPoint[] = yearlyRes.rows.map((r) => ({
    year: Number(r.year),
    avgHourly: Number(r.avg_hourly),
    weekdayAvg: r.weekday_avg !== null ? Number(r.weekday_avg) : null,
    weekendAvg: r.weekend_avg !== null ? Number(r.weekend_avg) : null,
    totalCount: Number(r.total_count),
    peakHourly: Number(r.peak_hourly),
    validDays: Number(r.valid_days),
    coverage: Number(r.coverage),
  }));

  const seasonByMonth = new Map<number, { avgHourly: number; validYears: number }>();
  for (const r of monthlySeasonRes.rows) {
    seasonByMonth.set(Number(r.month), {
      avgHourly: Number(r.avg_hourly),
      validYears: Number(r.valid_years),
    });
  }
  const monthlySeasonality: MonthlySeasonalityPoint[] = Array.from(
    { length: 12 },
    (_, i) => {
      const m = i + 1;
      const found = seasonByMonth.get(m);
      return {
        month: m,
        avgHourly: found?.avgHourly ?? 0,
        validYears: found?.validYears ?? 0,
      };
    }
  );

  const cellMap = new Map<string, HeatmapCell>();
  const dirAggByHour = new Map<
    number,
    { wSum1: number; wSum2: number; weight: number }
  >();

  for (const r of heatmapRes.rows) {
    const isodow = Number(r.isodow);
    const hour = Number(r.hourday);
    cellMap.set(`${isodow}-${hour}`, {
      isodow,
      hour,
      avgCount: Number(r.avg_count),
      avgDir1: r.avg_dir1 !== null ? Number(r.avg_dir1) : null,
      avgDir2: r.avg_dir2 !== null ? Number(r.avg_dir2) : null,
    });

    if (r.avg_dir1 !== null && r.avg_dir2 !== null) {
      const prev = dirAggByHour.get(hour) ?? { wSum1: 0, wSum2: 0, weight: 0 };
      const w = Math.max(1, Number(r.sample_count));
      prev.wSum1 += Number(r.avg_dir1) * w;
      prev.wSum2 += Number(r.avg_dir2) * w;
      prev.weight += w;
      dirAggByHour.set(hour, prev);
    }
  }

  const heatmap: HeatmapCell[] = [];
  for (let d = 1; d <= 7; d += 1) {
    for (let h = 0; h < 24; h += 1) {
      heatmap.push(
        cellMap.get(`${d}-${h}`) ?? {
          isodow: d,
          hour: h,
          avgCount: 0,
          avgDir1: null,
          avgDir2: null,
        }
      );
    }
  }

  // Nightlife share (20h–02h) and weekday/weekend peak hours from heatmap
  let nightSum = 0;
  let allHeatmapSum = 0;
  const weekdayByHour = new Array<number>(24).fill(0);
  const weekendByHour = new Array<number>(24).fill(0);
  for (const c of heatmap) {
    allHeatmapSum += c.avgCount;
    if (c.hour >= 20 || c.hour <= 1) nightSum += c.avgCount;
    if (c.isodow <= 5) weekdayByHour[c.hour] += c.avgCount;
    else weekendByHour[c.hour] += c.avgCount;
  }
  const nightSharePct =
    allHeatmapSum > 0
      ? Math.round((nightSum / allHeatmapSum) * 1000) / 10
      : null;

  let weekdayPeakHour: number | null = null;
  let maxWd = 0;
  let weekendPeakHour: number | null = null;
  let maxWe = 0;
  for (let h = 0; h < 24; h += 1) {
    if (weekdayByHour[h] > maxWd) {
      maxWd = weekdayByHour[h];
      weekdayPeakHour = h;
    }
    if (weekendByHour[h] > maxWe) {
      maxWe = weekendByHour[h];
      weekendPeakHour = h;
    }
  }

  const hourlyDirection: SensorHourlyDirectionPoint[] = [];
  for (let h = 0; h < 24; h += 1) {
    const agg = dirAggByHour.get(h);
    if (agg && agg.weight > 0) {
      const d1 = Math.round((agg.wSum1 / agg.weight) * 10) / 10;
      const d2 = Math.round((agg.wSum2 / agg.weight) * 10) / 10;
      const total = d1 + d2;
      hourlyDirection.push({
        hour: h,
        avgDir1: d1,
        avgDir2: d2,
        dir1Pct: total > 0 ? Math.round((d1 / total) * 1000) / 10 : 50,
      });
    }
  }

  return {
    sensor: {
      location_id: s.location_id,
      sensor_name: s.sensor_name ?? `Capteur ${s.location_id}`,
      sensor_description:
        s.sensor_description ?? s.sensor_name ?? `Capteur ${s.location_id}`,
      status: s.status ?? "A",
      installation_date: s.installation_date,
      direction_1: s.direction_1,
      direction_2: s.direction_2,
      lat: Number(s.latitude),
      lon: Number(s.longitude),
      category: classifySensorCategory(avgWeekday, avgWeekend),
    },
    summary: {
      firstDate: sum?.first_date ?? null,
      lastDate: sum?.last_date ?? null,
      validDays: sum ? Number(sum.valid_days) : 0,
      totalAllTime: sum ? Number(sum.total_all_time) : 0,
      avgAllTime: sum ? Number(sum.avg_all_time) : 0,
      avg2019,
      avgRecent,
      recoveryPct,
      recoveryMatchedMonths: matched?.matchedMonths ?? null,
      recoveryWindowLabel: matched && window ? window.label : null,
      avgWeekday,
      avgWeekend,
      weekendDiffPct,
      nightSharePct,
      weekdayPeakHour,
      weekendPeakHour,
      recordDayDate: sum?.record_day_date ?? null,
      recordDayTotal:
        sum?.record_day_total != null ? Number(sum.record_day_total) : null,
    },
    yearlyHistory,
    monthlySeasonality,
    heatmap,
    hourlyDirection,
  };
  });
}
