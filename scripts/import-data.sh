#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f ".env.local" ]]; then
  set -a
  # shellcheck disable=SC1091
  source ".env.local"
  set +a
fi

PG_USER="${POSTGRES_USER:-melbourne}"
PG_DB="${POSTGRES_DB:-melbourne_pedestrian}"

DATA_DIR="$ROOT_DIR/data"
SENSORS_CSV="$DATA_DIR/pedestrian-counting-system-sensor-locations.csv"
ARCHIVE_1_CSV="$DATA_DIR/Pedestrian_Counting_System_Monthly_counts_per_hour_may_2009_to_14_dec_2022.csv"
ARCHIVE_2_CSV="$DATA_DIR/vi_PedestrianHourlyCount_1-Nov-2022_to_31-Dec-2024.csv"
RECENT_CSV="$DATA_DIR/pedestrian-counting-system-monthly-counts-per-hour.csv"

run_psql() {
  docker compose exec -T db psql -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" "$@"
}

echo "[1/6] Démarrage de PostgreSQL..."
docker compose up -d db

for _ in $(seq 1 30); do
  if docker compose exec -T db pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! docker compose exec -T db pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
  echo "Erreur: PostgreSQL n'est pas prêt." >&2
  exit 1
fi

echo "[2/6] Application du schéma SQL..."
run_psql < "$ROOT_DIR/db/init/01_schema.sql"

if [[ -f "$SENSORS_CSV" ]]; then
  echo "[3/6] Import des capteurs ($(basename "$SENSORS_CSV"))..."
  run_psql -c "
    DROP TABLE IF EXISTS _staging_sensors;
    CREATE UNLOGGED TABLE _staging_sensors (
      location_id TEXT,
      sensor_description TEXT,
      sensor_name TEXT,
      installation_date TEXT,
      note TEXT,
      location_type TEXT,
      status TEXT,
      direction_1 TEXT,
      direction_2 TEXT,
      latitude TEXT,
      longitude TEXT,
      location_raw TEXT
    );
  "
  run_psql -c "\copy _staging_sensors FROM STDIN WITH (FORMAT csv, HEADER true)" < "$SENSORS_CSV"
  run_psql -c "
    INSERT INTO sensors (
      location_id, sensor_description, sensor_name, installation_date, note,
      location_type, status, direction_1, direction_2, latitude, longitude, synced_at
    )
    SELECT DISTINCT ON (NULLIF(BTRIM(location_id, E' \t\r\n'), '')::INTEGER)
      NULLIF(BTRIM(location_id, E' \t\r\n'), '')::INTEGER,
      NULLIF(BTRIM(sensor_description, E' \t\r\n'), ''),
      NULLIF(BTRIM(sensor_name, E' \t\r\n'), ''),
      NULLIF(BTRIM(installation_date, E' \t\r\n'), '')::DATE,
      NULLIF(BTRIM(note, E' \t\r\n'), ''),
      NULLIF(BTRIM(location_type, E' \t\r\n'), ''),
      NULLIF(BTRIM(status, E' \t\r\n'), ''),
      NULLIF(BTRIM(direction_1, E' \t\r\n'), ''),
      NULLIF(BTRIM(direction_2, E' \t\r\n'), ''),
      NULLIF(BTRIM(latitude, E' \t\r\n'), '')::DOUBLE PRECISION,
      NULLIF(BTRIM(longitude, E' \t\r\n'), '')::DOUBLE PRECISION,
      NOW()
    FROM _staging_sensors
    WHERE NULLIF(BTRIM(location_id, E' \t\r\n'), '') ~ '^[0-9]+$'
    ORDER BY NULLIF(BTRIM(location_id, E' \t\r\n'), '')::INTEGER
    ON CONFLICT (location_id) DO UPDATE SET
      sensor_description = EXCLUDED.sensor_description,
      sensor_name = EXCLUDED.sensor_name,
      installation_date = EXCLUDED.installation_date,
      note = EXCLUDED.note,
      location_type = EXCLUDED.location_type,
      status = EXCLUDED.status,
      direction_1 = EXCLUDED.direction_1,
      direction_2 = EXCLUDED.direction_2,
      latitude = EXCLUDED.latitude,
      longitude = EXCLUDED.longitude,
      synced_at = NOW();
    DROP TABLE _staging_sensors;
  "
else
  echo "[3/6] Fichier capteurs absent, ignoré ($SENSORS_CSV)"
fi

