-- TSRFARM
-- Migration: 0057_weather_evidence_persistence
-- Tenant-owned, source-attributed weather evidence. Provider data is not IoT telemetry.
BEGIN;
SET LOCAL search_path TO tsrfarm, public;

-- Make the farm/plot pairing referenceable as one tenant-scoped key.
CREATE UNIQUE INDEX uq_plots_tenant_farm_plot
  ON plots(tenant_id, farm_id, id);

CREATE TABLE weather_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  farm_id uuid NOT NULL,
  plot_id uuid,
  location_code text NOT NULL CHECK (location_code ~ '^[a-z0-9][a-z0-9._-]{1,95}$'),
  latitude numeric(9,6) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  timezone text NOT NULL DEFAULT 'Asia/Jakarta'
    CHECK (length(trim(timezone)) BETWEEN 1 AND 80),
  coordinate_source text NOT NULL
    CHECK (coordinate_source IN ('farm_point', 'plot_centroid', 'manual_override')),
  source_boundary_revision bigint CHECK (
    source_boundary_revision IS NULL OR source_boundary_revision >= 0
  ),
  location_revision bigint NOT NULL DEFAULT 1 CHECK (location_revision >= 1),
  is_active boolean NOT NULL DEFAULT true,
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, location_code),
  FOREIGN KEY (tenant_id, farm_id)
    REFERENCES farms(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, farm_id, plot_id)
    REFERENCES plots(tenant_id, farm_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  CHECK (plot_id IS NOT NULL OR coordinate_source <> 'plot_centroid'),
  CHECK (
    (coordinate_source = 'plot_centroid' AND source_boundary_revision IS NOT NULL)
    OR coordinate_source <> 'plot_centroid'
  )
);
CREATE UNIQUE INDEX uq_weather_locations_farm_default
  ON weather_locations(tenant_id, farm_id)
  WHERE plot_id IS NULL;
CREATE UNIQUE INDEX uq_weather_locations_plot
  ON weather_locations(tenant_id, plot_id)
  WHERE plot_id IS NOT NULL;
CREATE INDEX idx_weather_locations_active
  ON weather_locations(tenant_id, is_active, farm_id);

CREATE TABLE weather_observation_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  provider_code text NOT NULL CHECK (provider_code ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  provider_product text NOT NULL DEFAULT 'current'
    CHECK (provider_product IN ('current', 'historical')),
  provider_observed_at timestamptz NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  provider_timezone text NOT NULL,
  provider_model text,
  temperature_c numeric(7,3),
  relative_humidity_pct numeric(6,3)
    CHECK (relative_humidity_pct IS NULL OR relative_humidity_pct BETWEEN 0 AND 100),
  precipitation_mm numeric(10,3)
    CHECK (precipitation_mm IS NULL OR precipitation_mm >= 0),
  wind_speed_kmh numeric(8,3)
    CHECK (wind_speed_kmh IS NULL OR wind_speed_kmh >= 0),
  wind_direction_deg numeric(7,3)
    CHECK (wind_direction_deg IS NULL OR wind_direction_deg BETWEEN 0 AND 360),
  surface_pressure_hpa numeric(9,3)
    CHECK (surface_pressure_hpa IS NULL OR surface_pressure_hpa > 0),
  cloud_cover_pct numeric(6,3)
    CHECK (cloud_cover_pct IS NULL OR cloud_cover_pct BETWEEN 0 AND 100),
  dew_point_c numeric(7,3),
  payload_sha256 char(64) NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  attribution text NOT NULL CHECK (length(trim(attribution)) BETWEEN 3 AND 500),
  raw_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, location_id, provider_code, provider_product,
          provider_observed_at, payload_sha256),
  FOREIGN KEY (tenant_id, location_id)
    REFERENCES weather_locations(tenant_id, id) ON DELETE RESTRICT,
  CHECK (raw_payload IS NULL OR octet_length(raw_payload::text) <= 65536),
  CHECK (fetched_at >= provider_observed_at - interval '30 days')
);
CREATE INDEX idx_weather_observations_latest
  ON weather_observation_snapshots(
    tenant_id, location_id, provider_code, provider_observed_at DESC, fetched_at DESC
  );

