-- Durable, tenant-scoped weather evidence for farm and plot locations.
-- Provider-current conditions and forecasts are external evidence, not field observations.
-- Records are append-only; a new fetch creates a new snapshot/run.
BEGIN;
SET LOCAL search_path TO tsrfarm;

-- Make plot ownership by farm explicit for weather-location composite references.
ALTER TABLE plots
  ADD CONSTRAINT plots_tenant_farm_id_unique UNIQUE (tenant_id, farm_id, id);

CREATE TABLE weather_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  farm_id uuid NOT NULL,
  plot_id uuid,
  location_scope text NOT NULL CHECK (location_scope IN ('farm_center','plot_point_on_surface')),
  latitude numeric(9,6) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  timezone text NOT NULL CHECK (length(trim(timezone)) BETWEEN 1 AND 80),
  source_revision bigint NOT NULL CHECK (source_revision >= 0),
  derivation_method text NOT NULL CHECK (
    derivation_method IN ('farm_coordinates','postgis_point_on_surface','manual_verified')
  ),
  source_geometry_revision bigint CHECK (source_geometry_revision IS NULL OR source_geometry_revision >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, farm_id)
    REFERENCES farms(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, farm_id, plot_id)
    REFERENCES plots(tenant_id, farm_id, id) ON DELETE RESTRICT,
  CHECK (
    (location_scope = 'farm_center' AND plot_id IS NULL
      AND derivation_method IN ('farm_coordinates','manual_verified')
      AND source_geometry_revision IS NULL)
    OR
    (location_scope = 'plot_point_on_surface' AND plot_id IS NOT NULL
      AND derivation_method = 'postgis_point_on_surface'
      AND source_geometry_revision IS NOT NULL)
  )
);

CREATE TABLE weather_observation_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  weather_location_id uuid NOT NULL,
  provider_code text NOT NULL CHECK (provider_code ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  provider_observed_at timestamptz NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  timezone text NOT NULL,
  temperature_c numeric(6,2),
  relative_humidity_pct numeric(5,2) CHECK (relative_humidity_pct BETWEEN 0 AND 100),
  precipitation_mm numeric(8,2) CHECK (precipitation_mm >= 0),
  wind_speed_kmh numeric(7,2) CHECK (wind_speed_kmh >= 0),
  attribution text NOT NULL CHECK (length(trim(attribution)) BETWEEN 1 AND 500),
  payload_hash char(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  normalization_version text NOT NULL CHECK (length(trim(normalization_version)) BETWEEN 1 AND 40),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, weather_location_id, provider_code, provider_observed_at, payload_hash),
  FOREIGN KEY (tenant_id, weather_location_id)
    REFERENCES weather_locations(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE weather_forecast_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  weather_location_id uuid NOT NULL,
  provider_code text NOT NULL CHECK (provider_code ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  provider_model_run_at timestamptz,
  fetched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  timezone text NOT NULL,
  horizon_start timestamptz NOT NULL,
  horizon_end timestamptz NOT NULL,
  attribution text NOT NULL CHECK (length(trim(attribution)) BETWEEN 1 AND 500),
  payload_hash char(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  normalization_version text NOT NULL CHECK (length(trim(normalization_version)) BETWEEN 1 AND 40),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, weather_location_id, provider_code, payload_hash),
  FOREIGN KEY (tenant_id, weather_location_id)
    REFERENCES weather_locations(tenant_id, id) ON DELETE RESTRICT,
  CHECK (horizon_end > horizon_start)
);

CREATE TABLE weather_forecast_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  forecast_run_id uuid NOT NULL,
  period_kind text NOT NULL CHECK (period_kind IN ('hourly','daily')),
  valid_at timestamptz NOT NULL,
  temperature_min_c numeric(6,2),
  temperature_max_c numeric(6,2),
  precipitation_probability_pct numeric(5,2)
    CHECK (precipitation_probability_pct BETWEEN 0 AND 100),
  precipitation_mm numeric(8,2) CHECK (precipitation_mm >= 0),
  relative_humidity_pct numeric(5,2) CHECK (relative_humidity_pct BETWEEN 0 AND 100),
  wind_speed_kmh numeric(7,2) CHECK (wind_speed_kmh >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, forecast_run_id, period_kind, valid_at),
  FOREIGN KEY (tenant_id, forecast_run_id)
    REFERENCES weather_forecast_runs(tenant_id, id) ON DELETE RESTRICT,
  CHECK (
    temperature_min_c IS NULL OR temperature_max_c IS NULL
    OR temperature_max_c >= temperature_min_c
  )
);

ALTER TABLE weather_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE weather_locations FORCE ROW LEVEL SECURITY;
CREATE POLICY weather_locations_tenant_scope ON weather_locations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE weather_observation_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE weather_observation_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY weather_observation_snapshots_tenant_scope ON weather_observation_snapshots
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE weather_forecast_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE weather_forecast_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY weather_forecast_runs_tenant_scope ON weather_forecast_runs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE weather_forecast_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE weather_forecast_periods FORCE ROW LEVEL SECURITY;
CREATE POLICY weather_forecast_periods_tenant_scope ON weather_forecast_periods
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE UNIQUE INDEX idx_weather_locations_farm_revision_unique
  ON weather_locations(tenant_id, farm_id, source_revision)
  WHERE location_scope = 'farm_center';
CREATE UNIQUE INDEX idx_weather_locations_plot_revision_unique
  ON weather_locations(tenant_id, farm_id, plot_id, source_revision)
  WHERE location_scope = 'plot_point_on_surface';
CREATE INDEX idx_weather_locations_farm
  ON weather_locations(tenant_id, farm_id, created_at DESC);
CREATE INDEX idx_weather_locations_plot
  ON weather_locations(tenant_id, farm_id, plot_id, created_at DESC)
  WHERE plot_id IS NOT NULL;
CREATE INDEX idx_weather_observation_latest
  ON weather_observation_snapshots(tenant_id, weather_location_id, provider_code, provider_observed_at DESC);
CREATE INDEX idx_weather_forecast_latest
  ON weather_forecast_runs(tenant_id, weather_location_id, provider_code, fetched_at DESC);
CREATE INDEX idx_weather_forecast_period_valid
  ON weather_forecast_periods(tenant_id, forecast_run_id, valid_at);

GRANT SELECT, INSERT ON weather_locations TO app_runtime;
GRANT SELECT, INSERT ON weather_observation_snapshots TO app_runtime;
GRANT SELECT, INSERT ON weather_forecast_runs TO app_runtime;
GRANT SELECT, INSERT ON weather_forecast_periods TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON weather_locations, weather_observation_snapshots, weather_forecast_runs, weather_forecast_periods
  FROM app_runtime;

COMMENT ON TABLE weather_locations IS
  'Immutable, revisioned canonical farm/plot lookup locations used for weather evidence; plot points must derive from authoritative PostGIS boundaries.';
COMMENT ON TABLE weather_observation_snapshots IS
  'Append-only provider-reported current-condition snapshots; never interchangeable with manual observations or physical IoT sensor measurements.';
COMMENT ON TABLE weather_forecast_runs IS
  'Immutable provider forecast runs with retrieval time, horizon, attribution and payload fingerprint.';
COMMENT ON TABLE weather_forecast_periods IS
  'Normalized hourly/daily periods belonging to one immutable forecast run.';

COMMIT;
