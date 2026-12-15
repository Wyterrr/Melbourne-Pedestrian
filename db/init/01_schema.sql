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

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'pedestrian_counts'
  ) AND NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'pedestrian_counts' AND column_name = 'source_id'
  ) THEN
    ALTER TABLE pedestrian_counts DROP CONSTRAINT IF EXISTS pedestrian_counts_pkey;

    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'pedestrian_counts' AND column_name = 'id'
    ) THEN
      ALTER TABLE pedestrian_counts RENAME COLUMN id TO source_id;
      ALTER TABLE pedestrian_counts ALTER COLUMN source_id DROP NOT NULL;
    ELSE
      ALTER TABLE pedestrian_counts ADD COLUMN source_id BIGINT;
    END IF;

    DELETE FROM pedestrian_counts a
    USING pedestrian_counts b
    WHERE a.ctid < b.ctid
      AND a.location_id = b.location_id
      AND a.sensing_date = b.sensing_date
      AND a.hourday = b.hourday;
    ALTER TABLE pedestrian_counts ADD PRIMARY KEY (location_id, sensing_date, hourday);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_pedestrian_counts_date_hour
  ON pedestrian_counts (sensing_date, hourday);

CREATE INDEX IF NOT EXISTS idx_pedestrian_counts_sensor_name
  ON pedestrian_counts (sensor_name);

CREATE INDEX IF NOT EXISTS idx_pedestrian_counts_source_id
  ON pedestrian_counts (source_id);
