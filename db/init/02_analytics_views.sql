-- Vues matérialisées analytiques pour l'onglet Carte Analytique (/analytics)
-- Pré-agrège les ~7,64 M de lignes (2009–2026) pour des réponses API < 10 ms.
--
-- Règle de qualité commune à toutes les vues : on ne moyenne que des « jours valides ».
-- Depuis 2023 l'open data ne publie plus les heures à 0 piéton (lignes absentes la nuit) :
-- sur un jour valide (>= 20 heures publiées et total > 0) une heure absente vaut donc 0,
-- et les moyennes horaires = total du jour / 24. Un jour < 20 h ou à 0 est une panne capteur.

DROP MATERIALIZED VIEW IF EXISTS mv_sensor_summary;
DROP MATERIALIZED VIEW IF EXISTS mv_sensor_monthly_stats;
DROP MATERIALIZED VIEW IF EXISTS mv_sensor_yearly_stats;
DROP MATERIALIZED VIEW IF EXISTS mv_sensor_dow_hour_stats;
DROP MATERIALIZED VIEW IF EXISTS mv_sensor_daily;

CREATE MATERIALIZED VIEW mv_sensor_daily AS
SELECT
  location_id,
  sensing_date,
  COUNT(*)::SMALLINT AS hours_reported,
  SUM(pedestriancount)::INTEGER AS day_total,
  SUM(direction_1)::INTEGER AS dir1_total,
  SUM(direction_2)::INTEGER AS dir2_total,
  (COUNT(*) >= 20 AND SUM(pedestriancount) > 0) AS is_valid
FROM pedestrian_counts
GROUP BY location_id, sensing_date;

CREATE UNIQUE INDEX idx_mv_sensor_daily_pk
  ON mv_sensor_daily (location_id, sensing_date);

CREATE MATERIALIZED VIEW mv_sensor_yearly_stats AS
WITH peaks AS (
  SELECT
    location_id,
    EXTRACT(YEAR FROM sensing_date)::SMALLINT AS year,
    MAX(pedestriancount)::INTEGER AS peak_hourly
  FROM pedestrian_counts
  GROUP BY 1, 2
),
yearly AS (
  SELECT
    location_id,
    EXTRACT(YEAR FROM sensing_date)::SMALLINT AS year,
    COUNT(*)::INTEGER AS valid_days,
    (
      COUNT(*)::DOUBLE PRECISION
      / (
        make_date(EXTRACT(YEAR FROM MIN(sensing_date))::INTEGER + 1, 1, 1)
        - make_date(EXTRACT(YEAR FROM MIN(sensing_date))::INTEGER, 1, 1)
      )
    ) AS coverage,
    SUM(day_total)::BIGINT AS total_count,
    ROUND(SUM(day_total)::NUMERIC / (24 * COUNT(*)), 1)::DOUBLE PRECISION AS avg_hourly,
    ROUND(
      SUM(day_total) FILTER (WHERE EXTRACT(ISODOW FROM sensing_date) <= 5)::NUMERIC
        / NULLIF(24 * COUNT(*) FILTER (WHERE EXTRACT(ISODOW FROM sensing_date) <= 5), 0),
      1
    )::DOUBLE PRECISION AS weekday_avg,
    ROUND(
      SUM(day_total) FILTER (WHERE EXTRACT(ISODOW FROM sensing_date) >= 6)::NUMERIC
        / NULLIF(24 * COUNT(*) FILTER (WHERE EXTRACT(ISODOW FROM sensing_date) >= 6), 0),
      1
    )::DOUBLE PRECISION AS weekend_avg,
    COALESCE(SUM(dir1_total), 0)::BIGINT AS dir1_total,
    COALESCE(SUM(dir2_total), 0)::BIGINT AS dir2_total
  FROM mv_sensor_daily
  WHERE is_valid
  GROUP BY 1, 2
)
SELECT y.*, COALESCE(p.peak_hourly, 0) AS peak_hourly
FROM yearly y
LEFT JOIN peaks p ON p.location_id = y.location_id AND p.year = y.year;

