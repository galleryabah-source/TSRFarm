-- Behavioral checks for migration 0048; run as migration owner on disposable DB.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'costing_run_snapshots',
    'costing_run_source_manifest',
    'costing_run_denominator_snapshots'
  ] LOOP
    IF to_regclass('tsrfarm.'||table_name) IS NULL THEN
      RAISE EXCEPTION 'missing costing snapshot table: %',table_name;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='tsrfarm' AND c.relname=table_name
        AND c.relrowsecurity AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'forced RLS is missing on %',table_name;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('app_runtime','tsrfarm.costing_run_snapshots','INSERT')
    OR NOT has_table_privilege('app_runtime','tsrfarm.costing_run_snapshots','SELECT')
    OR has_table_privilege('app_runtime','tsrfarm.costing_run_snapshots','UPDATE')
    OR has_table_privilege('app_runtime','tsrfarm.costing_run_snapshots','DELETE') THEN
    RAISE EXCEPTION 'run snapshot runtime grants are not least-privilege';
  END IF;
  IF NOT has_table_privilege('app_runtime','tsrfarm.costing_run_source_manifest','INSERT')
    OR has_table_privilege('app_runtime','tsrfarm.costing_run_source_manifest','UPDATE')
    OR has_table_privilege('app_runtime','tsrfarm.costing_run_source_manifest','DELETE') THEN
    RAISE EXCEPTION 'source manifest runtime grants are not append-only';
  END IF;
  IF NOT has_table_privilege('app_runtime','tsrfarm.costing_run_denominator_snapshots','INSERT')
    OR has_table_privilege('app_runtime','tsrfarm.costing_run_denominator_snapshots','UPDATE')
    OR has_table_privilege('app_runtime','tsrfarm.costing_run_denominator_snapshots','DELETE') THEN
    RAISE EXCEPTION 'denominator snapshot runtime grants are not append-only';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='costing_run_snapshot_guard' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='costing_run_manifest_guard' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='costing_run_denominator_guard' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'costing snapshot immutability triggers are missing';
  END IF;
END;
$$;

INSERT INTO tenants (id,name,slug) VALUES
 ('a1100000-0000-4000-8000-000000000001','Snapshot Tenant A','snapshot-tenant-a'),
 ('b1100000-0000-4000-8000-000000000001','Snapshot Tenant B','snapshot-tenant-b');
INSERT INTO app_users (id,auth_subject,email) VALUES
 ('a2100000-0000-4000-8000-000000000001','snapshot-user-a','snapshot-a@example.invalid'),
 ('b2100000-0000-4000-8000-000000000001','snapshot-user-b','snapshot-b@example.invalid');
INSERT INTO tenant_memberships (id,tenant_id,user_id,role,status) VALUES
 ('a3100000-0000-4000-8000-000000000001','a1100000-0000-4000-8000-000000000001','a2100000-0000-4000-8000-000000000001','owner','active'),
 ('b3100000-0000-4000-8000-000000000001','b1100000-0000-4000-8000-000000000001','b2100000-0000-4000-8000-000000000001','owner','active');

INSERT INTO farms (id,tenant_id,name)
VALUES ('a4100000-0000-4000-8000-000000000001','a1100000-0000-4000-8000-000000000001','Snapshot Farm');
INSERT INTO plots (id,tenant_id,farm_id,name)
VALUES ('a5100000-0000-4000-8000-000000000001','a1100000-0000-4000-8000-000000000001','a4100000-0000-4000-8000-000000000001','Snapshot Plot');
INSERT INTO crops (id,code,name)
VALUES ('a6100000-0000-4000-8000-000000000001','snapshot-crop','Snapshot Crop');
INSERT INTO planting_cycles (id,tenant_id,plot_id,crop_id,name,status,planted_on)
VALUES ('a7100000-0000-4000-8000-000000000001','a1100000-0000-4000-8000-000000000001','a5100000-0000-4000-8000-000000000001','a6100000-0000-4000-8000-000000000001','Snapshot Cycle','active',DATE '2026-01-01');

INSERT INTO production_costing_policies
 (id,tenant_id,policy_code,version,name,currency,effective_from,created_by_membership_id)
VALUES
 ('a8100000-0000-4000-8000-000000000001','a1100000-0000-4000-8000-000000000001','SNAPSHOT',1,'Snapshot policy','IDR',DATE '2026-01-01','a3100000-0000-4000-8000-000000000001');
INSERT INTO production_costing_policy_rules
 (id,tenant_id,policy_id,cost_category,allocation_method,denominator_source,denominator_unit)
VALUES
 ('a9100000-0000-4000-8000-000000000001','a1100000-0000-4000-8000-000000000001','a8100000-0000-4000-8000-000000000001','labor','labor_time','recorded_labor_entries','minute');
UPDATE production_costing_policies
SET status='approved',approved_by_membership_id='a3100000-0000-4000-8000-000000000001',approved_at=now()
WHERE id='a8100000-0000-4000-8000-000000000001';

INSERT INTO costing_run_snapshots
 (id,tenant_id,planting_cycle_id,policy_id,period_start,period_end,currency,
  calculation_version,source_manifest_digest,request_fingerprint,idempotency_key,
  created_by_membership_id)
