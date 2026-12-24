-- Test-only crop stage and metric used by cultivation API integration tests.
INSERT INTO growth_stages (id,crop_id,code,name,sequence_no,description)
SELECT '30000000-0000-4000-8000-000000000001', id, 'ci-stage-active', 'CI Active Stage', 1, 'CI-only fixture'
FROM crops WHERE code='rice'
ON CONFLICT (id) DO NOTHING;

-- Deliberately belongs to a different crop than the rice cycle in the API test.
INSERT INTO crop_metrics (id,crop_id,code,name,value_type,canonical_unit,description)
SELECT '30000000-0000-4000-8000-000000000003', id, 'ci-maize-height', 'CI Maize Height', 'number', 'cm', 'CI-only cross-crop rejection fixture'
FROM crops WHERE code='maize'
ON CONFLICT (id) DO NOTHING;

INSERT INTO crop_metrics (id,crop_id,code,name,value_type,canonical_unit,description)
SELECT '30000000-0000-4000-8000-000000000002', id, 'ci-plant-height', 'CI Plant Height', 'number', 'cm', 'CI-only fixture'
FROM crops WHERE code='rice'
ON CONFLICT (id) DO NOTHING;

-- CI-only fault injection: force one upload-intent INSERT to fail after the
-- fake Storage service has already issued a signed upload token. This trigger
-- is installed only in disposable integration databases by api-check.yml.
CREATE OR REPLACE FUNCTION tsrfarm.ci_reject_media_intent_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm
AS $$
BEGIN
  IF NEW.caption = 'CI_FORCE_MEDIA_INTENT_INSERT_FAILURE' THEN
    RAISE EXCEPTION 'CI injected care-task media intent INSERT failure'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS ci_reject_media_intent_insert
  ON tsrfarm.care_task_media_upload_intents;
CREATE TRIGGER ci_reject_media_intent_insert
BEFORE INSERT ON tsrfarm.care_task_media_upload_intents
FOR EACH ROW EXECUTE FUNCTION tsrfarm.ci_reject_media_intent_insert();
