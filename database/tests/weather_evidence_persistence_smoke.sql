\set ON_ERROR_STOP on
BEGIN;

DO $weather_schema$
DECLARE
  required_tables text[] := ARRAY[
    'weather_locations', 'weather_observation_snapshots', 'weather_forecast_runs',
    'weather_forecast_periods', 'weather_ingestion_runs', 'weather_provider_status'
  ];
  missing text[];
  table_name text;
BEGIN
  SELECT array_agg(name)
  INTO missing
  FROM unnest(required_tables) AS name
  WHERE to_regclass('tsrfarm.' || name) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Missing weather persistence tables: %', missing;
  END IF;

  FOREACH table_name IN ARRAY required_tables LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='tsrfarm' AND c.relname=table_name
        AND c.relrowsecurity AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'Weather table % must enable and force RLS', table_name;
    END IF;
  END LOOP;

  IF has_table_privilege('app_runtime','tsrfarm.weather_observation_snapshots','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.weather_observation_snapshots','DELETE')
     OR has_table_privilege('app_runtime','tsrfarm.weather_forecast_runs','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.weather_forecast_periods','DELETE') THEN
    RAISE EXCEPTION 'Immutable weather evidence must not be mutable or hard-deletable by runtime';
  END IF;
END;
$weather_schema$;

INSERT INTO tenants(id,name,slug) VALUES
 ('71000000-0000-4000-8000-000000000001','Weather Alpha','weather-alpha'),
 ('72000000-0000-4000-8000-000000000002','Weather Beta','weather-beta');

INSERT INTO app_users(id,auth_issuer,auth_subject,email) VALUES
 ('71000000-0000-4000-8000-000000000011','https://issuer.weather.test','weather-alpha','weather-alpha@example.test'),
 ('72000000-0000-4000-8000-000000000022','https://issuer.weather.test','weather-beta','weather-beta@example.test');

INSERT INTO tenant_memberships(id,tenant_id,user_id,role,status) VALUES
 ('71000000-0000-4000-8000-000000000111','71000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000011','owner','active'),
 ('72000000-0000-4000-8000-000000000222','72000000-0000-4000-8000-000000000002','72000000-0000-4000-8000-000000000022','owner','active');

INSERT INTO farms(id,tenant_id,name,latitude,longitude,timezone) VALUES
 ('71000000-0000-4000-8000-000000000101','71000000-0000-4000-8000-000000000001','Weather Alpha Farm',-6.712345,107.112345,'Asia/Jakarta'),
 ('71000000-0000-4000-8000-000000000102','71000000-0000-4000-8000-000000000001','Weather Alpha Farm Two',-6.722345,107.122345,'Asia/Jakarta'),
 ('72000000-0000-4000-8000-000000000202','72000000-0000-4000-8000-000000000002','Weather Beta Farm',-6.812345,107.212345,'Asia/Jakarta');

INSERT INTO plots(id,tenant_id,farm_id,name) VALUES
 ('71000000-0000-4000-8000-000000000401','71000000-0000-4000-8000-000000000001',
  '71000000-0000-4000-8000-000000000102','Alpha Farm Two Plot');

INSERT INTO weather_locations(
 id,tenant_id,farm_id,location_code,latitude,longitude,timezone,
 coordinate_source,created_by_membership_id
) VALUES
 ('71000000-0000-4000-8000-000000000301','71000000-0000-4000-8000-000000000001',
  '71000000-0000-4000-8000-000000000101','farm-default',-6.712345,107.112345,
  'Asia/Jakarta','farm_point','71000000-0000-4000-8000-000000000111'),
 ('72000000-0000-4000-8000-000000000302','72000000-0000-4000-8000-000000000002',
  '72000000-0000-4000-8000-000000000202','farm-default',-6.812345,107.212345,
  'Asia/Jakarta','farm_point','72000000-0000-4000-8000-000000000222');

