DO $plant_analysis_a9_evidence_provenance_smoke$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND attname='baseline_observed_at' AND attnotnull AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND attname='followup_observed_at' AND attnotnull AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND attname='evidence_hash' AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND attname='evidence_schema_version' AND attnotnull AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'A9 canonical evidence provenance columns are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND tgname='plant_analysis_advisory_followup_evidence_provenance_guard'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'A9 canonical evidence provenance guard is missing';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','SELECT')
     OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','DELETE') THEN
    RAISE EXCEPTION 'A9 provenance must preserve append-only runtime grants';
  END IF;
END;
$plant_analysis_a9_evidence_provenance_smoke$;
