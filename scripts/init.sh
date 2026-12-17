#!/usr/bin/env bash
set -euo pipefail

# Script d'initialisation complète du projet pour les collaborateurs :
# - Vérification des prérequis
# - Configuration .env.local
# - Installation des dépendances npm (si nécessaire)
# - Démarrage PostgreSQL Docker + application des schémas SQL (01, 02, 03)
# - Téléchargement & import du dataset Melbourne
# - Extraction & chargement ETL des datasets français (Lyon, Toulouse)

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SKIP_MELBOURNE="false"
SKIP_FR="false"
ETL_DAYS="all"

usage() {
  cat <<'EOF'
Usage: bash scripts/init.sh [options]

Options:
  --skip-melbourne   Ne télécharge/importe pas les archives CSV de Melbourne (init rapide)
  --skip-fr          N'exécute pas l'ETL pour Lyon et Toulouse
  --etl-days <N|all> Nombre de jours à charger pour Lyon & Toulouse, ou "all" pour tout l'historique (défaut: all)
  -h, --help         Affiche cette aide
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-melbourne)
      SKIP_MELBOURNE="true"
      shift
      ;;
    --skip-fr)
      SKIP_FR="true"
      shift
      ;;
    --etl-days)
      ETL_DAYS="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Option inconnue: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

echo "============================================================"
echo "  Initialisation Melbourne / Lyon / Toulouse Pedestrian"
echo "============================================================"

# 1. Vérification des prérequis
for cmd in docker python3 curl unzip node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Erreur: '$cmd' est requis mais introuvable dans le PATH." >&2
    exit 1
  fi
done

if ! docker compose version >/dev/null 2>&1; then
  echo "Erreur: 'docker compose' est requis." >&2
  exit 1
fi

# 2. Fichier d'environnement
if [[ ! -f ".env.local" ]]; then
  if [[ -f ".env.example" ]]; then
    cp ".env.example" ".env.local"
    echo "[env] .env.local créé à partir de .env.example"
  fi
else
  echo "[env] .env.local déjà présent"
fi

# Charger les variables d'env si présentes
if [[ -f ".env.local" ]]; then
  set -a
  # shellcheck disable=SC1091
  source ".env.local"
  set +a
fi

PG_USER="${POSTGRES_USER:-melbourne}"
PG_DB="${POSTGRES_DB:-melbourne_pedestrian}"

# 3. Dépendances Node.js
if [[ ! -d "node_modules" ]]; then
  echo "[npm] Installation des dépendances Node.js..."
  npm install
else
  echo "[npm] node_modules déjà présent (skip)"
fi

# 4. PostgreSQL Docker
echo "[db] Démarrage de PostgreSQL..."
docker compose up -d db

for _ in $(seq 1 30); do
  if docker compose exec -T db pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! docker compose exec -T db pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
  echo "Erreur: PostgreSQL ne répond pas après 30s." >&2
  exit 1
fi

# 5. Schémas & vues SQL (idempotents)
echo "[db] Application des scripts SQL d'initialisation..."
for sql_file in db/init/01_schema.sql db/init/02_analytics_views.sql db/init/03_etl_metadata.sql; do
  if [[ -f "$sql_file" ]]; then
    echo "  -> $sql_file"
    docker compose exec -T db psql -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" < "$sql_file" >/dev/null
  fi
done

# 6. Dataset Melbourne
if [[ "$SKIP_MELBOURNE" == "false" ]]; then
  echo "[melbourne] Téléchargement des archives CSV..."
  bash scripts/download-data.sh
  echo "[melbourne] Import dans PostgreSQL..."
  bash scripts/import-data.sh
else
  echo "[melbourne] Ignoré (--skip-melbourne)"
fi

# 7. Datasets France (Lyon & Toulouse via Schéma national des mobilités)
if [[ "$SKIP_FR" == "false" ]]; then
  if [[ "$ETL_DAYS" == "all" ]]; then
    echo "[france] Extraction et chargement complet de tout l'historique (Lyon & Toulouse)..."
    bash scripts/etl/backfill-fr.sh --city all
  else
    echo "[france] Extraction et chargement ETL (Lyon & Toulouse, ${ETL_DAYS} jours)..."
    bash scripts/etl/run-daily-etl.sh --city all --days "$ETL_DAYS"
  fi
else
  echo "[france] Ignoré (--skip-fr)"
fi

# 8. Récapitulatif DB
echo ""
echo "[résumé] État de la base PostgreSQL :"
docker compose exec -T db psql -U "$PG_USER" -d "$PG_DB" -c "
  SELECT
    c.city,
    COUNT(DISTINCT s.location_id) AS capteurs,
    COUNT(p.*) AS mesures_horaires,
    MIN(p.sensing_date) AS premiere_date,
    MAX(p.sensing_date) AS derniere_date
  FROM (SELECT DISTINCT city FROM sensors UNION SELECT DISTINCT city FROM pedestrian_counts) c
  LEFT JOIN sensors s ON s.city = c.city
  LEFT JOIN pedestrian_counts p ON p.city = c.city
  GROUP BY c.city
  ORDER BY c.city;
"

echo ""
echo "Initialisation terminée !"
echo "Lancez l'application avec : npm run dev (puis http://localhost:3000)"