CREATE TABLE weather_forecast_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  provider_code text NOT NULL CHECK (provider_code ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  provider_model text,
  provider_run_at timestamptz NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  forecast_timezone text NOT NULL,
  forecast_horizon_start timestamptz NOT NULL,
  forecast_horizon_end timestamptz NOT NULL,
  payload_sha256 char(64) NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  attribution text NOT NULL CHECK (length(trim(attribution)) BETWEEN 3 AND 500),
  raw_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, location_id, provider_code, provider_run_at, payload_sha256),
  FOREIGN KEY (tenant_id, location_id)
    REFERENCES weather_locations(tenant_id, id) ON DELETE RESTRICT,
  CHECK (forecast_horizon_end > forecast_horizon_start),
  CHECK (forecast_horizon_end - forecast_horizon_start <= interval '32 days'),
  CHECK (raw_payload IS NULL OR octet_length(raw_payload::text) <= 262144)
);
CREATE INDEX idx_weather_forecast_runs_latest
  ON weather_forecast_runs(tenant_id, location_id, provider_code, provider_run_at DESC);

CREATE TABLE weather_forecast_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  forecast_run_id uuid NOT NULL,
  period_kind text NOT NULL CHECK (period_kind IN ('hourly', 'daily')),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  temperature_min_c numeric(7,3),
  temperature_max_c numeric(7,3),
  relative_humidity_pct numeric(6,3)
    CHECK (relative_humidity_pct IS NULL OR relative_humidity_pct BETWEEN 0 AND 100),
  precipitation_mm numeric(10,3)
    CHECK (precipitation_mm IS NULL OR precipitation_mm >= 0),
  precipitation_probability_pct numeric(6,3)
    CHECK (precipitation_probability_pct IS NULL OR precipitation_probability_pct BETWEEN 0 AND 100),
  wind_speed_kmh numeric(8,3)
    CHECK (wind_speed_kmh IS NULL OR wind_speed_kmh >= 0),
  wind_direction_deg numeric(7,3)
    CHECK (wind_direction_deg IS NULL OR wind_direction_deg BETWEEN 0 AND 360),
  cloud_cover_pct numeric(6,3)
    CHECK (cloud_cover_pct IS NULL OR cloud_cover_pct BETWEEN 0 AND 100),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, forecast_run_id, period_kind, valid_from),
  FOREIGN KEY (tenant_id, forecast_run_id)
    REFERENCES weather_forecast_runs(tenant_id, id) ON DELETE RESTRICT,
  CHECK (valid_until > valid_from),
  CHECK (
    temperature_min_c IS NULL OR temperature_max_c IS NULL
    OR temperature_min_c <= temperature_max_c
  )
);
CREATE INDEX idx_weather_forecast_periods_valid
  ON weather_forecast_periods(tenant_id, forecast_run_id, valid_from);

