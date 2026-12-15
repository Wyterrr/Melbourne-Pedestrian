import { getDbPool } from "@/lib/db";
import type {
  PedestrianMapResponse,
  PedestrianMetaResponse,
  PedestrianSeriesResponse,
  PedestrianSeriesStep,
  PeriodMode,
  PlaybackMode,
  SensorLocation,
  SensorTraffic,
  SeriesSensorSample,
} from "@/types/pedestrian";

interface DateBuckets {
  weekday: string[];
  friday: string[];
  weekend: string[];
  event: string[];
  eventLabel: string;
}

let cachedBuckets: { data: DateBuckets; expiresAt: number } | null = null;
let cachedMeta: { data: PedestrianMetaResponse; expiresAt: number } | null =
  null;

export async function getPedestrianMetaFromDb(): Promise<PedestrianMetaResponse> {
  const now = Date.now();
  if (cachedMeta && cachedMeta.expiresAt > now) {
    return cachedMeta.data;
  }

  const pool = getDbPool();
  const res = await pool.query<{
    min_date: string | null;
    max_date: string | null;
  }>(
    `SELECT
       TO_CHAR(MIN(sensing_date), 'YYYY-MM-DD') AS min_date,
       TO_CHAR(MAX(sensing_date), 'YYYY-MM-DD') AS max_date
     FROM pedestrian_counts`
  );

  const minDate = res.rows[0]?.min_date ?? "2009-05-01";
  const maxDate = res.rows[0]?.max_date ?? "2026-12-12";
  const minMs = new Date(`${minDate}T00:00:00Z`).getTime();
  const maxMs = new Date(`${maxDate}T00:00:00Z`).getTime();
  const totalDays =
    Number.isFinite(minMs) && Number.isFinite(maxMs)
      ? Math.max(1, Math.round((maxMs - minMs) / 86_400_000) + 1)
      : 1;

  const data: PedestrianMetaResponse = { minDate, maxDate, totalDays };
  cachedMeta = { data, expiresAt: now + 10 * 60 * 1000 };
  return data;
}

async function getDateBuckets(): Promise<DateBuckets> {
  const now = Date.now();
  if (cachedBuckets && cachedBuckets.expiresAt > now) {
    return cachedBuckets.data;
  }

  const pool = getDbPool();
  const maxRes = await pool.query<{ max_date: string | null }>(
    `SELECT TO_CHAR(MAX(sensing_date), 'YYYY-MM-DD') AS max_date FROM pedestrian_counts`
  );
  const maxDate = maxRes.rows[0]?.max_date;

  if (!maxDate) {
    return {
      weekday: [],
      friday: [],
      weekend: [],
      event: [],
      eventLabel: "Événement",
    };
  }

  const daysRes = await pool.query<{
    day: string;
    isodow: number;
    day_total: string;
  }>(
    `SELECT
       TO_CHAR(sensing_date, 'YYYY-MM-DD') AS day,
       EXTRACT(ISODOW FROM sensing_date)::int AS isodow,
       SUM(pedestriancount)::text AS day_total
     FROM pedestrian_counts
     WHERE sensing_date >= ($1::date - INTERVAL '27 days')
       AND sensing_date <= $1::date
     GROUP BY sensing_date
     ORDER BY sensing_date DESC`,
    [maxDate]
  );

  const allDays = daysRes.rows.map((r) => r.day);
  const weekday = daysRes.rows
    .filter((r) => r.isodow >= 1 && r.isodow <= 4)
    .slice(0, 8)
    .map((r) => r.day);
  const friday = daysRes.rows
    .filter((r) => r.isodow === 5)
    .slice(0, 4)
    .map((r) => r.day);
  const weekend = daysRes.rows
    .filter((r) => r.isodow === 6 || r.isodow === 7)
    .slice(0, 6)
    .map((r) => r.day);

  const sortedByTotal = [...daysRes.rows].sort(
    (a, b) => Number(b.day_total) - Number(a.day_total)
  );
  const peakDay = sortedByTotal[0]?.day;
  const fallback = allDays.slice(0, 4);

  const data: DateBuckets = {
    weekday: weekday.length > 0 ? weekday : fallback,
    friday: friday.length > 0 ? friday : fallback,
    weekend: weekend.length > 0 ? weekend : fallback,
    event: peakDay ? [peakDay] : fallback.slice(0, 1),
    eventLabel: peakDay ? `Pic d'affluence (${peakDay})` : "Événement",
  };

  cachedBuckets = { data, expiresAt: now + 10 * 60 * 1000 };
  return data;
}

