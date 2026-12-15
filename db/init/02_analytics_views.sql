-- Vues matérialisées analytiques pour l'onglet Carte Analytique (/analytics)
-- Pré-agrège les ~7,64 M de lignes (2009–2026) pour des réponses API < 10 ms.

DROP MATERIALIZED VIEW IF EXISTS mv_sensor_yearly_stats;
CREATE MATERIALIZED VIEW mv_sensor_yearly_stats AS
SELECT
  location_id,
  EXTRACT(YEAR FROM sensing_date)::SMALLINT AS year,
  COUNT(*)::INTEGER AS active_hours,
  SUM(pedestriancount)::BIGINT AS total_count,
  ROUND(AVG(pedestriancount)::NUMERIC, 1)::DOUBLE PRECISION AS avg_hourly,
  ROUND(
    AVG(pedestriancount) FILTER (WHERE EXTRACT(ISODOW FROM sensing_date) <= 5)::NUMERIC,
    1
  )::DOUBLE PRECISION AS weekday_avg,
  ROUND(
    AVG(pedestriancount) FILTER (WHERE EXTRACT(ISODOW FROM sensing_date) >= 6)::NUMERIC,
    1
  )::DOUBLE PRECISION AS weekend_avg,
  COALESCE(SUM(direction_1), 0)::BIGINT AS dir1_total,
  COALESCE(SUM(direction_2), 0)::BIGINT AS dir2_total,
  MAX(pedestriancount)::INTEGER AS peak_hourly
FROM pedestrian_counts
GROUP BY location_id, EXTRACT(YEAR FROM sensing_date)::SMALLINT;

CREATE UNIQUE INDEX idx_mv_sensor_yearly_pk
  ON mv_sensor_yearly_stats (location_id, year);

CREATE INDEX idx_mv_sensor_yearly_year
  ON mv_sensor_yearly_stats (year);

DROP MATERIALIZED VIEW IF EXISTS mv_sensor_dow_hour_stats;
CREATE MATERIALIZED VIEW mv_sensor_dow_hour_stats AS
SELECT
  location_id,
  EXTRACT(ISODOW FROM sensing_date)::SMALLINT AS isodow,
  hourday,
  COUNT(*)::INTEGER AS sample_count,
  ROUND(AVG(pedestriancount)::NUMERIC, 1)::DOUBLE PRECISION AS avg_count_all,
  ROUND(
    AVG(pedestriancount) FILTER (WHERE sensing_date >= DATE '2023-01-01')::NUMERIC,
    1
  )::DOUBLE PRECISION AS avg_count_recent,
  ROUND(
    AVG(direction_1) FILTER (WHERE direction_1 IS NOT NULL)::NUMERIC,
    1
  )::DOUBLE PRECISION AS avg_dir1,
  ROUND(
    AVG(direction_2) FILTER (WHERE direction_2 IS NOT NULL)::NUMERIC,
    1
  )::DOUBLE PRECISION AS avg_dir2
FROM pedestrian_counts
GROUP BY location_id, EXTRACT(ISODOW FROM sensing_date)::SMALLINT, hourday;

CREATE UNIQUE INDEX idx_mv_sensor_dow_hour_pk
  ON mv_sensor_dow_hour_stats (location_id, isodow, hourday);

CREATE INDEX idx_mv_sensor_dow_hour_hour
  ON mv_sensor_dow_hour_stats (hourday);

DROP MATERIALIZED VIEW IF EXISTS mv_sensor_summary;
CREATE MATERIALIZED VIEW mv_sensor_summary AS
WITH daily_totals AS (
  SELECT
    location_id,
    sensing_date,
    SUM(pedestriancount)::BIGINT AS day_total
  FROM pedestrian_counts
  GROUP BY location_id, sensing_date
),
best_day AS (
  SELECT DISTINCT ON (location_id)
    location_id,
    sensing_date AS record_day_date,
    day_total AS record_day_total
  FROM daily_totals
  ORDER BY location_id, day_total DESC, sensing_date DESC
),
sensor_agg AS (
  SELECT
    location_id,
    MIN(sensing_date) AS first_date,
    MAX(sensing_date) AS last_date,
    COUNT(*)::INTEGER AS total_hours,
    SUM(pedestriancount)::BIGINT AS total_all_time,
    ROUND(AVG(pedestriancount)::NUMERIC, 1)::DOUBLE PRECISION AS avg_all_time,
    ROUND(
      AVG(pedestriancount) FILTER (
        WHERE sensing_date >= DATE '2019-01-01' AND sensing_date < DATE '2020-01-01'
      )::NUMERIC,
      1
    )::DOUBLE PRECISION AS avg_2019,
    ROUND(
      AVG(pedestriancount) FILTER (
        WHERE sensing_date >= DATE '2025-01-01'
      )::NUMERIC,
      1
    )::DOUBLE PRECISION AS avg_recent,
    ROUND(
      AVG(pedestriancount) FILTER (
        WHERE sensing_date >= DATE '2024-01-01' AND EXTRACT(ISODOW FROM sensing_date) <= 5
      )::NUMERIC,
      1
    )::DOUBLE PRECISION AS avg_weekday_recent,
    ROUND(
      AVG(pedestriancount) FILTER (
        WHERE sensing_date >= DATE '2024-01-01' AND EXTRACT(ISODOW FROM sensing_date) >= 6
      )::NUMERIC,
      1
    )::DOUBLE PRECISION AS avg_weekend_recent,
    ROUND(
      AVG(pedestriancount) FILTER (
        WHERE EXTRACT(ISODOW FROM sensing_date) <= 5
      )::NUMERIC,
      1
    )::DOUBLE PRECISION AS avg_weekday_all,
    ROUND(
      AVG(pedestriancount) FILTER (
        WHERE EXTRACT(ISODOW FROM sensing_date) >= 6
      )::NUMERIC,
      1
    )::DOUBLE PRECISION AS avg_weekend_all
  FROM pedestrian_counts
  GROUP BY location_id
)
SELECT
  a.location_id,
  a.first_date,
  a.last_date,
  a.total_hours,
  a.total_all_time,
  a.avg_all_time,
  a.avg_2019,
  a.avg_recent,
  COALESCE(a.avg_weekday_recent, a.avg_weekday_all) AS avg_weekday,
  COALESCE(a.avg_weekend_recent, a.avg_weekend_all) AS avg_weekend,
  b.record_day_date,
  b.record_day_total
FROM sensor_agg a
LEFT JOIN best_day b ON b.location_id = a.location_id;

CREATE UNIQUE INDEX idx_mv_sensor_summary_pk
  ON mv_sensor_summary (location_id);

ANALYZE mv_sensor_yearly_stats;
ANALYZE mv_sensor_dow_hour_stats;
ANALYZE mv_sensor_summary;
