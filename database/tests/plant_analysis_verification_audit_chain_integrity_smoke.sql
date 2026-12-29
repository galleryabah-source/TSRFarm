-- A18: read-only recomputation of the complete A17 verification hash chain.
DO $plant_analysis_a18_chain_integrity_smoke$
BEGIN
  IF to_regprocedure('tsrfarm.plant_analysis_verification_audit_chain_integrity(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'A18 verification audit chain integrity function is missing';
  END IF;

  IF NOT has_function_privilege('app_runtime',
    'tsrfarm.plant_analysis_verification_audit_chain_integrity(uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'A18 chain integrity function must be executable by app_runtime';
  END IF;

  IF has_function_privilege('anon',
       'tsrfarm.plant_analysis_verification_audit_chain_integrity(uuid,uuid)','EXECUTE')
     OR has_function_privilege('authenticated',
       'tsrfarm.plant_analysis_verification_audit_chain_integrity(uuid,uuid)','EXECUTE')
     OR has_function_privilege('service_role',
       'tsrfarm.plant_analysis_verification_audit_chain_integrity(uuid,uuid)','EXECUTE')
     OR EXISTS (
       SELECT 1 FROM pg_proc p
       CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
       WHERE p.oid='tsrfarm.plant_analysis_verification_audit_chain_integrity(uuid,uuid)'::regprocedure
         AND acl.grantee=0 AND acl.privilege_type='EXECUTE'
     ) THEN
    RAISE EXCEPTION 'A18 chain integrity function must not be exposed to Data API roles or PUBLIC';
  END IF;

  IF (SELECT prosecdef FROM pg_proc
      WHERE oid='tsrfarm.plant_analysis_verification_audit_chain_integrity(uuid,uuid)'::regprocedure) THEN
    RAISE EXCEPTION 'A18 chain integrity function must remain SECURITY INVOKER';
  END IF;
END;
$plant_analysis_a18_chain_integrity_smoke$;

BEGIN;
SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','',true);
DO $plant_analysis_a18_chain_integrity_rls$
DECLARE result record;
BEGIN
  SELECT * INTO result
  FROM tsrfarm.plant_analysis_verification_audit_chain_integrity(
    '10000000-0000-4000-8000-000000000001'::uuid,
    '10000000-0000-4000-8000-000000000999'::uuid
  );
  IF result.chain_status<>'empty' OR result.event_count<>0
     OR result.anomaly_count<>0 OR result.anomalies<>'[]'::jsonb THEN
    RAISE EXCEPTION 'A18 chain checker must fail closed with empty tenant context';
  END IF;
END;
$plant_analysis_a18_chain_integrity_rls$;
COMMIT;
