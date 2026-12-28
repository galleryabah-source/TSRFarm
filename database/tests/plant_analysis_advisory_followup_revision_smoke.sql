DO $plant_analysis_a8_revision_smoke$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND attname='revision_no' AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND attname='supersedes_evaluation_id' AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND attname='revision_reason' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'A8 revision chain columns are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND conname='plant_analysis_advisory_followup_evaluations_revision_unique'
      AND contype='u'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND conname='plant_analysis_advisory_followup_evaluations_supersedes_fk'
      AND contype='f'
  ) THEN
    RAISE EXCEPTION 'A8 revision uniqueness or same-evaluation lineage FK is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND tgname='plant_analysis_advisory_followup_evaluation_revision_guard'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'A8 append-only revision guard is missing';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','SELECT')
     OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','DELETE') THEN
    RAISE EXCEPTION 'A8 evaluation revisions must retain append-only runtime grants';
  END IF;
END;
$plant_analysis_a8_revision_smoke$;
