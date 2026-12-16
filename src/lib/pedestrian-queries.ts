import {
  CITY_ORDER,
  CITIES,
  DEFAULT_CITY_ID,
  type CityAvailability,
  type CityId,
} from "@/lib/cities";
import { getDbPool } from "@/lib/db";
import { LruCache } from "@/lib/lru-cache";
import { classifySensorCategory } from "@/lib/sensor-category";
import type {
  HourlyProfilePoint,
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

const cachedBuckets = new Map<CityId, { data: DateBuckets; expiresAt: number }>();
const cachedMeta = new Map<
  CityId,
  { data: PedestrianMetaResponse; expiresAt: number }
>();

const citiesAvailabilityCache = new LruCache<string, CityAvailability[]>(
  4,
  5 * 60 * 1000
);
const pedestrianMapCache = new LruCache<string, PedestrianMapResponse>(
  250,
  3 * 60 * 1000
);
const pedestrianSeriesCache = new LruCache<string, PedestrianSeriesResponse>(
  100,
  3 * 60 * 1000
);

export async function getCitiesAvailabilityFromDb(): Promise<
  CityAvailability[]
> {
  return citiesAvailabilityCache.getOrCompute("all", async () => {
    const pool = getDbPool();
  const countsRes = await pool.query<{
    city: string;
    sensors_count: string;
    rows_count: string;
    min_date: string | null;
    max_date: string | null;
  }>(`
    SELECT
      s.city,
      COUNT(DISTINCT s.location_id)::text AS sensors_count,
      COALESCE(p.rows_count, 0)::text AS rows_count,
      p.min_date,
      p.max_date
    FROM sensors s
    LEFT JOIN (
      SELECT
        city,
        COUNT(*) AS rows_count,
        TO_CHAR(MIN(sensing_date), 'YYYY-MM-DD') AS min_date,
        TO_CHAR(MAX(sensing_date), 'YYYY-MM-DD') AS max_date
      FROM pedestrian_counts
      GROUP BY city
    ) p ON p.city = s.city
    GROUP BY s.city, p.rows_count, p.min_date, p.max_date
  `);

  const countsByCity = new Map(countsRes.rows.map((r) => [r.city, r]));

  const etlByCity = new Map<
    string,
    { status: string; finished_at: string | null; warnings: string | null }
  >();
  try {
    const etlRes = await pool.query<{
      city: string;
      status: string;
      finished_at: string | null;
      warnings: string | null;
    }>(`
      SELECT DISTINCT ON (city)
        city,
        status,
        TO_CHAR(COALESCE(finished_at, started_at) AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS finished_at,
        warnings
      FROM etl_runs
      ORDER BY city, run_id DESC
    `);
    for (const row of etlRes.rows) {
      etlByCity.set(row.city, row);
    }
  } catch {
    // etl_runs table may not exist yet before first ETL migration
  }

  return CITY_ORDER.map((cityId) => {
    const cfg = CITIES[cityId];
    const stats = countsByCity.get(cityId);
    const etl = etlByCity.get(cityId);
    return {
      ...cfg,
      sensorsCount: Number(stats?.sensors_count ?? 0),
      rowsCount: Number(stats?.rows_count ?? 0),
      minDate: stats?.min_date ?? null,
      maxDate: stats?.max_date ?? null,
      lastEtlStatus: etl?.status ?? null,
      lastEtlAt: etl?.finished_at ?? null,
      lastEtlWarning: etl?.warnings ?? null,
    };
  });
  });
}

export async function getPedestrianMetaFromDb(
  city: CityId = DEFAULT_CITY_ID
): Promise<PedestrianMetaResponse> {
  const now = Date.now();
  const cached = cachedMeta.get(city);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const pool = getDbPool();
  const res = await pool.query<{
    min_date: string | null;
    max_date: string | null;
  }>(
    `SELECT
       TO_CHAR(MIN(sensing_date), 'YYYY-MM-DD') AS min_date,
       TO_CHAR(MAX(sensing_date), 'YYYY-MM-DD') AS max_date
     FROM pedestrian_counts
     WHERE city = $1`,
    [city]
  );

  const rawMin = res.rows[0]?.min_date;
  const rawMax = res.rows[0]?.max_date;
  const hasData = Boolean(rawMin && rawMax);

  const today = new Date().toISOString().slice(0, 10);
  const minDate = rawMin ?? today;
  const maxDate = rawMax ?? today;
  const minMs = new Date(`${minDate}T00:00:00Z`).getTime();
  const maxMs = new Date(`${maxDate}T00:00:00Z`).getTime();
  const totalDays = hasData && Number.isFinite(minMs) && Number.isFinite(maxMs)
    ? Math.max(1, Math.round((maxMs - minMs) / 86_400_000) + 1)
    : 0;

  let defaultDate = maxDate;
  let defaultHour = 14;
  let focusSensor: PedestrianMetaResponse["focusSensor"] = null;

  if (hasData) {
    // Choisir le jour complet le plus récent (>= 12h mesurées) ou sinon le dernier jour connu
    const fullDayRes = await pool.query<{ day: string }>(
      `SELECT TO_CHAR(sensing_date, 'YYYY-MM-DD') AS day
       FROM pedestrian_counts
       WHERE city = $1
         AND sensing_date >= ($2::date - INTERVAL '14 days')
       GROUP BY sensing_date
       HAVING COUNT(DISTINCT hourday) >= 12
       ORDER BY sensing_date DESC
       LIMIT 1`,
      [city, maxDate]
    );
    defaultDate = fullDayRes.rows[0]?.day ?? maxDate;

    // Choisir 14h si des données existent à 14h ce jour-là, sinon l'heure la plus fréquentée
    const hourRes = await pool.query<{ hourday: number; total: string }>(
      `SELECT hourday::int AS hourday, SUM(pedestriancount)::text AS total
       FROM pedestrian_counts
       WHERE city = $1 AND sensing_date = $2::date
       GROUP BY hourday
       ORDER BY (hourday = 14) DESC, SUM(pedestriancount) DESC
       LIMIT 1`,
      [city, defaultDate]
    );
    if (hourRes.rows[0]) {
      defaultHour = Number(hourRes.rows[0].hourday);
    }

    // Choisir le capteur le plus actif sur ce jour & cette heure (avec coordonnées valides)
    const sensorRes = await pool.query<{
      location_id: number;
      sensor_name: string;
      lat: number;
      lon: number;
    }>(
      `SELECT
         p.location_id,
         COALESCE(s.sensor_name, p.sensor_name, 'Capteur #' || p.location_id) AS sensor_name,
         COALESCE(s.latitude, p.latitude) AS lat,
         COALESCE(s.longitude, p.longitude) AS lon
       FROM pedestrian_counts p
       LEFT JOIN sensors s ON s.location_id = p.location_id
       WHERE p.city = $1
         AND p.sensing_date = $2::date
         AND p.hourday = $3
         AND COALESCE(s.latitude, p.latitude) IS NOT NULL
         AND COALESCE(s.longitude, p.longitude) IS NOT NULL
       ORDER BY p.pedestriancount DESC
       LIMIT 1`,
      [city, defaultDate, defaultHour]
    );
    if (sensorRes.rows[0]) {
      const r = sensorRes.rows[0];
      focusSensor = {
        location_id: r.location_id,
        sensor_name: r.sensor_name,
        lat: Number(r.lat),
        lon: Number(r.lon),
      };
    }
  }

  const data: PedestrianMetaResponse = {
    city,
    hasData,
    minDate,
    maxDate,
    totalDays,
    defaultDate,
    defaultHour,
    focusSensor,
  };
  cachedMeta.set(city, { data, expiresAt: now + 10 * 60 * 1000 });
  return data;
}

async function getDateBuckets(city: CityId): Promise<DateBuckets> {
  const now = Date.now();
  const cached = cachedBuckets.get(city);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const pool = getDbPool();
  const maxRes = await pool.query<{ max_date: string | null }>(
    `SELECT TO_CHAR(MAX(sensing_date), 'YYYY-MM-DD') AS max_date
     FROM pedestrian_counts
     WHERE city = $1`,
    [city]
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
     WHERE city = $2
       AND sensing_date >= ($1::date - INTERVAL '27 days')
       AND sensing_date <= $1::date
     GROUP BY sensing_date
     ORDER BY sensing_date DESC`,
    [maxDate, city]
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

  cachedBuckets.set(city, { data, expiresAt: now + 10 * 60 * 1000 });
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
  avg_weekday: number | null;
  avg_weekend: number | null;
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
      category: classifySensorCategory(row.avg_weekday, row.avg_weekend),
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
  hour: number,
  city: CityId = DEFAULT_CITY_ID
): Promise<PedestrianMapResponse> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`Date invalide: ${date}`);
  }
  const clampedHour = Math.max(0, Math.min(23, Math.floor(hour)));
  return pedestrianMapCache.getOrCompute(
    `date:${city}:${date}:${clampedHour}`,
    async () => {
  const pool = getDbPool();

  const [result, maxHourRes, profileRes] = await Promise.all([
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
         WHERE city = $3
           AND sensing_date = $1::date
           AND hourday = $2
         GROUP BY location_id
       ),
       baseline_agg AS (
         SELECT
           location_id,
           ROUND(AVG(pedestriancount))::int AS baseline_count
         FROM pedestrian_counts
         WHERE city = $3
           AND (EXTRACT(ISODOW FROM sensing_date) <= 5) = (EXTRACT(ISODOW FROM $1::date) <= 5)
           AND sensing_date >= ($1::date - INTERVAL '56 days')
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
         COALESCE(b.baseline_count, d.count) AS baseline_count,
         ms.avg_weekday,
         ms.avg_weekend
       FROM (
         SELECT *, pc_lat AS p_lat, pc_lon AS p_lon FROM day_agg
       ) d
       LEFT JOIN sensors s ON s.location_id = d.location_id
       LEFT JOIN baseline_agg b ON b.location_id = d.location_id
       LEFT JOIN mv_sensor_summary ms ON ms.location_id = d.location_id
       WHERE COALESCE(s.latitude, d.p_lat) IS NOT NULL
         AND COALESCE(s.longitude, d.p_lon) IS NOT NULL
       ORDER BY d.count DESC`,
      [date, clampedHour, city]
    ),
    pool.query<{ max_hour: number | null }>(
      `SELECT MAX(hourday)::int AS max_hour
       FROM pedestrian_counts
       WHERE city = $2 AND sensing_date = $1::date`,
      [date, city]
    ),
    pool.query<{ hour: number; total: number }>(
      `SELECT hourday::int AS hour, SUM(pedestriancount)::int AS total
       FROM pedestrian_counts
       WHERE city = $2 AND sensing_date = $1::date
       GROUP BY hourday
       ORDER BY hourday ASC`,
      [date, city]
    ),
  ]);

  const maxHour = maxHourRes.rows[0]?.max_hour ?? 23;
  const profileByHour = new Map(
    profileRes.rows.map((r) => [Number(r.hour), Number(r.total)])
  );
  const hourlyProfile: HourlyProfilePoint[] = [];
  for (let h = 0; h <= maxHour; h += 1) {
    hourlyProfile.push({ hour: h, total: profileByHour.get(h) ?? 0 });
  }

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
    hourlyProfile,
    updatedAt: new Date().toISOString(),
  };
  });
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
  avg_weekday: number | null;
  avg_weekend: number | null;
}