if [[ -f "$ARCHIVE_1_CSV" ]]; then
  echo "[4/6] Import archive 2009–2022 ($(basename "$ARCHIVE_1_CSV"))..."
  run_psql -c "
    DROP TABLE IF EXISTS _staging_archive_1;
    CREATE UNLOGGED TABLE _staging_archive_1 (
      id TEXT,
      date_time TEXT,
      year TEXT,
      month TEXT,
      mdate TEXT,
      day TEXT,
      time TEXT,
      sensor_id TEXT,
      sensor_name TEXT,
      hourly_counts TEXT
    );
  "
  run_psql -c "\copy _staging_archive_1 FROM STDIN WITH (FORMAT csv, HEADER true)" < "$ARCHIVE_1_CSV"
  run_psql -c "
    WITH cleaned AS (
      SELECT
        NULLIF(BTRIM(id, E' \t\r\n'), '')::BIGINT AS source_id,
        NULLIF(BTRIM(sensor_id, E' \t\r\n'), '')::INTEGER AS location_id,
        make_date(
          BTRIM(year, E' \t\r\n')::INTEGER,
          CASE LOWER(BTRIM(month, E' \t\r\n'))
            WHEN 'january' THEN 1
            WHEN 'february' THEN 2
            WHEN 'march' THEN 3
            WHEN 'april' THEN 4
            WHEN 'may' THEN 5
            WHEN 'june' THEN 6
            WHEN 'july' THEN 7
            WHEN 'august' THEN 8
            WHEN 'september' THEN 9
            WHEN 'october' THEN 10
            WHEN 'november' THEN 11
            WHEN 'december' THEN 12
            ELSE NULL
          END,
          BTRIM(mdate, E' \t\r\n')::INTEGER
        ) AS sensing_date,
        NULLIF(BTRIM(time, E' \t\r\n'), '')::SMALLINT AS hourday,
        NULLIF(REPLACE(BTRIM(hourly_counts, E' \t\r\n'), ',', ''), '')::INTEGER AS pedestriancount,
        NULLIF(BTRIM(sensor_name, E' \t\r\n'), '') AS sensor_name
      FROM _staging_archive_1
      WHERE BTRIM(sensor_id, E' \t\r\n') ~ '^[0-9]+$'
        AND BTRIM(year, E' \t\r\n') ~ '^[0-9]{4}$'
        AND BTRIM(mdate, E' \t\r\n') ~ '^[0-9]+$'
        AND BTRIM(time, E' \t\r\n') ~ '^[0-9]+$'
        AND REPLACE(BTRIM(hourly_counts, E' \t\r\n'), ',', '') ~ '^-?[0-9]+$'
    )
    INSERT INTO pedestrian_counts (
      location_id, sensing_date, hourday, source_id, pedestriancount, sensor_name, latitude, longitude
    )
    SELECT DISTINCT ON (c.location_id, c.sensing_date, c.hourday)
      c.location_id,
      c.sensing_date,
      c.hourday,
      c.source_id,
      c.pedestriancount,
      COALESCE(c.sensor_name, s.sensor_name, s.sensor_description),
      s.latitude,
      s.longitude
    FROM cleaned c
    LEFT JOIN sensors s ON s.location_id = c.location_id
    WHERE c.sensing_date IS NOT NULL
      AND c.hourday BETWEEN 0 AND 23
      AND c.pedestriancount IS NOT NULL
    ORDER BY c.location_id, c.sensing_date, c.hourday, c.source_id DESC NULLS LAST
    ON CONFLICT (location_id, sensing_date, hourday) DO NOTHING;
    DROP TABLE _staging_archive_1;
  "
else
  echo "[4/6] Archive 2009–2022 absente, ignorée ($ARCHIVE_1_CSV)"
fi

