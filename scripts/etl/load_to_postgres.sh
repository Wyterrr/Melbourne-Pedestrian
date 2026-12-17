#!/usr/bin/env bash
set -euo pipefail

# Charge de manière atomique et vérifiée les CSV générés par national_schema.py
# dans PostgreSQL sans jamais casser les tables ni les vues utilisées par l'app.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

CALLER_DATABASE_URL="${DATABASE_URL:-}"
CALLER_PG_USER="${POSTGRES_USER:-}"
CALLER_PG_DB="${POSTGRES_DB:-}"

if [[ -f ".env.local" ]]; then
  set -a
  # shellcheck disable=SC1091
  source ".env.local"
  set +a
fi

DATABASE_URL="${CALLER_DATABASE_URL:-${DATABASE_URL:-}}"
PG_USER="${CALLER_PG_USER:-${POSTGRES_USER:-melbourne}}"
PG_DB="${CALLER_PG_DB:-${POSTGRES_DB:-melbourne_pedestrian}}"

CITY=""
ETL_DIR=""
FORCE_ANOMALY="false"
DRY_RUN="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --city)
      CITY="$2"
      shift 2
      ;;
    --etl-dir)
      ETL_DIR="$2"
      shift 2
      ;;
    --db)
      PG_DB="$2"
      shift 2
      ;;
    --force)
      FORCE_ANOMALY="true"
      shift
      ;;
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    *)
      echo "Argument inconnu: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$CITY" || -z "$ETL_DIR" ]]; then
  echo "Usage: $0 --city <lyon|toulouse|rennes> --etl-dir <chemin> [--db <nom>] [--force] [--dry-run]" >&2
  exit 1
fi

MANIFEST="$ETL_DIR/manifest.json"
SENSORS_CSV="$ETL_DIR/pg_sensors.csv"
HOURLY_CSV="$ETL_DIR/pg_hourly_counts.csv"

if [[ ! -f "$MANIFEST" ]]; then
  echo "Erreur: manifest introuvable ($MANIFEST)" >&2
  exit 1
fi

run_psql() {
  if [[ -n "${DATABASE_URL:-}" ]] && command -v psql >/dev/null 2>&1; then
    psql -q -v ON_ERROR_STOP=1 "$DATABASE_URL" "$@"
  else
    docker compose exec -T db psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" "$@"
  fi
}

sql_escape() {
  printf "%s" "$1" | sed "s/'/''/g"
}

# Lire les métadonnées du manifest via Python stdlib (séparateur TAB uniquement)
IFS=$'\t' read -r STATUS W_START W_END SITES_CNT CHANNELS_CNT RAW_CNT HOURLY_CNT WARN_TXT ERR_TXT < <(
  python3 - "$MANIFEST" <<'PY'
import json, sys
m = json.load(open(sys.argv[1], encoding="utf-8"))
def clean(v):
    return str(v or "").replace("\t", " ").replace("\n", " | ").strip()
print("\t".join([
    clean(m.get("status")),
    clean(m.get("window_start")),
    clean(m.get("window_end")),
    str(m.get("sites_count", 0)),
    str(m.get("channels_count", 0)),
    str(m.get("measures_raw_count", 0)),
    str(m.get("hourly_rows_count", 0)),
    clean(" ; ".join(m.get("warnings", []))) or "-",
    clean(" ; ".join(m.get("errors", []))) or "-",
]))
PY
)
[[ "$WARN_TXT" == "-" ]] && WARN_TXT=""
[[ "$ERR_TXT" == "-" ]] && ERR_TXT=""

if [[ "$DRY_RUN" == "true" ]]; then
  echo "[dry-run] city=$CITY status=$STATUS sites=$SITES_CNT hourly=$HOURLY_CNT"
  exit 0
fi

# 1. S'assurer que le schéma + métadonnées ETL sont présents
run_psql < "$ROOT_DIR/db/init/01_schema.sql" >/dev/null
run_psql < "$ROOT_DIR/db/init/03_etl_metadata.sql" >/dev/null

