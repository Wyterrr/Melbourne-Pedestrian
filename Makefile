.PHONY: help init init-fast db-up db-down db-reset db-psql db-status data-all data-melbourne data-fr data-lyon data-toulouse etl-test dev build lint

SHELL := /usr/bin/env bash
DAYS ?= all
PG_USER ?= melbourne
PG_DB ?= melbourne_pedestrian

help: ## Affiche les commandes disponibles
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}'

init: ## Initialisation complète (env, npm, PostgreSQL, Melbourne + Lyon + Toulouse)
	bash scripts/init.sh --etl-days $(DAYS)

init-fast: ## Initialisation rapide sans les archives CSV de Melbourne (Lyon + Toulouse uniquement)
	bash scripts/init.sh --skip-melbourne --etl-days 14

db-up: ## Démarre PostgreSQL en arrière-plan et applique les schémas SQL
	docker compose up -d db
	@for i in $$(seq 1 30); do \
		if docker compose exec -T db pg_isready -U $(PG_USER) -d $(PG_DB) >/dev/null 2>&1; then break; fi; \
		sleep 1; \
	done
	docker compose exec -T db psql -v ON_ERROR_STOP=1 -U $(PG_USER) -d $(PG_DB) < db/init/01_schema.sql >/dev/null
	docker compose exec -T db psql -v ON_ERROR_STOP=1 -U $(PG_USER) -d $(PG_DB) < db/init/02_analytics_views.sql >/dev/null
	docker compose exec -T db psql -v ON_ERROR_STOP=1 -U $(PG_USER) -d $(PG_DB) < db/init/03_etl_metadata.sql >/dev/null

db-down: ## Arrête les conteneurs Docker (conserve les données)
	docker compose down

db-reset: ## Supprime le volume PostgreSQL et réinitialise une base vierge
	docker compose down -v
	$(MAKE) db-up

db-psql: ## Ouvre un shell psql sur la base PostgreSQL
	docker compose exec db psql -U $(PG_USER) -d $(PG_DB)

db-status: ## Affiche le nombre de capteurs et de mesures par ville
	docker compose exec -T db psql -U $(PG_USER) -d $(PG_DB) -c "\
		SELECT c.city, \
			(SELECT COUNT(*) FROM sensors s WHERE s.city = c.city) AS capteurs, \
			(SELECT COUNT(*) FROM pedestrian_counts p WHERE p.city = c.city) AS mesures, \
			(SELECT MIN(sensing_date) FROM pedestrian_counts p WHERE p.city = c.city) AS min_date, \
			(SELECT MAX(sensing_date) FROM pedestrian_counts p WHERE p.city = c.city) AS max_date \
		FROM (SELECT DISTINCT city FROM sensors UNION SELECT DISTINCT city FROM pedestrian_counts) c \
		ORDER BY c.city;"

data-all: data-melbourne data-fr ## Télécharge et importe TOUTES les données (Melbourne + Lyon + Toulouse)

data-melbourne: db-up ## Télécharge et importe le dataset complet de Melbourne (2009-2026)
	bash scripts/download-data.sh
	bash scripts/import-data.sh

data-fr: db-up ## Extrait et charge Lyon + Toulouse (DAYS=all par défaut, ou DAYS=<N>)
	@if [ "$(DAYS)" = "all" ]; then \
		bash scripts/etl/backfill-fr.sh --city all; \
	else \
		bash scripts/etl/run-daily-etl.sh --city all --days $(DAYS); \
	fi

data-lyon: db-up ## Extrait et charge uniquement Lyon (DAYS=all par défaut, ou DAYS=<N>)
	@if [ "$(DAYS)" = "all" ]; then \
		bash scripts/etl/backfill-fr.sh --city lyon; \
	else \
		bash scripts/etl/run-daily-etl.sh --city lyon --days $(DAYS); \
	fi

data-toulouse: db-up ## Extrait et charge uniquement Toulouse (DAYS=all par défaut, ou DAYS=<N>)
	@if [ "$(DAYS)" = "all" ]; then \
		bash scripts/etl/backfill-fr.sh --city toulouse; \
	else \
		bash scripts/etl/run-daily-etl.sh --city toulouse --days $(DAYS); \
	fi

etl-test: ## Lance les tests unitaires Python de l'ETL
	python3 -m unittest discover -s scripts/etl -p "test_*.py" -v

dev: ## Démarre le serveur Next.js en mode développement
	npm run dev

build: ## Compile l'application Next.js pour la production
	npm run build

lint: ## Exécute ESLint sur le projet
	npm run lint
