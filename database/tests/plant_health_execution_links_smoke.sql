BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $$
DECLARE
  required_column text;
  required_constraint text;
BEGIN
  FOREACH required_column IN ARRAY ARRAY[
    'care_tasks.plant_health_case_id',
    'treatment_records.plant_health_case_id'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_attribute
      WHERE attrelid=to_regclass('tsrfarm.' || split_part(required_column,'.',1))
        AND attname=split_part(required_column,'.',2)
        AND NOT attisdropped
    ) THEN
      RAISE EXCEPTION 'Missing plant health execution column: %', required_column;
    END IF;
  END LOOP;

  FOREACH required_constraint IN ARRAY ARRAY[
    'care_tasks_plant_health_case_fk',
    'treatment_records_plant_health_case_fk',
    'treatment_records_task_case_consistency_fk'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE connamespace='tsrfarm'::regnamespace
        AND conname=required_constraint
        AND contype='f'
    ) THEN
      RAISE EXCEPTION 'Missing plant health execution foreign key: %', required_constraint;
    END IF;
  END LOOP;
END $$;

ROLLBACK;