interface QueryRow {
  location_id: number;
  sensor_name: string;
  sensor_description: string;
  status: string;
  direction_1: string | null;
  direction_2: string | null;
  lat: number;
  lon: number;
  count: number;
  direction1_count: number;
  direction2_count: number;
  baseline_count: number;
}

const PERIOD_LABELS: Record<PeriodMode, string> = {
  weekday: "Semaine",
  friday: "Vendredi",
  weekend: "Weekend",
  event: "Événement",
};

function mapRowsToSensors(
  rows: QueryRow[],
  includeDelta: boolean
): SensorTraffic[] {
  return rows.map((row, idx) => {
    const deltaPercent =
      includeDelta && row.baseline_count > 0
        ? Math.round(
            ((row.count - row.baseline_count) / row.baseline_count) * 100
          )
        : null;

    return {
      location_id: row.location_id,
      sensor_name: row.sensor_name,
      sensor_description: row.sensor_description,
      status: row.status,
      direction_1: row.direction_1,
      direction_2: row.direction_2,
      lat: row.lat,
      lon: row.lon,
      count: row.count,
      direction1Count: row.direction1_count,
      direction2Count: row.direction2_count,
      baselineCount: row.baseline_count,
      deltaPercent,
      rank: idx + 1,
    };
  });
}

function formatDateLabelFr(dateStr: string): string {
  const dt = new Date(`${dateStr}T12:00:00Z`);
  return new Intl.DateTimeFormat("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(dt);
}

export async function getPedestrianMapDataByDateFromDb(
  date: string,
  hour: number
): Promise<PedestrianMapResponse> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`Date invalide: ${date}`);
  }
  const clampedHour = Math.max(0, Math.min(23, Math.floor(hour)));
  const pool = getDbPool();

  const [result, maxHourRes] = await Promise.all([
    pool.query<QueryRow>(
      `WITH day_agg AS (
         SELECT
           location_id,
           SUM(pedestriancount)::int AS count,
           SUM(COALESCE(direction_1, 0))::int AS direction1_count,
           SUM(COALESCE(direction_2, 0))::int AS direction2_count,
           MAX(latitude) AS pc_lat,
           MAX(longitude) AS pc_lon,
           MAX(sensor_name) AS pc_name
         FROM pedestrian_counts
         WHERE sensing_date = $1::date
           AND hourday = $2
         GROUP BY location_id
       ),
       baseline_agg AS (
         SELECT
           location_id,
           ROUND(AVG(pedestriancount))::int AS baseline_count
         FROM pedestrian_counts
         WHERE sensing_date >= ($1::date - INTERVAL '28 days')
           AND sensing_date < $1::date
           AND hourday = $2
         GROUP BY location_id
       )
       SELECT
         d.location_id,
         COALESCE(s.sensor_name, d.pc_name, 'Capteur #' || d.location_id) AS sensor_name,
         COALESCE(s.sensor_description, s.sensor_name, d.pc_name, 'Capteur #' || d.location_id) AS sensor_description,
         COALESCE(s.status, 'A') AS status,
         s.direction_1,
         s.direction_2,
         COALESCE(s.latitude, p_lat) AS lat,
         COALESCE(s.longitude, p_lon) AS lon,
         d.count,
         d.direction1_count,
         d.direction2_count,
         COALESCE(b.baseline_count, d.count) AS baseline_count
       FROM (
         SELECT *, pc_lat AS p_lat, pc_lon AS p_lon FROM day_agg
       ) d
       LEFT JOIN sensors s ON s.location_id = d.location_id
       LEFT JOIN baseline_agg b ON b.location_id = d.location_id
       WHERE COALESCE(s.latitude, d.p_lat) IS NOT NULL
         AND COALESCE(s.longitude, d.p_lon) IS NOT NULL
       ORDER BY d.count DESC`,
      [date, clampedHour]
    ),
    pool.query<{ max_hour: number | null }>(
      `SELECT MAX(hourday)::int AS max_hour
       FROM pedestrian_counts
       WHERE sensing_date = $1::date`,
      [date]
    ),
  ]);

  const maxHour = maxHourRes.rows[0]?.max_hour ?? 23;
  const sensors = mapRowsToSensors(result.rows, true);
  const totalCount = sensors.reduce((sum, s) => sum + s.count, 0);
  const maxSensorCount = sensors[0]?.count ?? 0;

  return {
    hour: clampedHour,
    maxHour,
    period: "friday",
    periodLabel: formatDateLabelFr(date),
    date,
    referenceDates: [date],
    totalCount,
    activeSensors: sensors.length,
    maxSensorCount,
    sensors,
    updatedAt: new Date().toISOString(),
  };
}

