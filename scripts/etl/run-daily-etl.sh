#!/usr/bin/env bash
set -euo pipefail

# Orchestrateur quotidien ETL (Lyon & Rennes) via Schéma national des mobilités.
# - Verrou anti-concurrence (lockdir)
# - Fenêtre glissante de J-2 à J (par défaut 3 jours) pour absorber les latences API
# - Validation pré-chargement + chargement atomique PostgreSQL + smoke-check API app

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

TARGET_CITY="all"
DAYS="3"
DRY_RUN="false"
FORCE_ANOMALY="false"
PRACTICES="pedestrian"
APP_HEALTHCHECK_URL="${APP_HEALTHCHECK_URL:-}"
RUN_DATE="$(date +%Y-%m-%d)"
LOCK_DIR="/tmp/melbourne-pedestrian-daily-etl.lock"
LOG_DIR="$ROOT_DIR/data/etl/logs"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --city)
      TARGET_CITY="$2"
      shift 2
      ;;
    --days)
      DAYS="$2"
      shift 2
      ;;
    --practices)
      PRACTICES="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    --force)
      FORCE_ANOMALY="true"
      shift
      ;;
    --app-url)
      APP_HEALTHCHECK_URL="$2"
      shift 2
      ;;
    *)
      echo "Argument inconnu: $1" >&2
      exit 1
      ;;
  esac
done

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "Un autre processus ETL quotidien est déjà en cours ($LOCK_DIR)." >&2
  exit 1
fi
trap 'rmdir "$LOCK_DIR" >/dev/null 2>&1 || true' EXIT

mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/etl-${RUN_DATE}.log"

exec > >(tee -a "$LOG_FILE") 2>&1

echo "=== [$(date -Iseconds)] Démarrage ETL quotidien (city=${TARGET_CITY}, days=${DAYS}, dry_run=${DRY_RUN}) ==="

CITIES=()
case "$TARGET_CITY" in
  all)
    CITIES=("lyon" "toulouse")
    ;;
  lyon|toulouse|rennes)
    CITIES=("$TARGET_CITY")
    ;;
  *)
    echo "Ville invalide: $TARGET_CITY (attendu: all, lyon, toulouse, rennes)" >&2
    exit 1
    ;;
esac

FAILED=0
for city in "${CITIES[@]}"; do
  OUT_DIR="$ROOT_DIR/data/etl/$city/$RUN_DATE"
  echo "--- [$city] Extraction & normalisation Schéma national -> $OUT_DIR ---"

  if ! python3 "$ROOT_DIR/scripts/etl/national_schema.py" \
    --city "$city" \
    --days "$DAYS" \
    --practices "$PRACTICES" \
    --out-dir "$OUT_DIR"; then
    echo "[$city] ERREUR lors de l'extraction/validation Schéma national." >&2
    FAILED=1
    continue
  fi

  LOAD_ARGS=(--city "$city" --etl-dir "$OUT_DIR")
  if [[ "$DRY_RUN" == "true" ]]; then
    LOAD_ARGS+=(--dry-run)
  fi
  if [[ "$FORCE_ANOMALY" == "true" ]]; then
    LOAD_ARGS+=(--force)
  fi

  echo "--- [$city] Chargement atomique & vérifications PostgreSQL ---"
  if ! bash "$ROOT_DIR/scripts/etl/load_to_postgres.sh" "${LOAD_ARGS[@]}"; then
    echo "[$city] ERREUR lors du chargement PostgreSQL." >&2
    FAILED=1
  fi
done

# Smoke-check optionnel sur l'application Next.js si APP_HEALTHCHECK_URL est fourni
if [[ -n "$APP_HEALTHCHECK_URL" && "$DRY_RUN" == "false" && "$FAILED" -eq 0 ]]; then
  echo "--- Vérification des endpoints de l'application ($APP_HEALTHCHECK_URL) ---"
  for endpoint in "/api/pedestrians/meta" "/api/pedestrians?hour=14&period=friday" "/api/analytics?mode=profile&year=2026"; do
    STATUS_CODE="$(curl -sS -o /dev/null -w "%{http_code}" "${APP_HEALTHCHECK_URL%/}${endpoint}")"
    if [[ "$STATUS_CODE" != "200" ]]; then
      echo "ALERTE: Endpoint $endpoint a répondu HTTP $STATUS_CODE" >&2
      FAILED=1
    else
      echo "[OK] ${endpoint} -> HTTP 200"
    fi
  done
fi

# Rétention locale : conserver les 14 derniers jours de logs et d'artefacts
find "$ROOT_DIR/data/etl" -mindepth 2 -maxdepth 2 -type d -mtime +14 -exec rm -rf {} + 2>/dev/null || true
find "$LOG_DIR" -type f -name "*.log" -mtime +30 -delete 2>/dev/null || true

echo "=== [$(date -Iseconds)] Fin ETL quotidien (exit=${FAILED}) ==="
exit "$FAILED"