function formatMonthLabelFr(ymStr: string): string {
  const dt = new Date(`${ymStr}-15T12:00:00Z`);
  return new Intl.DateTimeFormat("fr-FR", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(dt);
}

export async function getPedestrianMapDataByMonthFromDb(
  month: string,
  hour: number,
  city: CityId = DEFAULT_CITY_ID
): Promise<PedestrianMapResponse> {
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw new Error(`Mois invalide: ${month}`);
  }
  const clampedHour = Math.max(0, Math.min(23, Math.floor(hour)));
  return pedestrianMapCache.getOrCompute(
    `month:${city}:${month}:${clampedHour}`,
    async () => {
  const startDate = `${month}-01`;
  const yearStart = `${month.slice(0, 4)}-01-01`;
  const pool = getDbPool();

  const result = await pool.query<QueryRow>(
    `WITH valid_month_days AS (
       SELECT d.location_id, d.sensing_date
       FROM mv_sensor_daily d
       JOIN sensors s ON s.location_id = d.location_id
       WHERE s.city = $4
         AND d.is_valid
         AND d.sensing_date >= $1::date
         AND d.sensing_date < ($1::date + INTERVAL '1 month')
     ),
     valid_day_counts AS (
       SELECT location_id, COUNT(*)::int AS valid_days
       FROM valid_month_days
       GROUP BY location_id
     ),
     month_sums AS (
       SELECT
         p.location_id,
         SUM(p.pedestriancount)::bigint AS sum_count,
         SUM(COALESCE(p.direction_1, 0))::bigint AS sum_dir1,
         SUM(COALESCE(p.direction_2, 0))::bigint AS sum_dir2,
         MAX(p.latitude) AS pc_lat,
         MAX(p.longitude) AS pc_lon,
         MAX(p.sensor_name) AS pc_name
       FROM pedestrian_counts p
       JOIN valid_month_days v
         ON v.location_id = p.location_id AND v.sensing_date = p.sensing_date
       WHERE p.city = $4
         AND p.hourday = $2
       GROUP BY p.location_id
     ),
     month_agg AS (
       SELECT
         c.location_id,
         ROUND(COALESCE(ms.sum_count, 0)::numeric / c.valid_days)::int AS count,
         ROUND(COALESCE(ms.sum_dir1, 0)::numeric / c.valid_days)::int AS direction1_count,
         ROUND(COALESCE(ms.sum_dir2, 0)::numeric / c.valid_days)::int AS direction2_count,
         ms.pc_lat,
         ms.pc_lon,
         ms.pc_name
       FROM valid_day_counts c
       LEFT JOIN month_sums ms ON ms.location_id = c.location_id
     ),
     valid_year_days AS (
       SELECT d.location_id, d.sensing_date
       FROM mv_sensor_daily d
       JOIN sensors s ON s.location_id = d.location_id
       WHERE s.city = $4
         AND d.is_valid
         AND d.sensing_date >= $3::date
         AND d.sensing_date < ($3::date + INTERVAL '1 year')
     ),
     valid_year_counts AS (
       SELECT location_id, COUNT(*)::int AS valid_days
       FROM valid_year_days
       GROUP BY location_id
     ),
     year_sums AS (
       SELECT
         p.location_id,
         SUM(p.pedestriancount)::bigint AS sum_count
       FROM pedestrian_counts p
       JOIN valid_year_days v
         ON v.location_id = p.location_id AND v.sensing_date = p.sensing_date
       WHERE p.city = $4
         AND p.hourday = $2
       GROUP BY p.location_id
     ),
     baseline_agg AS (
       SELECT
         yc.location_id,
         ROUND(COALESCE(ys.sum_count, 0)::numeric / yc.valid_days)::int AS baseline_count
       FROM valid_year_counts yc
       LEFT JOIN year_sums ys ON ys.location_id = yc.location_id
     )
     SELECT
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
       COALESCE(b.baseline_count, m.count) AS baseline_count,
       ms.avg_weekday,
       ms.avg_weekend
     FROM month_agg m
     LEFT JOIN sensors s ON s.location_id = m.location_id
     LEFT JOIN baseline_agg b ON b.location_id = m.location_id
     LEFT JOIN mv_sensor_summary ms ON ms.location_id = m.location_id
     WHERE COALESCE(s.latitude, m.pc_lat) IS NOT NULL
       AND COALESCE(s.longitude, m.pc_lon) IS NOT NULL
     ORDER BY m.count DESC`,
    [startDate, clampedHour, yearStart, city]
  );

  const sensors = mapRowsToSensors(result.rows, true);
  const totalCount = sensors.reduce((sum, s) => sum + s.count, 0);
  const maxSensorCount = sensors[0]?.count ?? 0;

  return {
    hour: clampedHour,
    maxHour: 23,
    period: "friday",
    periodLabel: formatMonthLabelFr(month),
    date: `${month}-01`,
    referenceDates: [startDate],
    totalCount,
    activeSensors: sensors.length,
    maxSensorCount,
    sensors,
    updatedAt: new Date().toISOString(),
  };
  });
}

