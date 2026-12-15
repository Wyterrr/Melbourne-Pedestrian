import { DEFAULT_CITY_ID, type CityId } from "@/lib/cities";
import { getDbPool } from "@/lib/db";
import { classifySensorCategory } from "@/lib/sensor-category";
import type {
  AnalyticsKpis,
  AnalyticsMapResponse,
  AnalyticsMode,
  AnalyticsSensorPoint,
  HeatmapCell,
  NetworkYearPoint,
  SensorDetailAnalyticsResponse,
  SensorHourlyDirectionPoint,
  SensorYearlyPoint,
} from "@/types/analytics";

interface SensorBaseRow {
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
  all_time_avg: number | null;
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

export async function getAnalyticsMapData(
  mode: AnalyticsMode,
  year: number,
  hour: number,
  city: CityId = DEFAULT_CITY_ID
): Promise<AnalyticsMapResponse> {
  const pool = getDbPool();

  const networkResult = await pool.query<{
    year: number;
    active_sensors: number;
    avg_per_sensor: number;
    total_count: string;
  }>(
    `
    SELECT
      y.year::INTEGER AS year,
      COUNT(*)::INTEGER AS active_sensors,
      ROUND(AVG(y.avg_hourly)::NUMERIC, 1)::DOUBLE PRECISION AS avg_per_sensor,
      SUM(y.total_count)::TEXT AS total_count
    FROM mv_sensor_yearly_stats y
    JOIN sensors s ON s.location_id = y.location_id
    WHERE s.city = $1
    GROUP BY y.year
    ORDER BY y.year ASC
  `,
    [city]
  );

  const networkHistory: NetworkYearPoint[] = networkResult.rows.map((r) => ({
    year: Number(r.year),
    activeSensors: Number(r.active_sensors),
    avgPerSensor: Number(r.avg_per_sensor),
    totalCount: Number(r.total_count),
  }));

  const availableYears = networkHistory.map((p) => p.year);
  const resolvedYear = availableYears.includes(year)
    ? year
    : (availableYears[availableYears.length - 1] ?? 2026);

  let sensors: AnalyticsSensorPoint[] = [];
  let kpis: AnalyticsKpis;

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

    const validValues: number[] = [];
    let positiveCount = 0;
    let negativeCount = 0;

    sensors = res.rows.map((row) => {
      const hasBoth =
        row.avg_2019 !== null &&
        row.avg_2019 > 0 &&
        row.avg_recent !== null;
      const recoveryPct = hasBoth
        ? ((row.avg_recent! - row.avg_2019!) / row.avg_2019!) * 100
        : null;

      if (recoveryPct !== null) {
        validValues.push(recoveryPct);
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
        volumeAvg: Number(row.avg_recent ?? row.avg_all_time ?? 0),
        secondaryValue: row.avg_2019,
        hasData: recoveryPct !== null,
        avg2019: row.avg_2019,
        avgRecent: row.avg_recent,
      };
    });

    const avgRecovery =
      validValues.length > 0
        ? validValues.reduce((acc, v) => acc + v, 0) / validValues.length
        : 0;

    kpis = {
      headlineLabel: "Évolution moyenne (2025–2026 vs 2019)",
      headlineValue: formatSignedPct(avgRecovery),
      subLabel: `${validValues.length} capteurs comparables · ${positiveCount} en hausse · ${negativeCount} en retrait`,
      sensorsWithMetric: validValues.length,
      totalSensors: sensors.length,
      positiveCount,
      negativeCount,
    };
  } else if (mode === "profile") {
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

    const avgDiff =
      diffs.length > 0 ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 0;

    kpis = {
      headlineLabel: "Écart moyen Week-end vs Semaine",
      headlineValue: formatSignedPct(avgDiff),
      subLabel: `${commuterCount} zones bureaux · ${leisureCount} zones loisirs`,
      sensorsWithMetric: diffs.length,
      totalSensors: sensors.length,
      positiveCount: leisureCount,
      negativeCount: commuterCount,
    };
  } else if (mode === "direction") {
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
          (SUM(d.avg_count_all * d.sample_count) / NULLIF(SUM(d.sample_count), 0))::NUMERIC,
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

      if (dir1Pct !== null && biasPct !== null) {
        dir1Shares.push(dir1Pct);
        if (biasPct >= 0) dir1DominantCount += 1;
        else dir2DominantCount += 1;
      }

      const d1Short = shortDirectionLabel(row.direction_1, "D1");
      const d2Short = shortDirectionLabel(row.direction_2, "D2");
      let label = "Sans dir.";
      if (dir1Pct !== null && dir2Pct !== null) {
        label =
          dir1Pct >= dir2Pct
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
      };
    });

    const avgShare =
      dir1Shares.length > 0
        ? dir1Shares.reduce((a, b) => a + b, 0) / dir1Shares.length
        : 50;

    kpis = {
      headlineLabel: `Part moyenne Direction 1 à ${String(hour).padStart(2, "0")}:00`,
      headlineValue: `${Math.round(avgShare)}%`,
      subLabel: `${dir1DominantCount} flux Dir.1 · ${dir2DominantCount} flux Dir.2`,
      sensorsWithMetric: dir1Shares.length,
      totalSensors: sensors.length,
      positiveCount: dir1DominantCount,
      negativeCount: dir2DominantCount,
    };
  } else if (mode === "nightlife") {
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
          (SUM(d.avg_count_all * d.sample_count) / NULLIF(SUM(d.sample_count), 0))::NUMERIC,
          1
        )::DOUBLE PRECISION AS avg_total,
        (
          SUM(d.avg_count_all * d.sample_count) FILTER (WHERE d.hourday IN (20, 21, 22, 23, 0, 1))
          / NULLIF(SUM(d.avg_count_all * d.sample_count), 0) * 100.0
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

    const shares = res.rows
      .map((r) => r.night_share_pct)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const avgNightShare =
      shares.length > 0
        ? shares.reduce((a, b) => a + b, 0) / shares.length
        : 13.5;

    let nightlifeCount = 0;
    let daytimeCount = 0;

    sensors = res.rows.map((row) => {
      const hasNight =
        row.night_share_pct !== null &&
        Number.isFinite(row.night_share_pct) &&
        avgNightShare > 0;
      const relPct = hasNight
        ? ((row.night_share_pct! - avgNightShare) / avgNightShare) * 100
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
      headlineLabel: "Part moyenne nocturne (20h–02h)",
      headlineValue: `${avgNightShare.toFixed(1)}%`,
      subLabel: `${nightlifeCount} zones nocturnes · ${daytimeCount} zones diurnes`,
      sensorsWithMetric: shares.length,
      totalSensors: sensors.length,
      positiveCount: nightlifeCount,
      negativeCount: daytimeCount,
    };
  } else if (mode === "commute") {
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
          (SUM(d.avg_count_all * d.sample_count) / NULLIF(SUM(d.sample_count), 0))::NUMERIC,
          1
        )::DOUBLE PRECISION AS avg_total,
        ROUND(
          (SUM(d.avg_count_all * d.sample_count) FILTER (WHERE d.isodow BETWEEN 1 AND 5 AND d.hourday BETWEEN 12 AND 14)
            / NULLIF(SUM(d.sample_count) FILTER (WHERE d.isodow BETWEEN 1 AND 5 AND d.hourday BETWEEN 12 AND 14), 0))::NUMERIC,
          1
        )::DOUBLE PRECISION AS lunch_avg,
        ROUND(
          (SUM(d.avg_count_all * d.sample_count) FILTER (WHERE d.isodow BETWEEN 1 AND 5 AND d.hourday BETWEEN 17 AND 19)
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

    const avgDiff =
      diffs.length > 0 ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 0;

    kpis = {
      headlineLabel: "Écart moyen Soir (17h–19h) vs Midi",
      headlineValue: formatSignedPct(avgDiff),
      subLabel: `${eveningCount} zones soir · ${lunchCount} zones midi`,
      sensorsWithMetric: diffs.length,
      totalSensors: sensors.length,
      positiveCount: eveningCount,
      negativeCount: lunchCount,
    };
  } else {
    // timeline mode: selected year vs sensor historical average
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
      const hasYear =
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
        metricLabel:
          diffPct !== null
            ? formatSignedPct(diffPct)
            : `Absent ${resolvedYear}`,
        volumeAvg: Number(row.year_avg ?? 0),
        secondaryValue: row.all_time_avg,
        hasData: hasYear,
        yearAvg: row.year_avg,
        allTimeAvg: row.all_time_avg,
      };
    });

    const yearPoint = networkHistory.find((n) => n.year === resolvedYear);

    kpis = {
      headlineLabel: "Moyenne réseau en " + resolvedYear,
      headlineValue: yearPoint
        ? `${Math.round(yearPoint.avgPerSensor)} piétons/h`
        : "—",
      subLabel: `${deltas.length} capteurs actifs · ${aboveCount} au-dessus de leur moyenne`,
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
    kpis,
    sensors,
    networkHistory,
  };
}

