-- Schema and tenant-isolation contract for cultivation lifecycle.
DO $$
BEGIN
  IF to_regclass('tsrfarm.planting_cycle_events') IS NULL THEN
    RAISE EXCEPTION 'planting_cycle_events table is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='observations' AND column_name='request_hash'
  ) THEN
    RAISE EXCEPTION 'observations.request_hash is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='planting_cycle_events' AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'planting_cycle_events RLS must be enabled and forced';
  END IF;
  IF has_table_privilege('app_runtime','planting_cycle_events','UPDATE')
     OR has_table_privilege('app_runtime','planting_cycle_events','DELETE')
     OR has_table_privilege('app_runtime','observations','DELETE')
     OR has_table_privilege('app_runtime','observation_metrics','UPDATE') THEN
    RAISE EXCEPTION 'runtime role has mutation privileges on append-only cultivation records';
  END IF;
END $$;
