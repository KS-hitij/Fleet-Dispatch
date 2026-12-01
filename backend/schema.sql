CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE zones (
  id text PRIMARY KEY, name text NOT NULL,
  geom geometry(Polygon, 4326) NOT NULL
);

CREATE TABLE drivers (
  id text PRIMARY KEY, name text NOT NULL,
  state text NOT NULL DEFAULT 'available',
  controlled_by text NOT NULL DEFAULT 'sim'
);

CREATE TABLE driver_positions (
  driver_id text NOT NULL, ts timestamptz NOT NULL,
  geog geography(Point, 4326) NOT NULL,
  accuracy real, client_seq bigint
);
CREATE INDEX ON driver_positions (driver_id, ts);

CREATE TABLE orders (
  id bigserial PRIMARY KEY,
  pickup geography(Point,4326) NOT NULL, dropoff geography(Point,4326) NOT NULL,
  zone_id text REFERENCES zones(id),
  deadline timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'created',
  eta timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE assignments (
  id bigserial PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders(id),
  driver_id text NOT NULL REFERENCES drivers(id),
  status text NOT NULL,                 -- offered | accepted | rejected | expired
  offer_expires_at timestamptz NOT NULL
);
-- the concurrency guarantee, enforced by the database
CREATE UNIQUE INDEX one_live_assignment_per_driver
  ON assignments (driver_id) WHERE status IN ('offered','accepted');

CREATE TABLE order_events (
  seq bigserial PRIMARY KEY, order_id bigint, type text NOT NULL,
  payload jsonb NOT NULL, ts timestamptz NOT NULL DEFAULT now()
);
INSERT INTO zones (id, name, geom) VALUES
 ('north',   'North Zone',   ST_MakeEnvelope(80.15, 13.10, 80.32, 13.18, 4326)),
 ('central', 'Central Zone', ST_MakeEnvelope(80.15, 13.03, 80.32, 13.10, 4326)),
 ('south',   'South Zone',   ST_MakeEnvelope(80.15, 12.95, 80.32, 13.03, 4326));