#!/usr/bin/env bash
set -euo pipefail

# Rattrapage historique complet pour Lyon (depuis 2023-04-06) et Toulouse (2024-2025).
# Usage: bash scripts/etl/backfill-fr.sh [--city <all|lyon|toulouse>]

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

TARGET_CITY="all"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --city)
      TARGET_CITY="$2"
      shift 2
      ;;
    *)
      echo "Argument inconnu: $1" >&2
      exit 1
      ;;
  esac
done

case "$TARGET_CITY" in
  all|lyon|toulouse) ;;
  *)
    echo "Ville invalide: $TARGET_CITY (attendu: all, lyon, toulouse)" >&2
    exit 1
    ;;
esac

run_chunk() {
  local city="$1"
  local start_date="$2"
  local end_date="$3"
  local out_dir="$ROOT_DIR/data/etl/$city/backfill-${start_date}_${end_date}"

  echo "--- [$city] Extraction complète $start_date -> $end_date ---"
  python3 "$ROOT_DIR/scripts/etl/national_schema.py" \
    --city "$city" \
    --start-date "$start_date" \
    --end-date "$end_date" \
    --out-dir "$out_dir"

  bash "$ROOT_DIR/scripts/etl/load_to_postgres.sh" \
    --city "$city" \
    --etl-dir "$out_dir" \
    --force
}

if [[ "$TARGET_CITY" == "all" || "$TARGET_CITY" == "lyon" ]]; then
  CURRENT_YEAR="$(date +%Y)"
  TODAY="$(date +%Y-%m-%d)"
  for y in $(seq 2023 "$CURRENT_YEAR"); do
    s="${y}-01-01"
    e="${y}-12-31"
    if [[ "$y" -eq 2023 ]]; then
      s="2023-04-06"
    fi
    if [[ "$y" -eq "$CURRENT_YEAR" ]]; then
      e="$TODAY"
    fi
    run_chunk "lyon" "$s" "$e"
  done
fi

if [[ "$TARGET_CITY" == "all" || "$TARGET_CITY" == "toulouse" ]]; then
  run_chunk "toulouse" "2024-01-01" "2024-12-31"
  run_chunk "toulouse" "2025-01-01" "2026-01-02"
fi

echo "=== Rattrapage historique ($TARGET_CITY) terminé ==="
