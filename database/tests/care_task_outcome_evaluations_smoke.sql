-- Care outcome evaluation must retain exact task/baseline/follow-up provenance.
BEGIN;
SET LOCAL search_path TO tsrfarm;
DO $$
DECLARE outcomes regclass:=to_regclass('tsrfarm.care_task_outcome_evaluations');
DECLARE fk_count integer;
DECLARE index_count integer;
BEGIN
 IF outcomes IS NULL THEN RAISE EXCEPTION 'Care task outcome evaluation table is missing'; END IF;
 IF NOT EXISTS (
   SELECT 1 FROM information_schema.columns
   WHERE table_schema='tsrfarm' AND table_name='care_task_outcome_evaluations'
     AND column_name='metric_comparisons' AND data_type='jsonb'
 ) THEN RAISE EXCEPTION 'Metric comparison snapshot is missing'; END IF;
 SELECT count(*) INTO fk_count FROM pg_constraint
 WHERE conrelid=outcomes AND contype='f'
   AND conname IN (
     'care_task_outcome_evaluations_care_task_id_baseline_observation_id_fkey',
     'care_task_outcome_evaluations_care_task_id_followup_observation_id_fkey'
   );
 IF fk_count<>2 THEN RAISE EXCEPTION 'Baseline and follow-up must be tied to the same care task'; END IF;
 SELECT count(*) INTO index_count FROM pg_indexes
 WHERE schemaname='tsrfarm' AND tablename='care_task_outcome_evaluations'
   AND indexname='idx_care_task_outcomes_task_time';
 IF index_count<>1 THEN RAISE EXCEPTION 'Care task outcome history index is missing'; END IF;
 IF NOT has_table_privilege('app_runtime','tsrfarm.care_task_outcome_evaluations','INSERT')
   OR has_table_privilege('app_runtime','tsrfarm.care_task_outcome_evaluations','UPDATE')
   OR has_table_privilege('app_runtime','tsrfarm.care_task_outcome_evaluations','DELETE')
 THEN RAISE EXCEPTION 'Outcome evaluations must be append-only for runtime'; END IF;
END $$;
ROLLBACK;
