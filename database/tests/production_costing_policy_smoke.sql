-- Behavioral smoke tests for migrations 0044 and 0045.
-- Run after all migrations on a disposable PostgreSQL database as migration owner.

BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $$
BEGIN
  IF to_regclass('tsrfarm.production_costing_policies') IS NULL
     OR to_regclass('tsrfarm.production_costing_policy_rules') IS NULL THEN
    RAISE EXCEPTION 'production costing policy registry tables are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='production_costing_policies'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='production_costing_policy_rules'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'costing policy tables must enforce forced RLS';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='production_costing_policy_immutable' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='production_costing_rule_immutable' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'costing policy immutability triggers are missing';
  END IF;

  IF NOT has_table_privilege('app_runtime',
       'tsrfarm.production_costing_policies','SELECT')
     OR has_table_privilege('app_runtime',
       'tsrfarm.production_costing_policies','DELETE')
     OR NOT has_table_privilege('app_runtime',
       'tsrfarm.production_costing_policy_rules','INSERT')
     OR has_table_privilege('app_runtime',
       'tsrfarm.production_costing_policy_rules','DELETE') THEN
    RAISE EXCEPTION 'costing policy runtime grants are not least-privilege';
  END IF;
END;
$$;

-- Deterministic fixtures; the transaction is rolled back at the end.
INSERT INTO tenants (id,name,slug) VALUES
 ('a1000000-0000-4000-8000-000000000001','Costing Tenant A','costing-tenant-a'),
 ('b1000000-0000-4000-8000-000000000001','Costing Tenant B','costing-tenant-b');

INSERT INTO app_users (id,auth_subject,email) VALUES
 ('a2000000-0000-4000-8000-000000000001','costing-smoke-user-a','costing-a@example.invalid'),
 ('b2000000-0000-4000-8000-000000000001','costing-smoke-user-b','costing-b@example.invalid');

INSERT INTO tenant_memberships (id,tenant_id,user_id,role,status) VALUES
 ('a3000000-0000-4000-8000-000000000001',
  'a1000000-0000-4000-8000-000000000001',
  'a2000000-0000-4000-8000-000000000001','owner','active'),
 ('b3000000-0000-4000-8000-000000000001',
  'b1000000-0000-4000-8000-000000000001',
  'b2000000-0000-4000-8000-000000000001','owner','active');

INSERT INTO production_costing_policies
 (id,tenant_id,policy_code,version,name,currency,effective_from,created_by_membership_id)
VALUES
 ('a4000000-0000-4000-8000-000000000001',
  'a1000000-0000-4000-8000-000000000001','TEST-COST',1,'Test costing policy','IDR',
  DATE '2026-01-01','a3000000-0000-4000-8000-000000000001'),
 ('a4000000-0000-4000-8000-000000000002',
  'a1000000-0000-4000-8000-000000000001','TEST-COST',2,'Next draft version','IDR',
  DATE '2026-01-01','a3000000-0000-4000-8000-000000000001'),
 ('b4000000-0000-4000-8000-000000000001',
  'b1000000-0000-4000-8000-000000000001','TEST-COST',1,'Tenant B policy','IDR',
  DATE '2026-01-01','b3000000-0000-4000-8000-000000000001');

-- Approval without a rule must fail with the documented check-violation code.
DO $$
BEGIN
  BEGIN
    UPDATE production_costing_policies
    SET status='approved',
        approved_by_membership_id='a3000000-0000-4000-8000-000000000001',
        approved_at=now()
    WHERE id='a4000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'approval without a rule unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$$;

-- The database itself must reject denominator sources that do not match the method.
DO $costing_denominator$
BEGIN
  BEGIN
    INSERT INTO production_costing_policy_rules
      (tenant_id,policy_id,cost_category,allocation_method,denominator_source,denominator_unit)
    VALUES
      ('a1000000-0000-4000-8000-000000000001',
       'a4000000-0000-4000-8000-000000000002',
       'invalid-labor-basis','labor_time','plot_area_snapshot','m2');
    RAISE EXCEPTION 'method/denominator mismatch unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$costing_denominator$;
INSERT INTO production_costing_policy_rules
 (tenant_id,policy_id,cost_category,allocation_method,denominator_source)
VALUES
 ('a1000000-0000-4000-8000-000000000001',
  'a4000000-0000-4000-8000-000000000001','fertilizer','direct_source','none');

UPDATE production_costing_policies
SET status='approved',
    approved_by_membership_id='a3000000-0000-4000-8000-000000000001',
    approved_at=now()
WHERE id='a4000000-0000-4000-8000-000000000001';

-- Approved header updates must fail.
DO $$
BEGIN
  BEGIN
    UPDATE production_costing_policies SET name='Tampered policy'
    WHERE id='a4000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'approved policy update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
END;
$$;

-- Moving a rule from an approved policy into a draft policy must also fail.
DO $$
BEGIN
  BEGIN
    UPDATE production_costing_policy_rules
    SET policy_id='a4000000-0000-4000-8000-000000000002'
    WHERE tenant_id='a1000000-0000-4000-8000-000000000001'
      AND policy_id='a4000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'moving a rule out of an approved policy unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
END;
$$;

-- Verify that runtime reads are isolated by transaction-local tenant context.
SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','a1000000-0000-4000-8000-000000000001',true);
DO $$
DECLARE visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM production_costing_policies;
  IF visible_count <> 2 THEN
    RAISE EXCEPTION 'tenant A should see exactly two policies, saw %', visible_count;
  END IF;
END;
$$;

SELECT set_config('app.tenant_id','b1000000-0000-4000-8000-000000000001',true);
DO $$
DECLARE visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM production_costing_policies;
  IF visible_count <> 1 THEN
    RAISE EXCEPTION 'tenant B should see exactly one policy, saw %', visible_count;
  END IF;
END;
$$;

RESET ROLE;
ROLLBACK;
