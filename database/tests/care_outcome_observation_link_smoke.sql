-- Care outcome linkage contract: task provenance is cycle- and tenant-safe.
BEGIN;
SET LOCAL search_path TO tsrfarm;
DO $$
DECLARE obs regclass:=to_regclass('tsrfarm.observations');
DECLARE fk_count integer;
DECLARE index_count integer;
BEGIN
 IF obs IS NULL OR NOT EXISTS (
   SELECT 1 FROM information_schema.columns
   WHERE table_schema='tsrfarm' AND table_name='observations'
     AND column_name='source_care_task_id' AND data_type='uuid'
 ) THEN RAISE EXCEPTION 'Observation care-task provenance column is missing'; END IF;

 SELECT count(*) INTO fk_count
 FROM pg_constraint
 WHERE conrelid=obs AND conname='observations_source_care_task_same_cycle_fk'
   AND contype='f'
   AND pg_get_constraintdef(oid) LIKE '%care_tasks%';
 IF fk_count<>1 THEN RAISE EXCEPTION 'Observation source care task must use a composite same-cycle foreign key'; END IF;

 SELECT count(*) INTO index_count
 FROM pg_indexes
 WHERE schemaname='tsrfarm' AND tablename='observations'
   AND indexname='idx_observations_source_care_task';
 IF index_count<>1 THEN RAISE EXCEPTION 'Observation source care task index is missing'; END IF;

 IF NOT has_table_privilege('app_runtime','tsrfarm.observations','INSERT')
 THEN RAISE EXCEPTION 'Runtime must retain observation insert capability'; END IF;
END $$;
ROLLBACK;
