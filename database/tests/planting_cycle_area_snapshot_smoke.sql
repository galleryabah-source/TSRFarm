-- Verify the planting-time area snapshot contract and immutability guard.
DO $$
DECLARE
  snapshot_trigger_enabled boolean;
  pair_check_exists boolean;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='planting_cycles'
      AND column_name='plot_area_value_snapshot' AND data_type='numeric'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='planting_cycles'
      AND column_name='plot_area_unit_snapshot' AND data_type='text'
  ) THEN
    RAISE EXCEPTION 'Planting-cycle area snapshot columns are missing';
  END IF;

  SELECT t.tgenabled <> 'D' INTO snapshot_trigger_enabled
  FROM pg_trigger t
  JOIN pg_class c ON c.oid=t.tgrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='tsrfarm' AND c.relname='planting_cycles'
    AND t.tgname='planting_cycles_area_snapshot_immutable'
    AND NOT t.tgisinternal;
  IF snapshot_trigger_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Planting-cycle area snapshot immutability trigger is missing or disabled';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.planting_cycles'::regclass
      AND conname='planting_cycles_area_snapshot_pair_check'
  ) INTO pair_check_exists;
  IF NOT pair_check_exists THEN
    RAISE EXCEPTION 'Planting-cycle area snapshot pair constraint is missing';
  END IF;

  IF NOT (SELECT relrowsecurity AND relforcerowsecurity
    FROM pg_class WHERE oid='tsrfarm.planting_cycles'::regclass) THEN
    RAISE EXCEPTION 'Planting cycles must retain forced tenant RLS';
  END IF;
END
$$;