CREATE UNIQUE INDEX idx_mv_sensor_yearly_pk
  ON mv_sensor_yearly_stats (location_id, year);

CREATE INDEX idx_mv_sensor_yearly_year
  ON mv_sensor_yearly_stats (year);

-- Moyennes mensuelles par capteur : base de l'indice réseau à panel constant
-- et des comparaisons « mêmes mois » (saisonnalité neutralisée).
CREATE MATERIALIZED VIEW mv_sensor_monthly_stats AS
SELECT
  location_id,
  EXTRACT(YEAR FROM sensing_date)::SMALLINT AS year,
  EXTRACT(MONTH FROM sensing_date)::SMALLINT AS month,
  COUNT(*)::SMALLINT AS valid_days,
  (
    COUNT(*)::DOUBLE PRECISION
    / EXTRACT(DAY FROM date_trunc('month', MIN(sensing_date)) + INTERVAL '1 month' - INTERVAL '1 day')
  ) AS coverage,
  SUM(day_total)::BIGINT AS total_count,
  ROUND(SUM(day_total)::NUMERIC / (24 * COUNT(*)), 2)::DOUBLE PRECISION AS avg_hourly
FROM mv_sensor_daily
WHERE is_valid
GROUP BY 1, 2, 3;

CREATE UNIQUE INDEX idx_mv_sensor_monthly_pk
  ON mv_sensor_monthly_stats (location_id, year, month);

CREATE MATERIALIZED VIEW mv_sensor_dow_hour_stats AS
WITH valid AS (
  SELECT
    location_id,
    sensing_date,
    EXTRACT(ISODOW FROM sensing_date)::SMALLINT AS isodow,
    dir1_total IS NOT NULL AS has_dir
  FROM mv_sensor_daily
  WHERE is_valid
),
day_counts AS (
  SELECT
    location_id,
    isodow,
    COUNT(*) AS n_days,
    COUNT(*) FILTER (WHERE sensing_date >= DATE '2023-01-01') AS n_days_recent,
    COUNT(*) FILTER (WHERE has_dir) AS n_days_dir
  FROM valid
  GROUP BY 1, 2
),
sums AS (
  SELECT
    p.location_id,
    v.isodow,
    p.hourday,
    SUM(p.pedestriancount) AS s_all,
    SUM(p.pedestriancount) FILTER (WHERE p.sensing_date >= DATE '2023-01-01') AS s_recent,
    SUM(p.direction_1) AS s_dir1,
    SUM(p.direction_2) AS s_dir2
  FROM pedestrian_counts p
  JOIN valid v
    ON v.location_id = p.location_id AND v.sensing_date = p.sensing_date
  GROUP BY 1, 2, 3
)
SELECT
  s.location_id,
  s.isodow,
  s.hourday,
  -- Nombre de jours valides de ce jour de semaine (dénominateur des moyennes)
  c.n_days::INTEGER AS sample_count,
  ROUND(s.s_all::NUMERIC / c.n_days, 1)::DOUBLE PRECISION AS avg_count_all,
  ROUND(COALESCE(s.s_recent, 0)::NUMERIC / NULLIF(c.n_days_recent, 0), 1)::DOUBLE PRECISION AS avg_count_recent,
  CASE WHEN c.n_days_dir > 0
    THEN ROUND(COALESCE(s.s_dir1, 0)::NUMERIC / c.n_days_dir, 1)::DOUBLE PRECISION
  END AS avg_dir1,
  CASE WHEN c.n_days_dir > 0
    THEN ROUND(COALESCE(s.s_dir2, 0)::NUMERIC / c.n_days_dir, 1)::DOUBLE PRECISION
  END AS avg_dir2
FROM sums s
JOIN day_counts c ON c.location_id = s.location_id AND c.isodow = s.isodow;

