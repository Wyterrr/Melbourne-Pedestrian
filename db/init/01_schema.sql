CREATE TABLE IF NOT EXISTS sensors (
  location_id INTEGER PRIMARY KEY,
  sensor_description TEXT,
  sensor_name TEXT,
  installation_date DATE,
  note TEXT,
  location_type TEXT,
  status TEXT,
  direction_1 TEXT,
  direction_2 TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pedestrian_counts (
  location_id INTEGER NOT NULL,
  sensing_date DATE NOT NULL,
  hourday SMALLINT NOT NULL CHECK (hourday >= 0 AND hourday <= 23),
  source_id BIGINT,
  direction_1 INTEGER,
  direction_2 INTEGER,
  pedestriancount INTEGER NOT NULL,
  sensor_name TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (location_id, sensing_date, hourday)
);

CREATE INDEX IF NOT EXISTS idx_pedestrian_counts_date_hour
  ON pedestrian_counts (sensing_date, hourday);

CREATE INDEX IF NOT EXISTS idx_pedestrian_counts_sensor_name
  ON pedestrian_counts (sensor_name);

CREATE INDEX IF NOT EXISTS idx_pedestrian_counts_source_id
  ON pedestrian_counts (source_id);