VIEWS_EXIST="$(run_psql -tAc "SELECT COUNT(*) FROM pg_matviews WHERE matviewname IN ('mv_sensor_daily','mv_sensor_yearly_stats','mv_sensor_monthly_stats','mv_sensor_dow_hour_stats','mv_sensor_summary');")"
if [[ "${VIEWS_EXIST:-0}" -lt 5 ]]; then
  echo "[db] Création initiale des vues matérialisées analytiques..."
  run_psql < "$ROOT_DIR/db/init/02_analytics_views.sql" >/dev/null
fi

ESC_CITY="$(sql_escape "$CITY")"
ESC_WARN="$(sql_escape "$WARN_TXT")"
ESC_ERR="$(sql_escape "$ERR_TXT")"

# 2. Gérer les cas SKIPPED_EMPTY ou FAILED_VALIDATION sans toucher aux tables applicatives
if [[ "$STATUS" == "SKIPPED_EMPTY" || "$STATUS" == "FAILED_VALIDATION" ]]; then
  run_psql -c "
    INSERT INTO etl_runs (
      city, finished_at, status, window_start, window_end,
      sites_count, channels_count, measures_raw_count, hourly_rows_count,
      warnings, error_message
    ) VALUES (
      '${ESC_CITY}', NOW(), '${STATUS}', '${W_START}'::DATE, '${W_END}'::DATE,
      ${SITES_CNT}, ${CHANNELS_CNT}, ${RAW_CNT}, ${HOURLY_CNT},
      NULLIF('${ESC_WARN}', ''), NULLIF('${ESC_ERR}', '')
    );
  " >/dev/null
  echo "[etl:$CITY] Statut=${STATUS} — aucune modification appliquée à la base. (${WARN_TXT}${ERR_TXT})"
  if [[ "$STATUS" == "FAILED_VALIDATION" ]]; then
    exit 2
  fi
  exit 0
fi

if [[ ! -f "$SENSORS_CSV" || ! -f "$HOURLY_CSV" ]]; then
  echo "Erreur: fichiers de staging manquants ($SENSORS_CSV / $HOURLY_CSV)" >&2
  exit 1
fi

RUN_ID="$(run_psql -tAc "
  INSERT INTO etl_runs (
    city, status, window_start, window_end,
    sites_count, channels_count, measures_raw_count, hourly_rows_count, warnings
  ) VALUES (
    '${ESC_CITY}', 'RUNNING', '${W_START}'::DATE, '${W_END}'::DATE,
    ${SITES_CNT}, ${CHANNELS_CNT}, ${RAW_CNT}, ${HOURLY_CNT}, NULLIF('${ESC_WARN}', '')
  )
  RETURNING run_id;
")"

# 3. Chargement en staging dédié puis transaction atomique (Assertions SQL -> Upsert)
STAGE_SUFFIX="$(printf "%s" "${CITY}_${RUN_ID}" | tr -cd 'a-zA-Z0-9_')"
STAGE_SENSORS="_etl_stage_sensors_${STAGE_SUFFIX}"
STAGE_HOURLY="_etl_stage_hourly_${STAGE_SUFFIX}"

cleanup_staging() {
  run_psql -c "DROP TABLE IF EXISTS ${STAGE_SENSORS}, ${STAGE_HOURLY};" >/dev/null 2>&1 || true
}

on_db_error() {
  cleanup_staging
  local msg="Échec SQL lors du chargement atomique pour ${CITY} (run_id=${RUN_ID})"
  run_psql -c "
    UPDATE etl_runs
    SET status = 'FAILED_DB', finished_at = NOW(), error_message = '${msg}'
    WHERE run_id = ${RUN_ID};
  " >/dev/null 2>&1 || true
  echo "$msg" >&2
  exit 1
}
trap on_db_error ERR

run_psql -c "
  DROP TABLE IF EXISTS ${STAGE_SENSORS}, ${STAGE_HOURLY};
  CREATE UNLOGGED TABLE ${STAGE_SENSORS} (
    city TEXT,
    external_site_id TEXT,
    sensor_name TEXT,
    sensor_description TEXT,
    installation_date TEXT,
    status TEXT,
    direction_1 TEXT,
    direction_2 TEXT,
    latitude TEXT,
    longitude TEXT
  );
  CREATE UNLOGGED TABLE ${STAGE_HOURLY} (
    city TEXT,
    external_site_id TEXT,
    sensing_date TEXT,
    hourday TEXT,
    direction_1 TEXT,
    direction_2 TEXT,
    pedestriancount TEXT,
    sensor_name TEXT,
    latitude TEXT,
    longitude TEXT
  );
