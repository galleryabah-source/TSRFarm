BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $$
BEGIN
  IF to_regclass('tsrfarm.plant_health_followups') IS NULL THEN
    RAISE EXCEPTION 'plant_health_followups table is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid='tsrfarm.plant_health_followups'::regclass
      AND relrowsecurity AND relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'plant_health_followups must enable and force RLS';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy
    WHERE polrelid='tsrfarm.plant_health_followups'::regclass
      AND polname='plant_health_followups_tenant_scope'
  ) THEN
    RAISE EXCEPTION 'plant_health_followups tenant policy is missing';
  END IF;
  IF (SELECT count(*) FROM pg_constraint
      WHERE conrelid='tsrfarm.plant_health_followups'::regclass AND contype='f') <> 4 THEN
    RAISE EXCEPTION 'plant_health_followups must have four scoped foreign keys';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plant_health_followups'::regclass
      AND conname='plant_health_followups_tenant_id_client_mutation_id_key'
  ) THEN
    RAISE EXCEPTION 'plant health follow-up idempotency constraint is missing';
  END IF;
END $$;

ROLLBACK;
