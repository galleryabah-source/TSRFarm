-- TSRFARM
-- Migration: 0058_weather_location_revision_provenance
-- Freeze coordinates/revision on every weather evidence artifact so a farm
-- location edit cannot relabel historical weather as evidence for new coordinates.
BEGIN;
SET LOCAL search_path TO tsrfarm, public;

ALTER TABLE weather_observation_snapshots
  ADD COLUMN location_revision bigint,
  ADD COLUMN latitude numeric(9,6),
  ADD COLUMN longitude numeric(9,6);

UPDATE weather_observation_snapshots snapshot
SET location_revision = location.location_revision,
    latitude = location.latitude,
    longitude = location.longitude
FROM weather_locations location
WHERE location.tenant_id = snapshot.tenant_id
  AND location.id = snapshot.location_id;

ALTER TABLE weather_observation_snapshots
  ALTER COLUMN location_revision SET NOT NULL,
  ALTER COLUMN latitude SET NOT NULL,
  ALTER COLUMN longitude SET NOT NULL,
  ADD CONSTRAINT weather_observation_location_revision_positive
    CHECK (location_revision >= 1),
  ADD CONSTRAINT weather_observation_latitude_valid
    CHECK (latitude BETWEEN -90 AND 90),
  ADD CONSTRAINT weather_observation_longitude_valid
    CHECK (longitude BETWEEN -180 AND 180);

ALTER TABLE weather_observation_snapshots
  DROP CONSTRAINT weather_observation_snapshots_tenant_id_location_id_provider_code_provider_product_provider_observed_at_payload_sha256_key;
ALTER TABLE weather_observation_snapshots
  ADD CONSTRAINT weather_observation_snapshots_revision_dedupe
  UNIQUE (
    tenant_id, location_id, location_revision, provider_code,
    provider_product, provider_observed_at, payload_sha256
  );

ALTER TABLE weather_forecast_runs
  ADD COLUMN location_revision bigint,
  ADD COLUMN latitude numeric(9,6),
  ADD COLUMN longitude numeric(9,6);

UPDATE weather_forecast_runs run
SET location_revision = location.location_revision,
    latitude = location.latitude,
    longitude = location.longitude
FROM weather_locations location
WHERE location.tenant_id = run.tenant_id
  AND location.id = run.location_id;

ALTER TABLE weather_forecast_runs
  ALTER COLUMN location_revision SET NOT NULL,
  ALTER COLUMN latitude SET NOT NULL,
  ALTER COLUMN longitude SET NOT NULL,
  ADD CONSTRAINT weather_forecast_location_revision_positive
    CHECK (location_revision >= 1),
  ADD CONSTRAINT weather_forecast_latitude_valid
    CHECK (latitude BETWEEN -90 AND 90),
  ADD CONSTRAINT weather_forecast_longitude_valid
    CHECK (longitude BETWEEN -180 AND 180);

ALTER TABLE weather_forecast_runs
  DROP CONSTRAINT weather_forecast_runs_tenant_id_location_id_provider_code_provider_run_at_payload_sha256_key;
ALTER TABLE weather_forecast_runs
  ADD CONSTRAINT weather_forecast_runs_revision_dedupe
  UNIQUE (
    tenant_id, location_id, location_revision, provider_code,
    provider_run_at, payload_sha256
  );

ALTER TABLE weather_ingestion_runs
  ADD COLUMN location_revision bigint,
  ADD COLUMN latitude numeric(9,6),
  ADD COLUMN longitude numeric(9,6);

UPDATE weather_ingestion_runs run
SET location_revision = location.location_revision,
    latitude = location.latitude,
    longitude = location.longitude
FROM weather_locations location
WHERE location.tenant_id = run.tenant_id
  AND location.id = run.location_id;

ALTER TABLE weather_ingestion_runs
  ALTER COLUMN location_revision SET NOT NULL,
  ALTER COLUMN latitude SET NOT NULL,
  ALTER COLUMN longitude SET NOT NULL,
  ADD CONSTRAINT weather_ingestion_location_revision_positive
    CHECK (location_revision >= 1),
  ADD CONSTRAINT weather_ingestion_latitude_valid
    CHECK (latitude BETWEEN -90 AND 90),
  ADD CONSTRAINT weather_ingestion_longitude_valid
    CHECK (longitude BETWEEN -180 AND 180);

ALTER TABLE weather_provider_status
  ADD COLUMN location_revision bigint,
  ADD COLUMN latitude numeric(9,6),
  ADD COLUMN longitude numeric(9,6);

UPDATE weather_provider_status status
SET location_revision = location.location_revision,
    latitude = location.latitude,
    longitude = location.longitude
FROM weather_locations location
WHERE location.tenant_id = status.tenant_id
  AND location.id = status.location_id;

ALTER TABLE weather_provider_status
  ALTER COLUMN location_revision SET NOT NULL,
  ALTER COLUMN latitude SET NOT NULL,
  ALTER COLUMN longitude SET NOT NULL,
  ADD CONSTRAINT weather_provider_status_location_revision_positive
    CHECK (location_revision >= 1),
  ADD CONSTRAINT weather_provider_status_latitude_valid
    CHECK (latitude BETWEEN -90 AND 90),
  ADD CONSTRAINT weather_provider_status_longitude_valid
    CHECK (longitude BETWEEN -180 AND 180);

COMMENT ON COLUMN weather_observation_snapshots.location_revision IS
  'Weather location revision at retrieval time; immutable provenance for the coordinates used.';
COMMENT ON COLUMN weather_observation_snapshots.latitude IS
  'Latitude used for this provider retrieval, frozen independently of later farm location edits.';
COMMENT ON COLUMN weather_observation_snapshots.longitude IS
  'Longitude used for this provider retrieval, frozen independently of later farm location edits.';
COMMENT ON COLUMN weather_forecast_runs.location_revision IS
  'Weather location revision at forecast retrieval time; forecast runs remain tied to the original coordinates.';
COMMENT ON COLUMN weather_ingestion_runs.location_revision IS
  'Location revision and coordinate snapshot used by this ingestion attempt.';
COMMENT ON COLUMN weather_provider_status.location_revision IS
  'Location revision to which the latest provider health state applies.';

COMMIT;