INSERT INTO weather_observation_snapshots(
 tenant_id,location_id,location_revision,latitude,longitude,
 provider_code,provider_product,provider_observed_at,fetched_at,
 provider_timezone,temperature_c,relative_humidity_pct,
 precipitation_mm,wind_speed_kmh,payload_sha256,attribution
) VALUES (
 '71000000-0000-4000-8000-000000000001',
 '71000000-0000-4000-8000-000000000301',1,-6.712345,107.112345,
 'open-meteo','current','2026-12-28T00:00:00Z','2026-12-28T00:02:00Z',
 'Asia/Jakarta',27.5,81,0,4.2,repeat('a',64),
 'Weather data by Open-Meteo (https://open-meteo.com/)'
);

INSERT INTO weather_forecast_runs(
 tenant_id,location_id,location_revision,latitude,longitude,
 provider_code,provider_run_at,fetched_at,forecast_timezone,
 forecast_horizon_start,forecast_horizon_end,payload_sha256,attribution
) VALUES (
 '71000000-0000-4000-8000-000000000001',
 '71000000-0000-4000-8000-000000000301',1,-6.712345,107.112345,
 'open-meteo','2026-12-28T00:00:00Z','2026-12-28T00:02:00Z','Asia/Jakarta',
 '2026-12-28T00:00:00Z','2026-12-31T00:00:00Z',repeat('b',64),
 'Weather data by Open-Meteo (https://open-meteo.com/)'
);

INSERT INTO weather_forecast_periods(
 tenant_id,forecast_run_id,period_kind,valid_from,valid_until,
 temperature_min_c,temperature_max_c,precipitation_mm,precipitation_probability_pct
)
SELECT '71000000-0000-4000-8000-000000000001',id,'daily',
 '2026-12-28T00:00:00Z','2026-12-29T00:00:00Z',23,30,1,40
FROM weather_forecast_runs
WHERE tenant_id='71000000-0000-4000-8000-000000000001';

INSERT INTO weather_ingestion_runs(
 tenant_id,location_id,location_revision,latitude,longitude,
 provider_code,requested_product,status,attempt_count,idempotency_key,
 request_hash,started_at,completed_at,observation_snapshot_id,
 created_by_membership_id
) VALUES (
 '71000000-0000-4000-8000-000000000001',
 '71000000-0000-4000-8000-000000000301',1,-6.712345,107.112345,
 'open-meteo','current','succeeded',1,'weather-ci-current-0001',repeat('c',64),
 '2026-12-28T00:01:00Z','2026-12-28T00:02:00Z',
 (SELECT id FROM weather_observation_snapshots WHERE payload_sha256=repeat('a',64)),
 '71000000-0000-4000-8000-000000000111'
);

INSERT INTO weather_provider_status(
 tenant_id,location_id,provider_code,location_revision,latitude,longitude,
 state,last_attempt_at,last_success_at
) VALUES (
 '71000000-0000-4000-8000-000000000001',
 '71000000-0000-4000-8000-000000000301',
 'open-meteo',1,-6.712345,107.112345,
 'healthy','2026-12-28T00:02:00Z','2026-12-28T00:02:00Z'
);

-- A tenant cannot bind a location to another tenant's farm or to a plot
-- that belongs to a different farm inside the same tenant.
DO $weather_composite_fk$
BEGIN
  BEGIN
    INSERT INTO weather_locations(
      tenant_id,farm_id,location_code,latitude,longitude,timezone,
      coordinate_source,created_by_membership_id
    ) VALUES (
      '71000000-0000-4000-8000-000000000001',
      '72000000-0000-4000-8000-000000000202',
      'foreign-farm',-6.8,107.2,'Asia/Jakarta','farm_point',
      '71000000-0000-4000-8000-000000000111'
    );
    RAISE EXCEPTION 'Cross-tenant farm reference unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weather_locations(
      tenant_id,farm_id,plot_id,location_code,latitude,longitude,timezone,
      coordinate_source,source_boundary_revision,created_by_membership_id
    ) VALUES (
      '71000000-0000-4000-8000-000000000001',
      '71000000-0000-4000-8000-000000000101',
      '71000000-0000-4000-8000-000000000401',
      'wrong-farm-plot',-6.72,107.12,'Asia/Jakarta','plot_centroid',0,
      '71000000-0000-4000-8000-000000000111'
    );
    RAISE EXCEPTION 'Plot from another farm in the same tenant unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END;