export async function getPedestrianSeriesFromDb(params: {
  mode: PlaybackMode;
  city?: CityId;
  date?: string;
  month?: string;
  year?: number;
  hour?: number;
}): Promise<PedestrianSeriesResponse> {
  const { mode } = params;
  const city = params.city ?? DEFAULT_CITY_ID;
  const cacheKey = `${city}:${mode}:${params.date ?? ""}:${params.month ?? ""}:${params.year ?? ""}:${params.hour ?? ""}`;
  return pedestrianSeriesCache.getOrCompute(cacheKey, async () => {
  const pool = getDbPool();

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
         WHERE city = $2
           AND sensing_date = $1::date
         GROUP BY sensing_date, hourday, location_id
       ),
       baseline_rows AS (
         SELECT
           hourday,
           location_id,
           ROUND(AVG(pedestriancount))::int AS baseline_count
         FROM pedestrian_counts
         WHERE city = $2
           AND sensing_date >= ($1::date - INTERVAL '28 days')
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
         COALESCE(b.baseline_count, d.count) AS baseline_count,
         ms.avg_weekday,
         ms.avg_weekend
       FROM day_rows d
       LEFT JOIN sensors s ON s.location_id = d.location_id
       LEFT JOIN baseline_rows b
         ON b.location_id = d.location_id AND b.hourday = d.hourday
       LEFT JOIN mv_sensor_summary ms ON ms.location_id = d.location_id
       WHERE COALESCE(s.latitude, d.pc_lat) IS NOT NULL
         AND COALESCE(s.longitude, d.pc_lon) IS NOT NULL
       ORDER BY d.hourday ASC, d.count DESC`,
      [date, city]
    );

    return buildSeriesResponse("hourly", res.rows);
  }

  if (mode === "yearly") {
    const yearNum = Math.max(
      2009,
      Math.min(2026, Math.floor(params.year ?? 2026))
    );
    const clampedHour = Math.max(
      0,
      Math.min(23, Math.floor(params.hour ?? 14))
    );
    const yearStart = `${yearNum}-01-01`;

    const res = await pool.query<SeriesRawRow>(
      `WITH ym_rows AS (
         SELECT
           TO_CHAR(sensing_date, 'YYYY-MM') || '-01' AS day,
           $2::int AS hourday,
           location_id,
           ROUND(AVG(pedestriancount))::int AS count,
           ROUND(AVG(COALESCE(direction_1, 0)))::int AS direction1_count,
           ROUND(AVG(COALESCE(direction_2, 0)))::int AS direction2_count,
           MAX(latitude) AS pc_lat,
           MAX(longitude) AS pc_lon,
           MAX(sensor_name) AS pc_name
         FROM pedestrian_counts
         WHERE city = $3
           AND sensing_date >= $1::date
           AND sensing_date < ($1::date + INTERVAL '1 year')
           AND hourday = $2
         GROUP BY TO_CHAR(sensing_date, 'YYYY-MM'), location_id
       ),
       baseline_rows AS (
         SELECT
           location_id,
           ROUND(AVG(pedestriancount))::int AS baseline_count
         FROM pedestrian_counts
         WHERE city = $3
           AND sensing_date >= $1::date
           AND sensing_date < ($1::date + INTERVAL '1 year')
           AND hourday = $2
         GROUP BY location_id
       )
       SELECT
         y.day,
         y.hourday,
         y.location_id,
         COALESCE(s.sensor_name, y.pc_name, 'Capteur #' || y.location_id) AS sensor_name,
         COALESCE(s.sensor_description, s.sensor_name, y.pc_name, 'Capteur #' || y.location_id) AS sensor_description,
         COALESCE(s.status, 'A') AS status,
         s.direction_1,
         s.direction_2,
         COALESCE(s.latitude, y.pc_lat) AS lat,
         COALESCE(s.longitude, y.pc_lon) AS lon,
         y.count,
         y.direction1_count,
         y.direction2_count,
         COALESCE(b.baseline_count, y.count) AS baseline_count,
         ms.avg_weekday,
         ms.avg_weekend
       FROM ym_rows y
       LEFT JOIN sensors s ON s.location_id = y.location_id
       LEFT JOIN baseline_rows b ON b.location_id = y.location_id
       LEFT JOIN mv_sensor_summary ms ON ms.location_id = y.location_id
       WHERE COALESCE(s.latitude, y.pc_lat) IS NOT NULL
         AND COALESCE(s.longitude, y.pc_lon) IS NOT NULL
       ORDER BY y.day ASC, y.count DESC`,
      [yearStart, clampedHour, city]
    );

    return buildSeriesResponse("yearly", res.rows);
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
       WHERE city = $3
         AND sensing_date >= $1::date
         AND sensing_date < ($1::date + INTERVAL '1 month')
         AND hourday = $2
       GROUP BY sensing_date, hourday, location_id
     ),
     baseline_rows AS (
       SELECT
         location_id,
         ROUND(AVG(pedestriancount))::int AS baseline_count
       FROM pedestrian_counts
       WHERE city = $3
         AND sensing_date >= ($1::date - INTERVAL '28 days')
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
       COALESCE(b.baseline_count, m.count) AS baseline_count,
       ms.avg_weekday,
       ms.avg_weekend
     FROM month_rows m
     LEFT JOIN sensors s ON s.location_id = m.location_id
     LEFT JOIN baseline_rows b ON b.location_id = m.location_id
     LEFT JOIN mv_sensor_summary ms ON ms.location_id = m.location_id
     WHERE COALESCE(s.latitude, m.pc_lat) IS NOT NULL
       AND COALESCE(s.longitude, m.pc_lon) IS NOT NULL
     ORDER BY m.day ASC, m.count DESC`,
    [startDate, clampedHour, city]
  );

  return buildSeriesResponse("daily", res.rows);
  });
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
        category: classifySensorCategory(row.avg_weekday, row.avg_weekend),
      });
    }

    const key =
      mode === "hourly"
        ? `${row.day}_${row.hourday}`
        : mode === "yearly"
          ? row.day.slice(0, 7)
          : row.day;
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
      monthOfYear: Number(s.date.slice(5, 7)) || 1,
      periodLabel:
        mode === "yearly"
          ? formatMonthLabelFr(s.date.slice(0, 7))
          : formatDateLabelFr(s.date),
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
  period: PeriodMode,
  city: CityId = DEFAULT_CITY_ID
): Promise<PedestrianMapResponse> {
  const clampedHour = Math.max(0, Math.min(23, Math.floor(hour)));
  return pedestrianMapCache.getOrCompute(
    `period:${city}:${period}:${clampedHour}`,
    async () => {
  const buckets = await getDateBuckets(city);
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
       WHERE city = $4
         AND sensing_date = ANY($1::date[])
         AND hourday = $2
       GROUP BY location_id
     ),
     baseline_agg AS (
       SELECT
         location_id,
         ROUND(AVG(pedestriancount))::int AS baseline_count
       FROM pedestrian_counts
       WHERE city = $4
         AND sensing_date = ANY($3::date[])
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
       COALESCE(b.baseline_count, p.count) AS baseline_count,
       ms.avg_weekday,
       ms.avg_weekend
     FROM period_agg p
     LEFT JOIN sensors s ON s.location_id = p.location_id
     LEFT JOIN baseline_agg b ON b.location_id = p.location_id
     LEFT JOIN mv_sensor_summary ms ON ms.location_id = p.location_id
     WHERE COALESCE(s.latitude, p.pc_lat) IS NOT NULL
       AND COALESCE(s.longitude, p.pc_lon) IS NOT NULL
     ORDER BY p.count DESC`,
    [targetDates, clampedHour, baselineDates, city]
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
  });
}