" >/dev/null

run_psql -c "\copy ${STAGE_SENSORS} FROM STDIN WITH (FORMAT csv, HEADER true)" < "$SENSORS_CSV" >/dev/null
run_psql -c "\copy ${STAGE_HOURLY} FROM STDIN WITH (FORMAT csv, HEADER true)" < "$HOURLY_CSV" >/dev/null

UPSERTED_COUNT="$(
  run_psql -tA <<SQL
BEGIN;

DO \$\$
DECLARE
  v_stage_sensors INTEGER;
  v_stage_hourly INTEGER;
  v_prev_sensors INTEGER;
  v_bad_coords INTEGER;
  v_bad_hours INTEGER;
  v_bad_counts INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_stage_sensors FROM ${STAGE_SENSORS};
  SELECT COUNT(*) INTO v_stage_hourly FROM ${STAGE_HOURLY};

  IF v_stage_sensors = 0 OR v_stage_hourly = 0 THEN
    RAISE EXCEPTION 'Staging vide (sensors=%, hourly=%)', v_stage_sensors, v_stage_hourly;
  END IF;

  SELECT COUNT(*) INTO v_bad_coords
  FROM ${STAGE_SENSORS}
  WHERE latitude::DOUBLE PRECISION NOT BETWEEN -90 AND 90
     OR longitude::DOUBLE PRECISION NOT BETWEEN -180 AND 180;
  IF v_bad_coords > 0 THEN
    RAISE EXCEPTION 'Coordonnées invalides détectées dans staging: %', v_bad_coords;
  END IF;

  SELECT COUNT(*) INTO v_bad_hours
  FROM ${STAGE_HOURLY}
  WHERE hourday::SMALLINT NOT BETWEEN 0 AND 23;
  IF v_bad_hours > 0 THEN
    RAISE EXCEPTION 'Heures invalides détectées dans staging: %', v_bad_hours;
  END IF;

  SELECT COUNT(*) INTO v_bad_counts
  FROM ${STAGE_HOURLY}
  WHERE pedestriancount::INTEGER < 0;
  IF v_bad_counts > 0 THEN
    RAISE EXCEPTION 'Comptages négatifs détectés dans staging: %', v_bad_counts;
  END IF;

  IF NOT ${FORCE_ANOMALY} THEN
    SELECT COUNT(*) INTO v_prev_sensors
    FROM etl_sensor_mapping
    WHERE city = '${ESC_CITY}';

    IF v_prev_sensors >= 5 AND v_stage_sensors < GREATEST(1, FLOOR(v_prev_sensors * 0.2)) THEN
      RAISE EXCEPTION 'Anomalie volume capteurs pour %: % reçus vs % connus en DB',
        '${ESC_CITY}', v_stage_sensors, v_prev_sensors;
    END IF;
  END IF;
END \$\$;

INSERT INTO etl_sensor_mapping (city, external_site_id, site_name, updated_at)
SELECT DISTINCT
  city,
  external_site_id,
  NULLIF(BTRIM(sensor_name), ''),
  NOW()
FROM ${STAGE_SENSORS}
ON CONFLICT (city, external_site_id) DO UPDATE SET
  site_name = COALESCE(EXCLUDED.site_name, etl_sensor_mapping.site_name),
  updated_at = NOW();

INSERT INTO sensors (
  location_id, city, sensor_description, sensor_name, installation_date,
  status, direction_1, direction_2, latitude, longitude, synced_at
)
SELECT
  m.location_id,
  s.city,
  NULLIF(BTRIM(s.sensor_description), ''),
  NULLIF(BTRIM(s.sensor_name), ''),
  NULLIF(BTRIM(s.installation_date), '')::DATE,
  COALESCE(NULLIF(BTRIM(s.status), ''), 'A'),
  NULLIF(BTRIM(s.direction_1), ''),
  NULLIF(BTRIM(s.direction_2), ''),
  s.latitude::DOUBLE PRECISION,
  s.longitude::DOUBLE PRECISION,
  NOW()
FROM ${STAGE_SENSORS} s
JOIN etl_sensor_mapping m
  ON m.city = s.city AND m.external_site_id = s.external_site_id