$weather_composite_fk$;

-- Location edits create a new revision; existing provider evidence must retain
-- the original coordinates and revision instead of being silently relabelled.
UPDATE weather_locations
SET latitude=-6.722345, longitude=107.122345, location_revision=2
WHERE tenant_id='71000000-0000-4000-8000-000000000001'
  AND id='71000000-0000-4000-8000-000000000301';

DO $weather_coordinate_snapshot$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM weather_observation_snapshots
    WHERE tenant_id='71000000-0000-4000-8000-000000000001'
      AND location_id='71000000-0000-4000-8000-000000000301'
      AND location_revision=1 AND latitude=-6.712345 AND longitude=107.112345
  ) THEN
    RAISE EXCEPTION 'Weather observation lost its original coordinate provenance';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM weather_forecast_runs
    WHERE tenant_id='71000000-0000-4000-8000-000000000001'
      AND location_id='71000000-0000-4000-8000-000000000301'
      AND location_revision=1 AND latitude=-6.712345 AND longitude=107.112345
  ) THEN
    RAISE EXCEPTION 'Weather forecast lost its original coordinate provenance';
  END IF;
END;
$weather_coordinate_snapshot$;

-- Runtime can see only Alpha weather rows, and cannot mutate append-only evidence.
SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','71000000-0000-4000-8000-000000000001',true);
DO $weather_runtime$
DECLARE visible_locations integer; visible_snapshots integer; visible_forecasts integer;
BEGIN
  SELECT count(*) INTO visible_locations FROM weather_locations;
  SELECT count(*) INTO visible_snapshots FROM weather_observation_snapshots;
  SELECT count(*) INTO visible_forecasts FROM weather_forecast_runs;
  IF visible_locations <> 1 OR visible_snapshots <> 1 OR visible_forecasts <> 1 THEN
    RAISE EXCEPTION 'Weather tenant isolation failed: locations %, snapshots %, forecasts %',
      visible_locations, visible_snapshots, visible_forecasts;
  END IF;

  BEGIN
    INSERT INTO weather_locations(
      tenant_id,farm_id,location_code,latitude,longitude,timezone,
      coordinate_source,created_by_membership_id
    ) VALUES (
      '72000000-0000-4000-8000-000000000002',
      '72000000-0000-4000-8000-000000000202',
      'cross-tenant-write',-6.8,107.2,'Asia/Jakarta','farm_point',
      '72000000-0000-4000-8000-000000000222'
    );
    RAISE EXCEPTION 'Cross-tenant weather insert unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE weather_observation_snapshots SET temperature_c=99
    WHERE payload_sha256=repeat('a',64);
    RAISE EXCEPTION 'Append-only weather snapshot UPDATE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    DELETE FROM weather_forecast_runs WHERE payload_sha256=repeat('b',64);
    RAISE EXCEPTION 'Weather forecast DELETE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  UPDATE weather_provider_status SET state='degraded', consecutive_failures=1
  WHERE provider_code='open-meteo';
END;
$weather_runtime$;

-- The dedicated worker runtime is tenant-scoped and cannot read farm,
-- membership, or queue control-plane tables directly.
RESET ROLE;
SET LOCAL ROLE weather_ingestion_runtime;
SELECT set_config('app.tenant_id','71000000-0000-4000-8000-000000000001',true);
DO $weather_worker_runtime$
DECLARE visible_locations integer;
BEGIN
  SELECT count(*) INTO visible_locations FROM weather_locations;
  IF visible_locations <> 1 THEN
    RAISE EXCEPTION 'Weather worker RLS scope expected one Alpha location, got %', visible_locations;
  END IF;
  BEGIN
    PERFORM count(*) FROM farms;
    RAISE EXCEPTION 'Weather worker unexpectedly read farm operational data';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$weather_worker_runtime$;
RESET ROLE;

ROLLBACK;
\echo 'Weather persistence schema, provenance, tenant RLS and immutable evidence checks passed.'