CREATE UNIQUE INDEX idx_mv_sensor_dow_hour_pk
  ON mv_sensor_dow_hour_stats (location_id, isodow, hourday);

CREATE INDEX idx_mv_sensor_dow_hour_hour
  ON mv_sensor_dow_hour_stats (hourday);

CREATE MATERIALIZED VIEW mv_sensor_summary AS
WITH v AS (
  SELECT location_id, sensing_date, day_total
  FROM mv_sensor_daily
  WHERE is_valid
),
best_day AS (
  SELECT DISTINCT ON (location_id)
    location_id,
    sensing_date AS record_day_date,
    day_total::BIGINT AS record_day_total
  FROM v
  ORDER BY location_id, day_total DESC, sensing_date DESC
),
sensor_agg AS (
  SELECT
    location_id,
    MIN(sensing_date) AS first_date,
    MAX(sensing_date) AS last_date,
    COUNT(*)::INTEGER AS valid_days,
    SUM(day_total)::BIGINT AS total_all_time,
    ROUND(SUM(day_total)::NUMERIC / (24 * COUNT(*)), 1)::DOUBLE PRECISION AS avg_all_time,
    ROUND(
      SUM(day_total) FILTER (
        WHERE sensing_date >= DATE '2019-01-01' AND sensing_date < DATE '2020-01-01'
      )::NUMERIC
        / NULLIF(24 * COUNT(*) FILTER (
          WHERE sensing_date >= DATE '2019-01-01' AND sensing_date < DATE '2020-01-01'
        ), 0),
      1
    )::DOUBLE PRECISION AS avg_2019,
    ROUND(
      SUM(day_total) FILTER (WHERE sensing_date >= DATE '2025-01-01')::NUMERIC
        / NULLIF(24 * COUNT(*) FILTER (WHERE sensing_date >= DATE '2025-01-01'), 0),
      1
    )::DOUBLE PRECISION AS avg_recent,
    ROUND(
      SUM(day_total) FILTER (
        WHERE sensing_date >= DATE '2024-01-01' AND EXTRACT(ISODOW FROM sensing_date) <= 5
      )::NUMERIC
        / NULLIF(24 * COUNT(*) FILTER (
          WHERE sensing_date >= DATE '2024-01-01' AND EXTRACT(ISODOW FROM sensing_date) <= 5
        ), 0),
      1
    )::DOUBLE PRECISION AS avg_weekday_recent,
    ROUND(
      SUM(day_total) FILTER (
        WHERE sensing_date >= DATE '2024-01-01' AND EXTRACT(ISODOW FROM sensing_date) >= 6
      )::NUMERIC
        / NULLIF(24 * COUNT(*) FILTER (
          WHERE sensing_date >= DATE '2024-01-01' AND EXTRACT(ISODOW FROM sensing_date) >= 6
        ), 0),
      1
    )::DOUBLE PRECISION AS avg_weekend_recent,
    ROUND(
      SUM(day_total) FILTER (WHERE EXTRACT(ISODOW FROM sensing_date) <= 5)::NUMERIC
        / NULLIF(24 * COUNT(*) FILTER (WHERE EXTRACT(ISODOW FROM sensing_date) <= 5), 0),
      1
    )::DOUBLE PRECISION AS avg_weekday_all,
    ROUND(
      SUM(day_total) FILTER (WHERE EXTRACT(ISODOW FROM sensing_date) >= 6)::NUMERIC
        / NULLIF(24 * COUNT(*) FILTER (WHERE EXTRACT(ISODOW FROM sensing_date) >= 6), 0),
      1
    )::DOUBLE PRECISION AS avg_weekend_all
  FROM v
  GROUP BY location_id
)
SELECT
  a.location_id,
  a.first_date,
  a.last_date,
  a.valid_days,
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

ANALYZE mv_sensor_daily;
ANALYZE mv_sensor_yearly_stats;
ANALYZE mv_sensor_monthly_stats;
ANALYZE mv_sensor_dow_hour_stats;
ANALYZE mv_sensor_summary;
