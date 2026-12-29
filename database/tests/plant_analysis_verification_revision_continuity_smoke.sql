-- A19 cross-revision audit continuity schema and runtime security smoke.
DO $plant_analysis_a19_revision_continuity_smoke$
BEGIN
  IF to_regclass('tsrfarm.plant_analysis_verification_revision_bridges') IS NULL THEN
    RAISE EXCEPTION 'A19 revision bridge ledger is missing';
  END IF;
  IF to_regprocedure('tsrfarm.plant_analysis_verification_revision_continuity(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'A19 revision continuity checker is missing';
  END IF;
  IF NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_revision_bridges','SELECT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_revision_bridges','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_revision_bridges','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_revision_bridges','DELETE') THEN
    RAISE EXCEPTION 'A19 bridge ledger must be read-only for app_runtime';
  END IF;
  IF NOT has_function_privilege('app_runtime',
    'tsrfarm.plant_analysis_verification_revision_continuity(uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'A19 continuity checker must be executable by app_runtime';
  END IF;
  IF has_function_privilege('anon',
       'tsrfarm.plant_analysis_verification_revision_continuity(uuid,uuid)','EXECUTE')
     OR has_function_privilege('authenticated',
       'tsrfarm.plant_analysis_verification_revision_continuity(uuid,uuid)','EXECUTE')
     OR has_function_privilege('service_role',
       'tsrfarm.plant_analysis_verification_revision_continuity(uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'A19 continuity checker must not be exposed to Data API roles';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
    WHERE p.oid IN (
      'tsrfarm.guard_plant_analysis_verification_revision_bridge()'::regprocedure,
      'tsrfarm.link_plant_analysis_verification_revision_bridge_after_audit()'::regprocedure
    ) AND acl.grantee=0 AND acl.privilege_type='EXECUTE'
  ) THEN
    RAISE EXCEPTION 'A19 trigger functions must not be executable by PUBLIC';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='plant_analysis_verification_revision_bridges'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'A19 bridge ledger must enforce and force RLS';
  END IF;
END;
$plant_analysis_a19_revision_continuity_smoke$;

BEGIN;
SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','',true);
DO $plant_analysis_a19_fail_closed$
DECLARE result record;
BEGIN
  SELECT * INTO result
  FROM tsrfarm.plant_analysis_verification_revision_continuity(
    '10000000-0000-4000-8000-000000000001'::uuid,
    '10000000-0000-4000-8000-000000000999'::uuid
  );
  IF result.continuity_status<>'empty' OR result.revision_count<>0
     OR result.bridge_count<>0 OR result.anomaly_count<>0 THEN
    RAISE EXCEPTION 'A19 continuity checker must fail closed with empty tenant context';
  END IF;
END;
$plant_analysis_a19_fail_closed$;
COMMIT;