if [[ -f "$ARCHIVE_2_CSV" ]]; then
  echo "[5/6] Import archive 2022–2024 ($(basename "$ARCHIVE_2_CSV"))..."
  run_psql -c "
    DROP TABLE IF EXISTS _staging_archive_2;
    CREATE UNLOGGED TABLE _staging_archive_2 (
      id TEXT,
      location_id TEXT,
      sensing_date TEXT,
      hourday TEXT,
      direction_1 TEXT,
      direction_2 TEXT,
      pedestriancount TEXT
    );
  "
  run_psql -c "\copy _staging_archive_2 FROM STDIN WITH (FORMAT csv, HEADER true)" < "$ARCHIVE_2_CSV"
  run_psql -c "
    WITH cleaned AS (
      SELECT
        NULLIF(BTRIM(id, E' \t\r\n'), '')::BIGINT AS source_id,
        NULLIF(BTRIM(location_id, E' \t\r\n'), '')::INTEGER AS location_id,
        NULLIF(BTRIM(sensing_date, E' \t\r\n'), '')::DATE AS sensing_date,
        NULLIF(BTRIM(hourday, E' \t\r\n'), '')::SMALLINT AS hourday,
        CASE WHEN BTRIM(direction_1, E' \t\r\n') ~ '^-?[0-9]+$' THEN BTRIM(direction_1, E' \t\r\n')::INTEGER ELSE NULL END AS direction_1,
        CASE WHEN BTRIM(direction_2, E' \t\r\n') ~ '^-?[0-9]+$' THEN BTRIM(direction_2, E' \t\r\n')::INTEGER ELSE NULL END AS direction_2,
        NULLIF(REPLACE(BTRIM(pedestriancount, E' \t\r\n'), ',', ''), '')::INTEGER AS pedestriancount
      FROM _staging_archive_2
      WHERE BTRIM(location_id, E' \t\r\n') ~ '^[0-9]+$'
        AND BTRIM(sensing_date, E' \t\r\n') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND BTRIM(hourday, E' \t\r\n') ~ '^[0-9]+$'
        AND REPLACE(BTRIM(pedestriancount, E' \t\r\n'), ',', '') ~ '^-?[0-9]+$'
    )
    INSERT INTO pedestrian_counts (
      location_id, sensing_date, hourday, source_id, direction_1, direction_2,
      pedestriancount, sensor_name, latitude, longitude
    )
    SELECT DISTINCT ON (c.location_id, c.sensing_date, c.hourday)
      c.location_id,
      c.sensing_date,
      c.hourday,
      c.source_id,
      c.direction_1,
      c.direction_2,
      c.pedestriancount,
      COALESCE(s.sensor_name, s.sensor_description),
      s.latitude,
      s.longitude
    FROM cleaned c
    LEFT JOIN sensors s ON s.location_id = c.location_id
    WHERE c.hourday BETWEEN 0 AND 23
    ORDER BY c.location_id, c.sensing_date, c.hourday, c.source_id DESC NULLS LAST
    ON CONFLICT (location_id, sensing_date, hourday) DO UPDATE SET
      source_id = COALESCE(EXCLUDED.source_id, pedestrian_counts.source_id),
      direction_1 = COALESCE(EXCLUDED.direction_1, pedestrian_counts.direction_1),
      direction_2 = COALESCE(EXCLUDED.direction_2, pedestrian_counts.direction_2),
      pedestriancount = EXCLUDED.pedestriancount,
      sensor_name = COALESCE(pedestrian_counts.sensor_name, EXCLUDED.sensor_name),
      latitude = COALESCE(pedestrian_counts.latitude, EXCLUDED.latitude),
      longitude = COALESCE(pedestrian_counts.longitude, EXCLUDED.longitude),
      synced_at = NOW();
    DROP TABLE _staging_archive_2;
  "
else
  echo "[5/6] Archive 2022–2024 absente, ignorée ($ARCHIVE_2_CSV)"
fi

