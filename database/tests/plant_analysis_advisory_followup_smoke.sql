DO $plant_analysis_advisory_followup_smoke$
BEGIN
  IF to_regclass('tsrfarm.plant_analysis_advisory_followup_evaluations') IS NULL THEN
    RAISE EXCEPTION 'A7 follow-up evaluation ledger is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.observations'::regclass
      AND attname='source_plant_analysis_advisory_id' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'A7 observation advisory lineage column is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='plant_analysis_advisory_followup_evaluations'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'A7 follow-up ledger must FORCE tenant RLS';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.observations'::regclass
      AND tgname='observations_advisory_followup_link_guard' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND tgname='plant_analysis_advisory_followup_evaluation_immutable' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'A7 immutable lineage/evaluation triggers are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND contype='f' AND pg_get_constraintdef(oid) LIKE '%source_plant_analysis_advisory_id%'
  ) THEN
    RAISE EXCEPTION 'A7 follow-up must reference an observation linked to the exact advisory';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND contype='c' AND pg_get_constraintdef(oid) LIKE '%improved%'
  ) THEN
    RAISE EXCEPTION 'A7 outcome vocabulary must remain constrained';
  END IF;

  IF to_regclass('tsrfarm.plant_analysis_advisory_followup_links') IS NULL THEN
    RAISE EXCEPTION 'A7 idempotent follow-up link ledger is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='plant_analysis_advisory_followup_links'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'A7 follow-up link ledger must FORCE tenant RLS';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.plant_analysis_advisory_followup_links'::regclass
      AND tgname='plant_analysis_advisory_followup_link_immutable' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND tgname='plant_analysis_advisory_followup_evaluation_link_guard' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'A7 link/evaluation consistency triggers are missing';
  END IF;

  IF NOT has_column_privilege('app_runtime','tsrfarm.observations','source_plant_analysis_advisory_id','UPDATE') THEN
    RAISE EXCEPTION 'A7 runtime must have only the narrow advisory-lineage observation update capability';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_links','SELECT')
     OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_links','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_links','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_links','DELETE') THEN
    RAISE EXCEPTION 'A7 follow-up link runtime must have SELECT/INSERT only';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','SELECT')
     OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','DELETE') THEN
    RAISE EXCEPTION 'A7 runtime must have SELECT/INSERT only';
  END IF;
END;
$plant_analysis_advisory_followup_smoke$;