ON CONFLICT (location_id) DO UPDATE SET
  city = EXCLUDED.city,
  sensor_description = EXCLUDED.sensor_description,
  sensor_name = EXCLUDED.sensor_name,
  installation_date = COALESCE(EXCLUDED.installation_date, sensors.installation_date),
  status = EXCLUDED.status,
  direction_1 = COALESCE(EXCLUDED.direction_1, sensors.direction_1),
  direction_2 = COALESCE(EXCLUDED.direction_2, sensors.direction_2),
  latitude = EXCLUDED.latitude,
  longitude = EXCLUDED.longitude,
  synced_at = NOW();

WITH upserted AS (
  INSERT INTO pedestrian_counts (
    location_id, city, sensing_date, hourday, direction_1, direction_2,
    pedestriancount, sensor_name, latitude, longitude, synced_at
  )
  SELECT
    m.location_id,
    h.city,
    h.sensing_date::DATE,
    h.hourday::SMALLINT,
    NULLIF(BTRIM(h.direction_1), '')::INTEGER,
    NULLIF(BTRIM(h.direction_2), '')::INTEGER,
    h.pedestriancount::INTEGER,
    NULLIF(BTRIM(h.sensor_name), ''),
    h.latitude::DOUBLE PRECISION,
    h.longitude::DOUBLE PRECISION,
    NOW()
  FROM ${STAGE_HOURLY} h
  JOIN etl_sensor_mapping m
    ON m.city = h.city AND m.external_site_id = h.external_site_id
  ON CONFLICT (location_id, sensing_date, hourday) DO UPDATE SET
    city = EXCLUDED.city,
    direction_1 = COALESCE(EXCLUDED.direction_1, pedestrian_counts.direction_1),
    direction_2 = COALESCE(EXCLUDED.direction_2, pedestrian_counts.direction_2),
    pedestriancount = EXCLUDED.pedestriancount,
    sensor_name = COALESCE(EXCLUDED.sensor_name, pedestrian_counts.sensor_name),
    latitude = COALESCE(EXCLUDED.latitude, pedestrian_counts.latitude),
    longitude = COALESCE(EXCLUDED.longitude, pedestrian_counts.longitude),
    synced_at = NOW()
  RETURNING 1
)
SELECT COUNT(*) FROM upserted;

COMMIT;
SQL
)"
cleanup_staging

# 4. Rafraîchissement non bloquant des vues matérialisées (CONCURRENTLY si déjà peuplées)
# mv_sensor_daily d'abord : les autres vues en dépendent
for mv in mv_sensor_daily mv_sensor_yearly_stats mv_sensor_monthly_stats mv_sensor_dow_hour_stats mv_sensor_summary; do
  IS_POPULATED="$(run_psql -tAc "SELECT ispopulated FROM pg_matviews WHERE matviewname = '${mv}';")"
  if [[ "$IS_POPULATED" == "t" ]]; then
    run_psql -c "REFRESH MATERIALIZED VIEW CONCURRENTLY ${mv};" >/dev/null
  else
    run_psql -c "REFRESH MATERIALIZED VIEW ${mv};" >/dev/null
  fi
done

# 5. Vérifications post-chargement de compatibilité applicative
run_psql -c "
  DO \$\$
  DECLARE
    v_null_coords INTEGER;
    v_mv_summary INTEGER;
  BEGIN
    SELECT COUNT(*) INTO v_null_coords
    FROM sensors
    WHERE latitude IS NULL OR longitude IS NULL;
    IF v_null_coords > 0 THEN
      RAISE EXCEPTION 'Capteurs sans coordonnées en base: %', v_null_coords;
    END IF;

    SELECT COUNT(*) INTO v_mv_summary FROM mv_sensor_summary;
    IF v_mv_summary = 0 THEN
      RAISE EXCEPTION 'mv_sensor_summary est vide après refresh';
    END IF;
  END \$\$;
" >/dev/null

run_psql -c "
  UPDATE etl_runs
  SET
    status = 'SUCCESS',
    finished_at = NOW(),
    rows_upserted = ${UPSERTED_COUNT:-0}
  WHERE run_id = ${RUN_ID};
" >/dev/null

trap - ERR
echo "[etl:$CITY] Chargement réussi: rows_upserted=${UPSERTED_COUNT:-0}, vues matérialisées rafraîchies."