if [[ -f "$RECENT_CSV" ]]; then
  echo "[6/6] Import export récent API ($(basename "$RECENT_CSV"))..."
  run_psql -c "
    DROP TABLE IF EXISTS _staging_recent;
    CREATE UNLOGGED TABLE _staging_recent (
      id TEXT,
      location_id TEXT,
      sensing_date TEXT,
      hourday TEXT,
      direction_1 TEXT,
      direction_2 TEXT,
      total_of_directions TEXT,
      sensor_name TEXT,
      location_raw TEXT
    );
  "
  run_psql -c "\copy _staging_recent FROM STDIN WITH (FORMAT csv, HEADER true)" < "$RECENT_CSV"
  run_psql -c "
    WITH cleaned AS (
      SELECT
        NULLIF(BTRIM(id, E' \t\r\n'), '')::BIGINT AS source_id,
        NULLIF(BTRIM(location_id, E' \t\r\n'), '')::INTEGER AS location_id,
        NULLIF(BTRIM(sensing_date, E' \t\r\n'), '')::DATE AS sensing_date,
        NULLIF(BTRIM(hourday, E' \t\r\n'), '')::SMALLINT AS hourday,
        CASE WHEN BTRIM(direction_1, E' \t\r\n') ~ '^-?[0-9]+$' THEN BTRIM(direction_1, E' \t\r\n')::INTEGER ELSE NULL END AS direction_1,
        CASE WHEN BTRIM(direction_2, E' \t\r\n') ~ '^-?[0-9]+$' THEN BTRIM(direction_2, E' \t\r\n')::INTEGER ELSE NULL END AS direction_2,
        NULLIF(REPLACE(BTRIM(total_of_directions, E' \t\r\n'), ',', ''), '')::INTEGER AS pedestriancount,
        NULLIF(BTRIM(sensor_name, E' \t\r\n'), '') AS sensor_name,
        NULLIF(BTRIM(split_part(location_raw, ',', 1), E' \t\r\n'), '')::DOUBLE PRECISION AS latitude,
        NULLIF(BTRIM(split_part(location_raw, ',', 2), E' \t\r\n'), '')::DOUBLE PRECISION AS longitude
      FROM _staging_recent
      WHERE BTRIM(location_id, E' \t\r\n') ~ '^[0-9]+$'
        AND BTRIM(sensing_date, E' \t\r\n') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND BTRIM(hourday, E' \t\r\n') ~ '^[0-9]+$'
        AND REPLACE(BTRIM(total_of_directions, E' \t\r\n'), ',', '') ~ '^-?[0-9]+$'
    )
    INSERT INTO pedestrian_counts (
      location_id, sensing_date, hourday, source_id, direction_1, direction_2,
      pedestriancount, sensor_name, latitude, longitude
    )
    SELECT DISTINCT ON (location_id, sensing_date, hourday)
      location_id,
      sensing_date,
      hourday,
      source_id,
      direction_1,
      direction_2,
      pedestriancount,
      sensor_name,
      latitude,
      longitude
    FROM cleaned
    WHERE hourday BETWEEN 0 AND 23
    ORDER BY location_id, sensing_date, hourday, source_id DESC NULLS LAST
    ON CONFLICT (location_id, sensing_date, hourday) DO UPDATE SET
      source_id = COALESCE(EXCLUDED.source_id, pedestrian_counts.source_id),
      direction_1 = COALESCE(EXCLUDED.direction_1, pedestrian_counts.direction_1),
      direction_2 = COALESCE(EXCLUDED.direction_2, pedestrian_counts.direction_2),
      pedestriancount = EXCLUDED.pedestriancount,
      sensor_name = COALESCE(EXCLUDED.sensor_name, pedestrian_counts.sensor_name),
      latitude = COALESCE(EXCLUDED.latitude, pedestrian_counts.latitude),
      longitude = COALESCE(EXCLUDED.longitude, pedestrian_counts.longitude),
      synced_at = NOW();
    DROP TABLE _staging_recent;
  "
else
  echo "[6/6] Export récent absent, ignoré ($RECENT_CSV)"
fi

echo "Enrichissement des coordonnées et noms de capteurs manquants..."
run_psql -c "
  UPDATE pedestrian_counts p
  SET
    latitude = COALESCE(p.latitude, s.latitude),
    longitude = COALESCE(p.longitude, s.longitude),
    sensor_name = COALESCE(NULLIF(p.sensor_name, ''), s.sensor_name, s.sensor_description)
  FROM sensors s
  WHERE p.location_id = s.location_id
    AND (p.latitude IS NULL OR p.longitude IS NULL OR p.sensor_name IS NULL OR p.sensor_name = '');
  ANALYZE sensors;
  ANALYZE pedestrian_counts;
"

echo "Mise à jour des vues matérialisées analytiques..."
run_psql < "$ROOT_DIR/db/init/02_analytics_views.sql"

echo "=== Résumé de la base PostgreSQL ==="
run_psql -c "SELECT COUNT(*) AS total_sensors FROM sensors;"
run_psql -c "
  SELECT
    EXTRACT(YEAR FROM sensing_date)::INTEGER AS year,
    COUNT(*) AS rows,
    COUNT(DISTINCT location_id) AS sensors,
    SUM(pedestriancount) AS total_pedestrians,
    MIN(sensing_date) AS min_date,
    MAX(sensing_date) AS max_date
  FROM pedestrian_counts
  GROUP BY 1
  ORDER BY 1;
"
run_psql -c "SELECT COUNT(*) AS total_rows, MIN(sensing_date) AS min_date, MAX(sensing_date) AS max_date FROM pedestrian_counts;"