CREATE TABLE weather_ingestion_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  provider_code text NOT NULL CHECK (provider_code ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  requested_product text NOT NULL CHECK (requested_product IN ('current', 'forecast', 'all')),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 8 AND 200),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  started_at timestamptz,
  completed_at timestamptz,
  next_attempt_at timestamptz,
  last_error_code text,
  last_error_summary text CHECK (
    last_error_summary IS NULL OR length(last_error_summary) <= 1000
  ),
  observation_snapshot_id uuid,
  forecast_run_id uuid,
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, location_id, provider_code, idempotency_key),
  FOREIGN KEY (tenant_id, location_id)
    REFERENCES weather_locations(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, observation_snapshot_id)
    REFERENCES weather_observation_snapshots(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, forecast_run_id)
    REFERENCES weather_forecast_runs(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  CHECK (
    (status = 'queued' AND started_at IS NULL AND completed_at IS NULL)
    OR (status = 'running' AND started_at IS NOT NULL AND completed_at IS NULL)
    OR (
      status IN ('succeeded', 'partial', 'failed', 'cancelled')
      AND started_at IS NOT NULL AND completed_at IS NOT NULL
    )
  ),
  CHECK (
    status NOT IN ('succeeded', 'partial')
    OR observation_snapshot_id IS NOT NULL OR forecast_run_id IS NOT NULL
  ),
  CHECK (status = 'queued' OR attempt_count > 0)
);
CREATE INDEX idx_weather_ingestion_runs_retry
  ON weather_ingestion_runs(status, next_attempt_at, created_at)
  WHERE status IN ('queued', 'failed', 'partial');
CREATE INDEX idx_weather_ingestion_runs_location
  ON weather_ingestion_runs(tenant_id, location_id, created_at DESC);

CREATE TABLE weather_provider_status (
  tenant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  provider_code text NOT NULL CHECK (provider_code ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  state text NOT NULL DEFAULT 'unknown'
    CHECK (state IN ('unknown', 'healthy', 'degraded', 'unavailable')),
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  next_attempt_at timestamptz,
  last_error_code text,
  last_error_summary text CHECK (
    last_error_summary IS NULL OR length(last_error_summary) <= 1000
  ),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, location_id, provider_code),
  FOREIGN KEY (tenant_id, location_id)
    REFERENCES weather_locations(tenant_id, id) ON DELETE RESTRICT,
  CHECK (last_success_at IS NULL OR last_attempt_at IS NULL OR last_success_at <= last_attempt_at),
  CHECK (state <> 'healthy' OR last_success_at IS NOT NULL)
);
CREATE INDEX idx_weather_provider_status_health
  ON weather_provider_status(tenant_id, state, updated_at DESC);

-- All weather records are tenant-owned and fail closed without transaction context.
DO $weather_rls$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'weather_locations', 'weather_observation_snapshots',
    'weather_forecast_runs', 'weather_forecast_periods',
    'weather_ingestion_runs', 'weather_provider_status'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      table_name || '_tenant_scope', table_name
    );
  END LOOP;
END;
$weather_rls$;

GRANT SELECT, INSERT, UPDATE ON weather_locations TO app_runtime;
GRANT SELECT, INSERT ON weather_observation_snapshots TO app_runtime;
GRANT SELECT, INSERT ON weather_forecast_runs TO app_runtime;
GRANT SELECT, INSERT ON weather_forecast_periods TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON weather_ingestion_runs TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON weather_provider_status TO app_runtime;

REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON weather_locations, weather_observation_snapshots, weather_forecast_runs,
     weather_forecast_periods, weather_ingestion_runs, weather_provider_status
  FROM app_runtime;

COMMENT ON TABLE weather_observation_snapshots IS
  'Append-only provider-supplied current/historical weather evidence. Never use for physical IoT sensor readings or manual field observations.';
COMMENT ON TABLE weather_forecast_runs IS
  'Immutable provider forecast retrieval run; forecast values are point/location context and must not be interpreted as spatial rasters.';
COMMENT ON TABLE weather_forecast_periods IS
  'Immutable normalized forecast periods linked to one provider run and valid-time interval.';
COMMENT ON TABLE weather_locations IS
  'Tenant-owned weather query location derived from a farm point, plot centroid or explicitly recorded manual override.';
COMMENT ON TABLE weather_ingestion_runs IS
  'Durable idempotent weather adapter execution record; worker leasing/outbox dispatch is implemented separately.';
COMMENT ON TABLE weather_provider_status IS
  'Mutable per-tenant location/provider health and retry state; never replaces immutable weather evidence.';

COMMIT;
