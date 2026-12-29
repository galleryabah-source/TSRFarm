-- TSRFARM migration 0071: durable, tenant-scoped farm weather snapshots.
-- This migration establishes storage only; provider ingestion is wired separately.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE farm_weather_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  farm_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('open-meteo','manual')),
  provider_request_id text
    CHECK (provider_request_id IS NULL OR length(trim(provider_request_id)) BETWEEN 1 AND 200),
  ingestion_key char(64) NOT NULL
    CHECK (ingestion_key ~ '^[0-9a-f]{64}$'),
  snapshot_status text NOT NULL DEFAULT 'available'
    CHECK (snapshot_status IN ('available','manual')),
  fetched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  observed_at timestamptz,
  forecast_generated_at timestamptz,
  latitude numeric(9,6) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  timezone text NOT NULL CHECK (length(trim(timezone)) BETWEEN 1 AND 80),
  resolution_m integer CHECK (resolution_m IS NULL OR resolution_m BETWEEN 1 AND 1000000),
  current_conditions jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(current_conditions)='object'
      AND octet_length(current_conditions::text) <= 32768),
  forecast_daily jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(forecast_daily)='array'
      AND octet_length(forecast_daily::text) <= 131072),
  raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(raw_payload)='object'
      AND octet_length(raw_payload::text) <= 262144),
  payload_sha256 char(64) NOT NULL
    CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  source_uri text,
  payload_schema_version text NOT NULL DEFAULT 'farm-weather-snapshot-v1'
    CHECK (payload_schema_version='farm-weather-snapshot-v1'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,farm_id,provider,ingestion_key),
  FOREIGN KEY (tenant_id,farm_id)
    REFERENCES farms(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    (provider='manual' AND snapshot_status='manual')
    OR
    (provider<>'manual' AND snapshot_status='available')
  ),
  CHECK (provider<>'open-meteo' OR source_uri IS NOT NULL)
);

CREATE INDEX idx_farm_weather_snapshots_latest
  ON farm_weather_snapshots(tenant_id,farm_id,fetched_at DESC,id DESC);
CREATE INDEX idx_farm_weather_snapshots_observed
  ON farm_weather_snapshots(tenant_id,farm_id,observed_at DESC)
  WHERE observed_at IS NOT NULL;

ALTER TABLE farm_weather_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE farm_weather_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY farm_weather_snapshots_tenant_scope
  ON farm_weather_snapshots
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

-- Weather evidence is append-only. New provider observations create new rows;
-- last-known-good reads select the latest acceptable snapshot.
CREATE FUNCTION guard_farm_weather_snapshot_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'farm weather snapshots are immutable'
      USING ERRCODE='55000';
  END IF;
  IF NEW.provider='open-meteo' AND (
       NEW.raw_payload='{}'::jsonb
       OR NEW.source_uri IS DISTINCT FROM 'https://api.open-meteo.com/v1/forecast'
     ) THEN
    RAISE EXCEPTION 'provider weather snapshot provenance is incomplete'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER farm_weather_snapshot_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON farm_weather_snapshots
  FOR EACH ROW EXECUTE FUNCTION guard_farm_weather_snapshot_immutability();

REVOKE ALL ON FUNCTION guard_farm_weather_snapshot_immutability() FROM PUBLIC;
GRANT SELECT,INSERT ON farm_weather_snapshots TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER
  ON farm_weather_snapshots FROM app_runtime;
REVOKE ALL ON farm_weather_snapshots FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