VALUES
 ('aa100000-0000-4000-8000-000000000001','a1100000-0000-4000-8000-000000000001',
  'a7100000-0000-4000-8000-000000000001','a8100000-0000-4000-8000-000000000001',
  DATE '2026-02-01',DATE '2026-03-01','IDR','snapshot-contract-v1',
  repeat('a',64),repeat('b',64),'snapshot-idem-001',
  'a3100000-0000-4000-8000-000000000001');

INSERT INTO costing_run_source_manifest
 (tenant_id,run_id,source_family,source_record_id,source_role,inclusion_status,snapshot_payload)
VALUES
 ('a1100000-0000-4000-8000-000000000001','aa100000-0000-4000-8000-000000000001',
  'farm_ledger_entries','ab100000-0000-4000-8000-000000000001',
  'financial_source','included','{"amount":"10000.00","currency":"IDR"}'::jsonb);
INSERT INTO costing_run_denominator_snapshots
 (tenant_id,run_id,policy_id,policy_rule_id,denominator_source,denominator_value,
  denominator_unit,source_record_ids,validation_status)
VALUES
 ('a1100000-0000-4000-8000-000000000001','aa100000-0000-4000-8000-000000000001',
  'a8100000-0000-4000-8000-000000000001','a9100000-0000-4000-8000-000000000001',
  'recorded_labor_entries',120,'minute',
  ARRAY['ac100000-0000-4000-8000-000000000001'::uuid],'valid');

DO $denominator_guard$
BEGIN
  BEGIN
    INSERT INTO costing_run_denominator_snapshots
     (tenant_id,run_id,policy_id,policy_rule_id,denominator_source,denominator_value,
      denominator_unit,source_record_ids,validation_status)
    VALUES
     ('a1100000-0000-4000-8000-000000000001','aa100000-0000-4000-8000-000000000001',
      'a8100000-0000-4000-8000-000000000001','a9100000-0000-4000-8000-000000000001',
      'plot_area_snapshot',120,'m2',
      ARRAY['ac200000-0000-4000-8000-000000000001'::uuid],'valid');
    RAISE EXCEPTION 'mismatched denominator source unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN NULL;
  END;
  BEGIN
    INSERT INTO costing_run_denominator_snapshots
     (tenant_id,run_id,policy_id,policy_rule_id,denominator_source,denominator_value,
      denominator_unit,source_record_ids,validation_status)
    VALUES
     ('a1100000-0000-4000-8000-000000000001','aa100000-0000-4000-8000-000000000001',
      'a8100000-0000-4000-8000-000000000001','a9100000-0000-4000-8000-000000000001',
      'recorded_labor_entries',120,'hour',
      ARRAY['ac300000-0000-4000-8000-000000000001'::uuid],'valid');
    RAISE EXCEPTION 'mismatched denominator unit unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN NULL;
  END;
END;
$denominator_guard$;

DO $$
BEGIN
  BEGIN
    UPDATE costing_run_snapshots SET snapshot_state='blocked'
    WHERE id='aa100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'run snapshot update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  BEGIN
    DELETE FROM costing_run_source_manifest
    WHERE run_id='aa100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'source manifest delete unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  BEGIN
    INSERT INTO costing_run_snapshots
     (tenant_id,planting_cycle_id,policy_id,period_start,period_end,currency,
      calculation_version,source_manifest_digest,request_fingerprint,idempotency_key,
      created_by_membership_id)
    VALUES
     ('a1100000-0000-4000-8000-000000000001','a7100000-0000-4000-8000-000000000001',
      'a8100000-0000-4000-8000-000000000001',DATE '2026-02-01',DATE '2026-03-01',
      'IDR','snapshot-contract-v1',repeat('c',64),repeat('d',64),'snapshot-idem-001',
      'a3100000-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'duplicate idempotency key unexpectedly succeeded';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END;
$$;

SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','a1100000-0000-4000-8000-000000000001',true);
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM costing_run_snapshots;
  IF n<>1 THEN RAISE EXCEPTION 'tenant A run visibility mismatch: %',n; END IF;
  SELECT count(*) INTO n FROM costing_run_source_manifest;
  IF n<>1 THEN RAISE EXCEPTION 'tenant A manifest visibility mismatch: %',n; END IF;
  SELECT count(*) INTO n FROM costing_run_denominator_snapshots;
  IF n<>1 THEN RAISE EXCEPTION 'tenant A denominator visibility mismatch: %',n; END IF;
END;
$$;
SELECT set_config('app.tenant_id','b1100000-0000-4000-8000-000000000001',true);
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM costing_run_snapshots;
  IF n<>0 THEN RAISE EXCEPTION 'tenant B must not see tenant A runs'; END IF;
  SELECT count(*) INTO n FROM costing_run_source_manifest;
  IF n<>0 THEN RAISE EXCEPTION 'tenant B must not see tenant A manifest'; END IF;
  SELECT count(*) INTO n FROM costing_run_denominator_snapshots;
  IF n<>0 THEN RAISE EXCEPTION 'tenant B must not see tenant A denominators'; END IF;
END;
$$;
RESET ROLE;
ROLLBACK;
