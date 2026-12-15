-- Extension non destructive du schéma pour l'ETL multi-villes (Schéma national des mobilités)
-- Compatible avec les données existantes (Melbourne) et les requêtes de l'application Next.js.

ALTER TABLE sensors
  ADD COLUMN IF NOT EXISTS city TEXT NOT NULL DEFAULT 'melbourne';

ALTER TABLE pedestrian_counts
  ADD COLUMN IF NOT EXISTS city TEXT NOT NULL DEFAULT 'melbourne';

CREATE INDEX IF NOT EXISTS idx_sensors_city
  ON sensors (city);

CREATE INDEX IF NOT EXISTS idx_pedestrian_counts_city_date_hour
  ON pedestrian_counts (city, sensing_date, hourday);

-- Séquence démarrant à 100 000 pour ne jamais entrer en collision avec les IDs numériques de Melbourne
CREATE SEQUENCE IF NOT EXISTS etl_location_id_seq
  AS INTEGER
  START WITH 100000
  INCREMENT BY 1
  NO MAXVALUE
  CACHE 1;

-- Table de correspondance stable (city, site_id du schéma national) -> location_id INTEGER
CREATE TABLE IF NOT EXISTS etl_sensor_mapping (
  city TEXT NOT NULL,
  external_site_id TEXT NOT NULL,
  location_id INTEGER NOT NULL UNIQUE DEFAULT nextval('etl_location_id_seq'),
  site_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (city, external_site_id)
);

-- Journal d'audit des exécutions ETL quotidiennes
CREATE TABLE IF NOT EXISTS etl_runs (
  run_id BIGSERIAL PRIMARY KEY,
  city TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'SUCCESS', 'SKIPPED_EMPTY', 'FAILED_VALIDATION', 'FAILED_DB')),
  window_start DATE,
  window_end DATE,
  sites_count INTEGER NOT NULL DEFAULT 0,
  channels_count INTEGER NOT NULL DEFAULT 0,
  measures_raw_count INTEGER NOT NULL DEFAULT 0,
  hourly_rows_count INTEGER NOT NULL DEFAULT 0,
  rows_upserted INTEGER NOT NULL DEFAULT 0,
  warnings TEXT,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_etl_runs_city_started
  ON etl_runs (city, started_at DESC);