interface SeriesRawRow {
  day: string;
  hourday: number;
  location_id: number;
  sensor_name: string;
  sensor_description: string;
  status: string;
  direction_1: string | null;
  direction_2: string | null;
  lat: number;
  lon: number;
  count: number;
  direction1_count: number;
  direction2_count: number;
  baseline_count: number;
}

export async function getPedestrianSeriesFromDb(params: {
  mode: PlaybackMode;
  date?: string;
  month?: string;
  hour?: number;
}): Promise<PedestrianSeriesResponse> {
  const pool = getDbPool();
  const { mode } = params;

  if (mode === "hourly") {
    const date =
      params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date)
        ? params.date
        : "2026-12-12";

    const res = await pool.query<SeriesRawRow>(
      `WITH day_rows AS (
         SELECT
           TO_CHAR(sensing_date, 'YYYY-MM-DD') AS day,
           hourday,
           location_id,
           SUM(pedestriancount)::int AS count,
           SUM(COALESCE(direction_1, 0))::int AS direction1_count,
           SUM(COALESCE(direction_2, 0))::int AS direction2_count,
           MAX(latitude) AS pc_lat,
           MAX(longitude) AS pc_lon,
           MAX(sensor_name) AS pc_name
         FROM pedestrian_counts
         WHERE sensing_date = $1::date
         GROUP BY sensing_date, hourday, location_id
       ),
       baseline_rows AS (
         SELECT
           hourday,
           location_id,
           ROUND(AVG(pedestriancount))::int AS baseline_count
         FROM pedestrian_counts
         WHERE sensing_date >= ($1::date - INTERVAL '28 days')
           AND sensing_date < $1::date
         GROUP BY hourday, location_id
       )
       SELECT
         d.day,
         d.hourday,
         d.location_id,
         COALESCE(s.sensor_name, d.pc_name, 'Capteur #' || d.location_id) AS sensor_name,
         COALESCE(s.sensor_description, s.sensor_name, d.pc_name, 'Capteur #' || d.location_id) AS sensor_description,
         COALESCE(s.status, 'A') AS status,
         s.direction_1,
         s.direction_2,
         COALESCE(s.latitude, d.pc_lat) AS lat,
         COALESCE(s.longitude, d.pc_lon) AS lon,
         d.count,
         d.direction1_count,
         d.direction2_count,
         COALESCE(b.baseline_count, d.count) AS baseline_count
       FROM day_rows d
       LEFT JOIN sensors s ON s.location_id = d.location_id
       LEFT JOIN baseline_rows b
         ON b.location_id = d.location_id AND b.hourday = d.hourday
       WHERE COALESCE(s.latitude, d.pc_lat) IS NOT NULL
         AND COALESCE(s.longitude, d.pc_lon) IS NOT NULL
       ORDER BY d.hourday ASC, d.count DESC`,
      [date]
    );

    return buildSeriesResponse("hourly", res.rows);
  }

  // Daily mode over 1 month at fixed hour
  const month =
    params.month && /^\d{4}-\d{2}$/.test(params.month)
      ? params.month
      : "2026-12";
  const clampedHour = Math.max(0, Math.min(23, Math.floor(params.hour ?? 14)));
  const startDate = `${month}-01`;

  const res = await pool.query<SeriesRawRow>(
    `WITH month_rows AS (
       SELECT
         TO_CHAR(sensing_date, 'YYYY-MM-DD') AS day,
         hourday,
         location_id,
         SUM(pedestriancount)::int AS count,
         SUM(COALESCE(direction_1, 0))::int AS direction1_count,
         SUM(COALESCE(direction_2, 0))::int AS direction2_count,
         MAX(latitude) AS pc_lat,
         MAX(longitude) AS pc_lon,
         MAX(sensor_name) AS pc_name
       FROM pedestrian_counts
       WHERE sensing_date >= $1::date
         AND sensing_date < ($1::date + INTERVAL '1 month')
         AND hourday = $2
       GROUP BY sensing_date, hourday, location_id
     ),
     baseline_rows AS (
       SELECT
         location_id,
         ROUND(AVG(pedestriancount))::int AS baseline_count
       FROM pedestrian_counts
       WHERE sensing_date >= ($1::date - INTERVAL '28 days')
         AND sensing_date < ($1::date + INTERVAL '1 month')
         AND hourday = $2
       GROUP BY location_id
     )
     SELECT
       m.day,
       m.hourday,
       m.location_id,
       COALESCE(s.sensor_name, m.pc_name, 'Capteur #' || m.location_id) AS sensor_name,
       COALESCE(s.sensor_description, s.sensor_name, m.pc_name, 'Capteur #' || m.location_id) AS sensor_description,
       COALESCE(s.status, 'A') AS status,
       s.direction_1,
       s.direction_2,
       COALESCE(s.latitude, m.pc_lat) AS lat,
       COALESCE(s.longitude, m.pc_lon) AS lon,
       m.count,
       m.direction1_count,
       m.direction2_count,
       COALESCE(b.baseline_count, m.count) AS baseline_count
     FROM month_rows m
     LEFT JOIN sensors s ON s.location_id = m.location_id
     LEFT JOIN baseline_rows b ON b.location_id = m.location_id
     WHERE COALESCE(s.latitude, m.pc_lat) IS NOT NULL
       AND COALESCE(s.longitude, m.pc_lon) IS NOT NULL
     ORDER BY m.day ASC, m.count DESC`,
    [startDate, clampedHour]
  );

  return buildSeriesResponse("daily", res.rows);
}

