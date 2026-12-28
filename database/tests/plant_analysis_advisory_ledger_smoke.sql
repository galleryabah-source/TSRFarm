-- Catalog and privilege checks for migration 0057 A6 advisory ledger.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $advisory_ledger_catalog$
BEGIN
  IF to_regclass('tsrfarm.plant_analysis_advisories') IS NULL
     OR to_regclass('tsrfarm.plant_analysis_advisory_events') IS NULL THEN
    RAISE EXCEPTION 'A6 advisory ledger tables are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='plant_analysis_advisories'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='plant_analysis_advisory_events'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'A6 advisory tables must enforce forced RLS';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisories','SELECT')
     OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisories','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisories','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisories','DELETE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisories','TRUNCATE')
     OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_events','SELECT')
     OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_events','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_events','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_events','DELETE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_events','TRUNCATE') THEN
    RAISE EXCEPTION 'A6 runtime privileges must be append-only';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='plant_analysis_advisory_immutable' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='plant_analysis_advisory_event_immutable' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'A6 immutability triggers are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_advisories'::regclass
      AND contype='f' AND confrelid='tsrfarm.plant_analysis_reviews'::regclass
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_advisories'::regclass
      AND contype='f' AND confrelid='tsrfarm.plant_analysis_runs'::regclass
  ) THEN
    RAISE EXCEPTION 'A6 advisory ledger must bind tenant-scoped A3 run and A4 review';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_advisories'::regclass
      AND conname='plant_analysis_advisories_risk_class_check'
  ) THEN
    RAISE EXCEPTION 'A6 risk class must be constrained to the enabled allowlist';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisories'::regclass
      AND attname='review_sha256' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'A6 advisory must bind the exact A4 review hash';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_advisory_events'::regclass
      AND contype='u'
      AND conkey=ARRAY[
        (SELECT attnum FROM pg_attribute
         WHERE attrelid='tsrfarm.plant_analysis_advisory_events'::regclass AND attname='tenant_id'),
        (SELECT attnum FROM pg_attribute
         WHERE attrelid='tsrfarm.plant_analysis_advisory_events'::regclass AND attname='advisory_id'),
        (SELECT attnum FROM pg_attribute
         WHERE attrelid='tsrfarm.plant_analysis_advisory_events'::regclass AND attname='event_type')
      ]::smallint[]
  ) THEN
    RAISE EXCEPTION 'A6 event type must be unique per advisory';
  END IF;
END;
$advisory_ledger_catalog$;

ROLLBACK;
\echo 'Plant-analysis A6 advisory ledger catalog checks passed.'
