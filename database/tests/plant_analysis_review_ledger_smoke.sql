-- Catalog and policy checks for migration 0056; behavior is covered by API integration.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $human_review_catalog$
BEGIN
  IF to_regclass('tsrfarm.plant_analysis_reviews') IS NULL THEN
    RAISE EXCEPTION 'Human review ledger table is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='plant_analysis_reviews'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'Human review ledger must enforce forced RLS';
  END IF;
  IF NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_reviews','SELECT')
    OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_reviews','INSERT')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_reviews','UPDATE')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_reviews','DELETE')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_reviews','TRUNCATE')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_reviews','REFERENCES')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_reviews','TRIGGER') THEN
    RAISE EXCEPTION 'Human review ledger runtime privileges are not append-only';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='plant_analysis_review_immutable' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Human review immutability trigger is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_reviews'::regclass
      AND conname='plant_analysis_reviews_reviewer_role_check'
  ) THEN
    RAISE EXCEPTION 'Review records must pin reviewer role to agronomist';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_reviews'::regclass
      AND contype='f'
      AND confrelid='tsrfarm.plant_analysis_runs'::regclass
  ) THEN
    RAISE EXCEPTION 'Review ledger must have a tenant-bound analysis run foreign key';
  END IF;
END;
$human_review_catalog$;

ROLLBACK;
\echo 'Plant-analysis human review ledger catalog checks passed.'
