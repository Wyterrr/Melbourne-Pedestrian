import { getDbPool } from "@/lib/db";
import type {
  PedestrianMapResponse,
  PeriodMode,
  SensorTraffic,
} from "@/types/pedestrian";

interface DateBuckets {
  weekday: string[];
  friday: string[];
  weekend: string[];
  event: string[];
  eventLabel: string;
}

let cachedBuckets: { data: DateBuckets; expiresAt: number } | null = null;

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

  const sensors: SensorTraffic[] = result.rows.map((row, idx) => {
    const deltaPercent =
      period !== "weekday" && row.baseline_count > 0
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
