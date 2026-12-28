\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $a3_rule_governance_smoke$
DECLARE
  reader_role record;
  view_owner text;
  view_options text[];
  user_id uuid;
  crop_id uuid;
  rule_set_id uuid;
  revision_id uuid;
  lifecycle_event_id bigint;
  suffix text := replace(gen_random_uuid()::text,'-','');
BEGIN
  SELECT rolcanlogin,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole
    INTO reader_role
  FROM pg_roles
  WHERE rolname='app_plant_analysis_rule_reader';

  IF NOT FOUND OR reader_role.rolcanlogin OR reader_role.rolsuper
     OR reader_role.rolbypassrls OR reader_role.rolcreatedb
     OR reader_role.rolcreaterole THEN
    RAISE EXCEPTION 'A3 rule reader role must be isolated and non-login';
  END IF;

  SELECT pg_get_userbyid(relowner),reloptions
    INTO view_owner,view_options
  FROM pg_class
  WHERE oid='tsrfarm.published_plant_analysis_rule_sets'::regclass
    AND relkind='v';

  IF view_owner<>'app_plant_analysis_rule_reader'
     OR NOT ('security_barrier=true'=ANY(coalesce(view_options,ARRAY[]::text[])))
     OR NOT ('security_invoker=false'=ANY(coalesce(view_options,ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'A3 published rule view owner or security options are invalid';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.published_plant_analysis_rule_sets','SELECT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_rule_sets','SELECT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_rule_set_revisions','SELECT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_rule_revision_sources','SELECT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_rule_reviews','SELECT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_rule_fixtures','SELECT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_rule_lifecycle_events','SELECT') THEN
    RAISE EXCEPTION 'Runtime must read only the published A3 projection, never governance tables';
  END IF;

  IF has_table_privilege('app_runtime','tsrfarm.published_plant_analysis_rule_sets','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.published_plant_analysis_rule_sets','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.published_plant_analysis_rule_sets','DELETE') THEN
    RAISE EXCEPTION 'Published A3 rule projection must be read-only';
  END IF;

  IF (SELECT count(*) FROM tsrfarm.published_plant_analysis_rule_sets)<>0 THEN
    RAISE EXCEPTION 'No production A3 rule sets may be seeded or activated by this migration';
  END IF;

  -- A draft is editable; submission without exact A2 source references fails closed.
  INSERT INTO app_users(auth_subject,display_name)
  VALUES ('ci-a3-rule-governance-'||suffix,'CI A3 Rule Governance')
  RETURNING id INTO user_id;

  INSERT INTO crops(code,name)
  VALUES ('ci_a3_'||substr(suffix,1,12),'CI A3 Governance Crop')
  RETURNING id INTO crop_id;

  INSERT INTO plant_analysis_rule_sets(
    rule_set_code,crop_id,diagnostic_domain,country_code,title,created_by_user_id
  ) VALUES (
    'CI-A3-'||upper(substr(suffix,1,12)),crop_id,'disease','ID',
    'CI A3 governance smoke',user_id
  ) RETURNING id INTO rule_set_id;

  INSERT INTO plant_analysis_rule_set_revisions(
    rule_set_id,revision_no,schema_version,engine_version,rules_document,
    content_sha256,risk_class,effective_from,created_by_user_id
  ) VALUES (
    rule_set_id,1,'a3-rule-v1','a3-engine-v1',
    '{"rules":[{"ruleCode":"CI-RULE-1","requiredConditions":[{"conditionId":"required-1"}]}]}'::jsonb,
    repeat('a',64),'low',current_date,user_id
  ) RETURNING id INTO revision_id;

  UPDATE plant_analysis_rule_set_revisions
  SET rules_document='{"rules":[{"ruleCode":"CI-RULE-1","requiredConditions":[{"conditionId":"required-1"},{"conditionId":"required-2"}],"sourceClaimIds":["00000000-0000-4000-8000-000000000001"]}]}'::jsonb
  WHERE id=revision_id;

  BEGIN
    UPDATE plant_analysis_rule_set_revisions
    SET status='submitted',submitted_by_user_id=user_id
    WHERE id=revision_id;
    RAISE EXCEPTION 'Submission without A2 source references unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  INSERT INTO plant_analysis_rule_lifecycle_events(
    revision_id,action,actor_user_id,content_sha256
  ) VALUES (revision_id,'submitted',user_id,repeat('a',64))
  RETURNING id INTO lifecycle_event_id;

  BEGIN
    UPDATE plant_analysis_rule_lifecycle_events
    SET reason='tampered audit reason'
    WHERE id=lifecycle_event_id;
    RAISE EXCEPTION 'Lifecycle event update unexpectedly succeeded';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    NULL;
  END;

  BEGIN
    DELETE FROM plant_analysis_rule_lifecycle_events WHERE id=lifecycle_event_id;
    RAISE EXCEPTION 'Lifecycle event deletion unexpectedly succeeded';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    NULL;
  END;
END;
$a3_rule_governance_smoke$;

ROLLBACK;
\echo 'A3 rule governance schema and runtime isolation checks passed.'
