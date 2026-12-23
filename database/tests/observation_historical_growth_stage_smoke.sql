-- Historical growth-stage snapshot schema and integrity checks.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $$
DECLARE
  observation_relation regclass := to_regclass('tsrfarm.observations');
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='observations' AND column_name='growth_stage_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='observations' AND column_name='crop_id'
  ) THEN
    RAISE EXCEPTION 'Observation historical crop/stage snapshot columns are missing';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='observations'
      AND column_name='crop_id' AND is_nullable<>'NO'
  ) THEN
    RAISE EXCEPTION 'Observation crop identity must be NOT NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid=observation_relation AND conname='observations_growth_stage_crop_fk'
      AND contype='f'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid=observation_relation AND conname='observations_tenant_cycle_crop_fk'
      AND contype='f'
  ) THEN
    RAISE EXCEPTION 'Observation crop/stage composite foreign keys are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='tsrfarm' AND indexname='idx_observations_tenant_cycle_time_id'
  ) THEN
    RAISE EXCEPTION 'Stable observation timeline index is missing';
  END IF;

  IF has_table_privilege('app_runtime','tsrfarm.observations','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.observations','DELETE') THEN
    RAISE EXCEPTION 'Historical observation snapshots must remain append-only';
  END IF;
END $$;

ROLLBACK;
