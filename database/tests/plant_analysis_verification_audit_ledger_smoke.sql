-- A17: immutable, tenant-scoped, hash-chained verification audit ledger.
DO $plant_analysis_a17_verification_audit_smoke$
BEGIN
  IF to_regclass('tsrfarm.plant_analysis_verification_audits') IS NULL THEN
    RAISE EXCEPTION 'A17 verification audit relation is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    WHERE c.oid='tsrfarm.plant_analysis_verification_audits'::regclass
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'A17 verification audit ledger must ENABLE and FORCE RLS';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='tsrfarm' AND tablename='plant_analysis_verification_audits'
      AND cmd='ALL' AND qual LIKE '%app.tenant_id%'
      AND with_check LIKE '%app.tenant_id%'
  ) THEN
    RAISE EXCEPTION 'A17 tenant isolation policy is missing';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_audits','SELECT')
     OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_audits','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_audits','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_audits','DELETE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_audits','TRUNCATE')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_audits','REFERENCES')
     OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_verification_audits','TRIGGER') THEN
    RAISE EXCEPTION 'A17 runtime table grants must be SELECT/INSERT only';
  END IF;

  IF has_table_privilege('anon','tsrfarm.plant_analysis_verification_audits','SELECT')
     OR has_table_privilege('authenticated','tsrfarm.plant_analysis_verification_audits','SELECT')
     OR has_table_privilege('service_role','tsrfarm.plant_analysis_verification_audits','SELECT') THEN
    RAISE EXCEPTION 'A17 verification audit ledger must not be exposed to Data API roles';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.plant_analysis_verification_audits'::regclass
      AND tgname='plant_analysis_verification_audit_immutable'
      AND NOT tgisinternal AND tgenabled<>'D'
  ) THEN
    RAISE EXCEPTION 'A17 append-only hash-chain trigger is missing or disabled';
  END IF;

  IF to_regprocedure('tsrfarm.plant_analysis_verification_audit_sha256(jsonb)') IS NULL
     OR NOT has_function_privilege('app_runtime',
       'tsrfarm.plant_analysis_verification_audit_sha256(jsonb)','EXECUTE')
     OR EXISTS (
       SELECT 1 FROM pg_proc p
       CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
       WHERE p.oid='tsrfarm.plant_analysis_verification_audit_sha256(jsonb)'::regprocedure
         AND acl.grantee=0 AND acl.privilege_type='EXECUTE'
     ) THEN
    RAISE EXCEPTION 'A17 audit hash helper ACL is not least-privilege';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_verification_audits'::regclass
      AND contype='f' AND confrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND convalidated
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_verification_audits'::regclass
      AND contype='f' AND confrelid='tsrfarm.tenant_memberships'::regclass
      AND convalidated
  ) THEN
    RAISE EXCEPTION 'A17 tenant-scoped evaluation and verifier membership FKs are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_verification_audits'::regclass
      AND contype='u'
      AND pg_get_constraintdef(oid) LIKE '%tenant_id, evaluation_id, verification_no%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_analysis_verification_audits'::regclass
      AND contype='u'
      AND pg_get_constraintdef(oid) LIKE '%tenant_id, client_mutation_id%'
  ) THEN
    RAISE EXCEPTION 'A17 verification sequence and idempotency uniqueness constraints are missing';
  END IF;

END;
$plant_analysis_a17_verification_audit_smoke$;

BEGIN;
SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','',true);
DO $plant_analysis_a17_verification_audit_rls$
BEGIN
  IF (SELECT count(*) FROM tsrfarm.plant_analysis_verification_audits)<>0 THEN
    RAISE EXCEPTION 'A17 verification audit RLS must fail closed without tenant context';
  END IF;
END;
$plant_analysis_a17_verification_audit_rls$;
COMMIT;
