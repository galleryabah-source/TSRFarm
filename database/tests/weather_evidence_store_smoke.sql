-- Catalog and contract checks for the durable weather evidence store.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO tsrfarm, public;

DO $weather_store_contract$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'weather_locations',
    'weather_observation_snapshots',
    'weather_forecast_runs',
    'weather_forecast_periods'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='tsrfarm' AND c.relname=table_name
        AND c.relkind IN ('r','p') AND c.relrowsecurity AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'Weather table missing forced RLS: %', table_name;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies p
      WHERE p.schemaname='tsrfarm' AND p.tablename=table_name
        AND p.permissive='PERMISSIVE'
        AND position('app.tenant_id' IN concat_ws(' ',p.qual,p.with_check)) > 0
    ) THEN
      RAISE EXCEPTION 'Weather table missing tenant-scoped permissive policy: %', table_name;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.weather_locations'::regclass
      AND conname='weather_locations_tenant_id_farm_id_plot_id_fkey'
  ) THEN
    RAISE EXCEPTION 'Weather location must bind plot and farm to the same tenant';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.weather_forecast_periods'::regclass
      AND contype='f'
      AND conkey = ARRAY[
        (SELECT attnum FROM pg_attribute WHERE attrelid='tsrfarm.weather_forecast_periods'::regclass AND attname='tenant_id'),
        (SELECT attnum FROM pg_attribute WHERE attrelid='tsrfarm.weather_forecast_periods'::regclass AND attname='forecast_run_id')
      ]::smallint[]
  ) THEN
    RAISE EXCEPTION 'Forecast periods must reference forecast runs with tenant identity';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class idx ON idx.oid=i.indexrelid
    WHERE i.indrelid='tsrfarm.weather_locations'::regclass
      AND idx.relname='idx_weather_locations_farm_revision_unique'
      AND i.indisunique AND i.indisvalid
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class idx ON idx.oid=i.indexrelid
    WHERE i.indrelid='tsrfarm.weather_locations'::regclass
      AND idx.relname='idx_weather_locations_plot_revision_unique'
      AND i.indisunique AND i.indisvalid
  ) THEN
    RAISE EXCEPTION 'Weather location revision idempotency indexes are missing or invalid';
  END IF;

  IF has_table_privilege('app_runtime','tsrfarm.weather_forecast_runs','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.weather_forecast_runs','DELETE') THEN
    RAISE EXCEPTION 'Runtime role must not mutate immutable weather forecast runs';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.weather_forecast_runs','SELECT')
     OR NOT has_table_privilege('app_runtime','tsrfarm.weather_forecast_runs','INSERT') THEN
    RAISE EXCEPTION 'Runtime role requires read/append access to forecast runs';
  END IF;
END;
$weather_store_contract$;

ROLLBACK;