function buildSeriesResponse(
  mode: PlaybackMode,
  rows: SeriesRawRow[]
): PedestrianSeriesResponse {
  const sensorMap = new Map<number, SensorLocation>();
  const stepMap = new Map<
    string,
    {
      key: string;
      date: string;
      hour: number;
      dayOfMonth: number;
      totalCount: number;
      maxSensorCount: number;
      counts: Record<number, SeriesSensorSample>;
    }
  >();

  for (const row of rows) {
    if (!sensorMap.has(row.location_id)) {
      sensorMap.set(row.location_id, {
        location_id: row.location_id,
        sensor_name: row.sensor_name,
        sensor_description: row.sensor_description,
        status: row.status,
        direction_1: row.direction_1,
        direction_2: row.direction_2,
        lat: row.lat,
        lon: row.lon,
      });
    }

    const key = mode === "hourly" ? `${row.day}_${row.hourday}` : row.day;
    let step = stepMap.get(key);
    if (!step) {
      step = {
        key,
        date: row.day,
        hour: row.hourday,
        dayOfMonth: Number(row.day.slice(8, 10)) || 1,
        totalCount: 0,
        maxSensorCount: 0,
        counts: {},
      };
      stepMap.set(key, step);
    }

    step.counts[row.location_id] = {
      c: row.count,
      d1: row.direction1_count,
      d2: row.direction2_count,
      b: row.baseline_count,
    };
    step.totalCount += row.count;
    if (row.count > step.maxSensorCount) {
      step.maxSensorCount = row.count;
    }
  }

  const steps: PedestrianSeriesStep[] = Array.from(stepMap.values()).map(
    (s) => ({
      key: s.key,
      date: s.date,
      hour: s.hour,
      dayOfMonth: s.dayOfMonth,
      periodLabel: formatDateLabelFr(s.date),
      totalCount: s.totalCount,
      activeSensors: Object.keys(s.counts).length,
      maxSensorCount: s.maxSensorCount,
      counts: s.counts,
    })
  );

  return {
    mode,
    sensors: Array.from(sensorMap.values()),
    steps,
  };
}

