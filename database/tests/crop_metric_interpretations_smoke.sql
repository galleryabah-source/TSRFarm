-- Metric interpretation catalog must fail safe until explicitly reviewed.
BEGIN;
SET LOCAL search_path TO tsrfarm;
DO $$
DECLARE relation_id regclass:=to_regclass('tsrfarm.crop_metric_interpretations');
DECLARE default_mode text;
DECLARE default_review text;
BEGIN
  IF relation_id IS NULL THEN
    RAISE EXCEPTION 'Crop metric interpretation catalog is missing';
  END IF;
  SELECT column_default INTO default_mode
  FROM information_schema.columns
  WHERE table_schema='tsrfarm' AND table_name='crop_metric_interpretations'
    AND column_name='interpretation_mode';
  SELECT column_default INTO default_review
  FROM information_schema.columns
  WHERE table_schema='tsrfarm' AND table_name='crop_metric_interpretations'
    AND column_name='review_status';
  IF default_mode NOT LIKE '%observe_only%' OR default_review NOT LIKE '%unreviewed%' THEN
    RAISE EXCEPTION 'Metric interpretation must default to observe_only and unreviewed';
  END IF;
  IF NOT has_table_privilege('app_runtime','tsrfarm.crop_metric_interpretations','SELECT')
    OR has_table_privilege('app_runtime','tsrfarm.crop_metric_interpretations','INSERT')
    OR has_table_privilege('app_runtime','tsrfarm.crop_metric_interpretations','UPDATE')
    OR has_table_privilege('app_runtime','tsrfarm.crop_metric_interpretations','DELETE')
    OR has_table_privilege('app_runtime','tsrfarm.crop_metric_interpretations','TRUNCATE') THEN
    RAISE EXCEPTION 'Tenant runtime must consume metric interpretations read-only';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid=relation_id AND contype='f'
      AND pg_get_constraintdef(oid) LIKE '%crop_metrics%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid=relation_id AND contype='f'
      AND pg_get_constraintdef(oid) LIKE '%crop_varieties%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid=relation_id AND contype='f'
      AND pg_get_constraintdef(oid) LIKE '%growth_stages%'
  ) THEN
    RAISE EXCEPTION 'Metric interpretation must enforce crop, variety and growth-stage identity';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid=relation_id AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%observe_only%'
  ) THEN
    RAISE EXCEPTION 'Safe default interpretation constraint is missing';
  END IF;
END $$;
ROLLBACK;
