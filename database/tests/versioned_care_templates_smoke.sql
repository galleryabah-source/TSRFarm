\set ON_ERROR_STOP on

DO $care_template_contract$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['care_templates','care_template_versions','care_template_items'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='tsrfarm' AND c.relname=table_name
        AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'Care template relation must exist with ENABLE/FORCE RLS: %',table_name;
    END IF;
    IF NOT has_table_privilege('app_runtime',format('tsrfarm.%I',table_name),'SELECT')
       OR NOT has_table_privilege('app_runtime',format('tsrfarm.%I',table_name),'INSERT') THEN
      RAISE EXCEPTION 'Runtime read/insert capability missing for %',table_name;
    END IF;
  END LOOP;

  IF has_table_privilege('app_runtime','tsrfarm.care_template_versions','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.care_template_versions','DELETE')
     OR has_table_privilege('app_runtime','tsrfarm.care_template_items','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.care_template_items','DELETE') THEN
    RAISE EXCEPTION 'Published template version and items must be immutable to runtime';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='tsrfarm' AND indexname='uq_care_tasks_cycle_template_item'
  ) THEN
    RAISE EXCEPTION 'Template application idempotency index is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.care_tasks'::regclass
      AND conname='care_tasks_template_item_fk'
  ) THEN
    RAISE EXCEPTION 'Care task source provenance FK is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.care_template_items'::regclass
      AND conname LIKE '%growth_stage_id%'
  ) THEN
    RAISE EXCEPTION 'Care template growth-stage crop binding is missing';
  END IF;
END;
$care_template_contract$;

BEGIN;
SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','26000000-0000-0000-0000-000000000001',true);
DO $care_template_runtime_rls$
DECLARE visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM tsrfarm.care_templates;
  IF visible_count <> 0 THEN
    RAISE EXCEPTION 'Unexpected care template rows in clean fixture';
  END IF;
  PERFORM set_config('app.tenant_id','',true);
  SELECT count(*) INTO visible_count FROM tsrfarm.care_template_items;
  IF visible_count <> 0 THEN
    RAISE EXCEPTION 'Care template RLS must fail closed without tenant context';
  END IF;
END;
$care_template_runtime_rls$;
ROLLBACK;

SELECT 'versioned_care_template_contract_passed' AS result;