export async function getPedestrianMapDataFromDb(
  hour: number,
  period: PeriodMode
): Promise<PedestrianMapResponse> {
  const clampedHour = Math.max(0, Math.min(23, Math.floor(hour)));
  const buckets = await getDateBuckets();
  const targetDates = buckets[period];
  const baselineDates = buckets.weekday;

  if (targetDates.length === 0) {
    return {
      hour: clampedHour,
      period,
      periodLabel: PERIOD_LABELS[period],
      referenceDates: [],
      totalCount: 0,
      activeSensors: 0,
      maxSensorCount: 0,
      sensors: [],
      updatedAt: new Date().toISOString(),
    };
  }

  const pool = getDbPool();
  const result = await pool.query<QueryRow>(
    `WITH period_agg AS (
       SELECT
         location_id,
         ROUND(AVG(pedestriancount))::int AS count,
         ROUND(AVG(COALESCE(direction_1, 0)))::int AS direction1_count,
         ROUND(AVG(COALESCE(direction_2, 0)))::int AS direction2_count,
         MAX(latitude) AS pc_lat,
         MAX(longitude) AS pc_lon,
         MAX(sensor_name) AS pc_name
       FROM pedestrian_counts
       WHERE sensing_date = ANY($1::date[])
         AND hourday = $2
       GROUP BY location_id
     ),
     baseline_agg AS (
       SELECT
         location_id,
         ROUND(AVG(pedestriancount))::int AS baseline_count
       FROM pedestrian_counts
       WHERE sensing_date = ANY($3::date[])
         AND hourday = $2
       GROUP BY location_id
     )
     SELECT
       p.location_id,
       COALESCE(s.sensor_name, p.pc_name, 'Capteur #' || p.location_id) AS sensor_name,
       COALESCE(s.sensor_description, s.sensor_name, p.pc_name, 'Capteur #' || p.location_id) AS sensor_description,
       COALESCE(s.status, 'A') AS status,
       s.direction_1,
       s.direction_2,
       COALESCE(s.latitude, p.pc_lat) AS lat,
       COALESCE(s.longitude, p.pc_lon) AS lon,
       p.count,
       p.direction1_count,
       p.direction2_count,
       COALESCE(b.baseline_count, p.count) AS baseline_count
     FROM period_agg p
     LEFT JOIN sensors s ON s.location_id = p.location_id
     LEFT JOIN baseline_agg b ON b.location_id = p.location_id
     WHERE COALESCE(s.latitude, p.pc_lat) IS NOT NULL
       AND COALESCE(s.longitude, p.pc_lon) IS NOT NULL
     ORDER BY p.count DESC`,
    [targetDates, clampedHour, baselineDates]
  );

  const sensors = mapRowsToSensors(result.rows, period !== "weekday");

  const totalCount = sensors.reduce((sum, s) => sum + s.count, 0);
  const maxSensorCount = sensors[0]?.count ?? 0;

  return {
    hour: clampedHour,
    period,
    periodLabel:
      period === "event" ? buckets.eventLabel : PERIOD_LABELS[period],
    referenceDates: targetDates,
    totalCount,
    activeSensors: sensors.length,
    maxSensorCount,
    sensors,
    updatedAt: new Date().toISOString(),
  };
}