export async function getSensorAnalyticsDetail(
  locationId: number
): Promise<SensorDetailAnalyticsResponse | null> {
  const pool = getDbPool();

  const [sensorRes, summaryRes, yearlyRes, heatmapRes] = await Promise.all([
    pool.query<SensorBaseRow>(
      `
      SELECT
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
    }>(
      `
      SELECT
        year::INTEGER AS year,
        avg_hourly,
        weekday_avg,
        weekend_avg,
        total_count::TEXT AS total_count,
        peak_hourly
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
  ]);

  if (sensorRes.rows.length === 0) return null;
  const s = sensorRes.rows[0];
  const sum = summaryRes.rows[0];

  const avg2019 = sum?.avg_2019 ?? null;
  const avgRecent = sum?.avg_recent ?? null;
  const recoveryPct =
    avg2019 !== null && avg2019 > 0 && avgRecent !== null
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
  }));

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
      totalAllTime: sum ? Number(sum.total_all_time) : 0,
      avgAllTime: sum ? Number(sum.avg_all_time) : 0,
      avg2019,
      avgRecent,
      recoveryPct,
      avgWeekday,
      avgWeekend,
      weekendDiffPct,
      recordDayDate: sum?.record_day_date ?? null,
      recordDayTotal:
        sum?.record_day_total != null ? Number(sum.record_day_total) : null,
    },
    yearlyHistory,
    heatmap,
    hourlyDirection,
  };
}
