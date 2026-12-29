DO $plant_analysis_a13_evidence_hash_integrity_smoke$
DECLARE
  crypto_schema text;
BEGIN
  SELECT n.nspname INTO crypto_schema
  FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
  WHERE e.extname='pgcrypto';
  IF crypto_schema IS NULL THEN
    RAISE EXCEPTION 'A13 pgcrypto dependency is missing';
  END IF;

  IF to_regprocedure('tsrfarm.plant_analysis_timestamp_utc_text(timestamp with time zone)') IS NULL
     OR to_regprocedure('tsrfarm.plant_analysis_followup_metric_comparisons(uuid,uuid,uuid,text,text)') IS NULL
     OR to_regprocedure('tsrfarm.plant_analysis_followup_evidence_sha256(text,uuid,text,uuid,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'A13 canonical evidence functions are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND tgname='plant_analysis_advisory_followup_evidence_hash_guard'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.observation_metrics'::regclass
      AND tgname='observation_metrics_plant_analysis_evidence_immutable'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.observations'::regclass
      AND tgname='observations_plant_analysis_evidence_time_immutable'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'A13 evidence integrity triggers are missing';
  END IF;

  IF NOT has_function_privilege('app_runtime','tsrfarm.plant_analysis_timestamp_utc_text(timestamptz)','EXECUTE')
     OR NOT has_function_privilege('app_runtime','tsrfarm.plant_analysis_followup_metric_comparisons(uuid,uuid,uuid,text,text)','EXECUTE')
     OR NOT has_function_privilege('app_runtime','tsrfarm.plant_analysis_followup_evidence_sha256(text,uuid,text,uuid,text,jsonb)','EXECUTE')
     OR EXISTS (
       SELECT 1 FROM pg_proc p
       CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
       WHERE p.oid IN (
         'tsrfarm.plant_analysis_timestamp_utc_text(timestamptz)'::regprocedure,
         'tsrfarm.plant_analysis_followup_metric_comparisons(uuid,uuid,uuid,text,text)'::regprocedure,
         'tsrfarm.plant_analysis_followup_evidence_sha256(text,uuid,text,uuid,text,jsonb)'::regprocedure
       ) AND acl.grantee=0 AND acl.privilege_type='EXECUTE'
     ) THEN
    RAISE EXCEPTION 'A13 helper function ACLs are not least-privilege';
  END IF;

  IF has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_advisory_followup_evaluations','DELETE') THEN
    RAISE EXCEPTION 'A13 must preserve append-only evaluation permissions';
  END IF;
END;
$plant_analysis_a13_evidence_hash_integrity_smoke$;
