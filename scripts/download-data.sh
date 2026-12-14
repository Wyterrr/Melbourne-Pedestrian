#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="$ROOT_DIR/data"
mkdir -p "$DATA_DIR"

SENSORS_CSV="$DATA_DIR/pedestrian-counting-system-sensor-locations.csv"
ARCHIVE_1_CSV="$DATA_DIR/Pedestrian_Counting_System_Monthly_counts_per_hour_may_2009_to_14_dec_2022.csv"
ARCHIVE_2_CSV="$DATA_DIR/vi_PedestrianHourlyCount_1-Nov-2022_to_31-Dec-2024.csv"
RECENT_CSV="$DATA_DIR/pedestrian-counting-system-monthly-counts-per-hour.csv"

SENSORS_URL="https://data.melbourne.vic.gov.au/api/explore/v2.1/catalog/datasets/pedestrian-counting-system-sensor-locations/exports/csv?use_labels=false&delimiter=%2C"
ARCHIVE_1_URL="https://data.melbourne.vic.gov.au/api/explore/v2.1/catalog/datasets/pedestrian-counting-system-monthly-counts-per-hour/attachments/pedestrian_counting_system_monthly_counts_per_hour_may_2009_to_14_dec_2022_csv_zip"
ARCHIVE_2_URL="https://data.melbourne.vic.gov.au/api/explore/v2.1/catalog/datasets/pedestrian-counting-system-monthly-counts-per-hour/attachments/vi_pedestrianhourlycount_1_nov_2022_to_31_dec_2024zip"
RECENT_URL="https://data.melbourne.vic.gov.au/api/explore/v2.1/catalog/datasets/pedestrian-counting-system-monthly-counts-per-hour/exports/csv?use_labels=true&delimiter=%2C"

download_file() {
  local url="$1"
  local dest="$2"
  local tmp="${dest}.tmp"
  rm -f "$tmp"
  curl -fSL --progress-bar "$url" -o "$tmp"
  mv "$tmp" "$dest"
}

if [[ -f "$SENSORS_CSV" ]]; then
  echo "[skip] $(basename "$SENSORS_CSV") déjà présent"
else
  echo "[download] Métadonnées des capteurs (sensor-locations)..."
  download_file "$SENSORS_URL" "$SENSORS_CSV"
fi

if [[ -f "$ARCHIVE_1_CSV" ]]; then
  echo "[skip] $(basename "$ARCHIVE_1_CSV") déjà présent"
else
  echo "[download] Archive 2009–2022..."
  ZIP_1="$DATA_DIR/archive_2009_2022.zip"
  download_file "$ARCHIVE_1_URL" "$ZIP_1"
  unzip -o -q "$ZIP_1" -d "$DATA_DIR"
  rm -f "$ZIP_1"
fi

if [[ -f "$ARCHIVE_2_CSV" ]]; then
  echo "[skip] $(basename "$ARCHIVE_2_CSV") déjà présent"
else
  echo "[download] Archive 2022–2024..."
  ZIP_2="$DATA_DIR/archive_2022_2024.zip"
  download_file "$ARCHIVE_2_URL" "$ZIP_2"
  unzip -o -q "$ZIP_2" -d "$DATA_DIR"
  rm -f "$ZIP_2"
fi

if [[ -f "$RECENT_CSV" ]]; then
  echo "[skip] $(basename "$RECENT_CSV") déjà présent"
else
  echo "[download] Export récent API (2024–présent)..."
  download_file "$RECENT_URL" "$RECENT_CSV"
fi

echo "Téléchargement terminé dans $DATA_DIR"
ls -lh "$DATA_DIR"/*.csv
