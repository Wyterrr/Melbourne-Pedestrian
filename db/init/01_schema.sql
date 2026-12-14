CREATE TABLE IF NOT EXISTS pedestrian_counts (
  id BIGINT PRIMARY KEY,
  location_id INTEGER NOT NULL,
  sensing_date DATE NOT NULL,
  hourday SMALLINT NOT NULL CHECK (hourday >= 0 AND hourday <= 23),
  direction_1 INTEGER,
  direction_2 INTEGER,
  pedestriancount INTEGER NOT NULL,
  sensor_name TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pedestrian_counts_date_hour
  ON pedestrian_counts (sensing_date, hourday);

CREATE INDEX IF NOT EXISTS idx_pedestrian_counts_location_date
  ON pedestrian_counts (location_id, sensing_date);

CREATE INDEX IF NOT EXISTS idx_pedestrian_counts_sensor_name
  ON pedestrian_counts (sensor_name);
