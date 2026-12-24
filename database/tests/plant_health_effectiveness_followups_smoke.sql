BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $$
DECLARE
  relation_oid regclass;
  fk_count integer;
BEGIN
  IF to_regclass('tsrfarm.plant_health_followups') IS NULL THEN
    RAISE EXCEPTION 'plant_health_followups table is missing';
  END IF;
  relation_oid := 'tsrfarm.plant_health_followups'::regclass;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid=relation_oid AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION 'plant_health_followups must enable and force RLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid=relation_oid AND polname='plant_health_followups_tenant_scope') THEN
    RAISE EXCEPTION 'plant_health_followups tenant policy is missing';
  END IF;
  SELECT count(*) INTO fk_count FROM pg_constraint WHERE conrelid=relation_oid AND contype='f';
  IF fk_count <> 4 THEN RAISE EXCEPTION 'plant_health_followups must have four scoped foreign keys'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=relation_oid AND conname='plant_health_followups_tenant_client_mutation_unique') THEN
    RAISE EXCEPTION 'follow-up mutation idempotency constraint is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=relation_oid AND conname='plant_health_followups_tenant_case_observation_unique') THEN
    RAISE EXCEPTION 'case + observation duplicate evaluation constraint is missing';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema='tsrfarm' AND table_name='plant_health_followups'
      AND grantee='app_runtime' AND privilege_type IN ('UPDATE','DELETE')) THEN
    RAISE EXCEPTION 'follow-up history must be append-only for app_runtime';
  END IF;
END $$;

ROLLBACK;
