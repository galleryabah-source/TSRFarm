-- Behavioral checks for migration 0054; run as migration owner on disposable DB.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $snapshot_registry_catalog$
BEGIN
  IF to_regclass('tsrfarm.plant_analysis_evidence_snapshots') IS NULL THEN
    RAISE EXCEPTION 'plant-analysis evidence snapshot registry table is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='plant_analysis_evidence_snapshots'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'snapshot registry must enforce forced RLS';
  END IF;
  IF NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_evidence_snapshots','SELECT')
    OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_evidence_snapshots','INSERT')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_evidence_snapshots','UPDATE')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_evidence_snapshots','DELETE')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_evidence_snapshots','TRUNCATE')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_evidence_snapshots','REFERENCES')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_evidence_snapshots','TRIGGER') THEN
    RAISE EXCEPTION 'snapshot registry runtime privileges are not append-only';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='plant_analysis_evidence_snapshot_immutable' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'snapshot registry immutability trigger is missing';
  END IF;
END;
$snapshot_registry_catalog$;

INSERT INTO tenants (id,name,slug) VALUES
 ('c1100000-0000-4000-8000-000000000001','Analysis Snapshot Tenant A','analysis-snapshot-a'),
 ('d1100000-0000-4000-8000-000000000001','Analysis Snapshot Tenant B','analysis-snapshot-b');
INSERT INTO app_users (id,auth_subject,email) VALUES
 ('c2100000-0000-4000-8000-000000000001','analysis-snapshot-user-a','analysis-snapshot-a@example.invalid'),
 ('d2100000-0000-4000-8000-000000000001','analysis-snapshot-user-b','analysis-snapshot-b@example.invalid');
INSERT INTO tenant_memberships (id,tenant_id,user_id,role,status) VALUES
 ('c3100000-0000-4000-8000-000000000001','c1100000-0000-4000-8000-000000000001','c2100000-0000-4000-8000-000000000001','owner','active'),
 ('d3100000-0000-4000-8000-000000000001','d1100000-0000-4000-8000-000000000001','d2100000-0000-4000-8000-000000000001','owner','active');
INSERT INTO farms (id,tenant_id,name)
VALUES ('c4100000-0000-4000-8000-000000000001','c1100000-0000-4000-8000-000000000001','Analysis Snapshot Farm');
INSERT INTO plots (id,tenant_id,farm_id,name)
VALUES ('c5100000-0000-4000-8000-000000000001','c1100000-0000-4000-8000-000000000001','c4100000-0000-4000-8000-000000000001','Analysis Snapshot Plot');
INSERT INTO crops (id,code,name)
VALUES ('c6100000-0000-4000-8000-000000000001','analysis-snapshot-crop','Analysis Snapshot Crop');
INSERT INTO planting_cycles (id,tenant_id,plot_id,crop_id,name,status,planted_on)
VALUES ('c7100000-0000-4000-8000-000000000001','c1100000-0000-4000-8000-000000000001','c5100000-0000-4000-8000-000000000001','c6100000-0000-4000-8000-000000000001','Analysis Snapshot Cycle','active',DATE '2026-01-01');

INSERT INTO plant_analysis_evidence_snapshots (
 tenant_id,planting_cycle_id,as_of_date,client_mutation_id,content_sha256,
 snapshot_document,observation_count,metric_count,plant_health_case_count,
 evidence_count,historical_stage_count,captured_by_membership_id,schema_version,assembler_version
) VALUES (
 'c1100000-0000-4000-8000-000000000001','c7100000-0000-4000-8000-000000000001',
 DATE '2026-12-28','c8100000-0000-4000-8000-000000000001',repeat('a',64),
 jsonb_build_object('schemaVersion','plant-analysis-evidence-snapshot-v1',
  'assemblerVersion','a1-differential-input-v1',
  'tenantId','c1100000-0000-4000-8000-000000000001',
  'cycleId','c7100000-0000-4000-8000-000000000001','asOfDate','2026-12-28'),
 0,0,0,0,0,'c3100000-0000-4000-8000-000000000001','plant-analysis-evidence-snapshot-v1','a1-differential-input-v1'
);

DO $snapshot_immutability$
BEGIN
  BEGIN
    INSERT INTO plant_analysis_evidence_snapshots (
      tenant_id,planting_cycle_id,as_of_date,client_mutation_id,content_sha256,
      snapshot_document,observation_count,metric_count,plant_health_case_count,
      evidence_count,historical_stage_count,captured_by_membership_id,schema_version,assembler_version
    ) VALUES (
      'c1100000-0000-4000-8000-000000000001','c7100000-0000-4000-8000-000000000001',
      DATE '2026-12-28','c8100000-0000-4000-8000-000000000001',repeat('b',64),
      jsonb_build_object('schemaVersion','plant-analysis-evidence-snapshot-v1',
        'assemblerVersion','a1-differential-input-v1',
        'tenantId','c1100000-0000-4000-8000-000000000001',
        'cycleId','c7100000-0000-4000-8000-000000000001','asOfDate','2026-12-28'),
      0,0,0,0,0,'c3100000-0000-4000-8000-000000000001','plant-analysis-evidence-snapshot-v1','a1-differential-input-v1'
    );
    RAISE EXCEPTION 'duplicate snapshot idempotency key unexpectedly succeeded';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE plant_analysis_evidence_snapshots
    SET snapshot_document=jsonb_set(snapshot_document,'{quality}', '{"changed":true}'::jsonb)
    WHERE client_mutation_id='c8100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'snapshot update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  BEGIN
    DELETE FROM plant_analysis_evidence_snapshots
    WHERE client_mutation_id='c8100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'snapshot delete unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  BEGIN
    INSERT INTO plant_analysis_evidence_snapshots (
      tenant_id,planting_cycle_id,as_of_date,client_mutation_id,content_sha256,
      snapshot_document,observation_count,metric_count,plant_health_case_count,
      evidence_count,historical_stage_count,captured_by_membership_id,schema_version,assembler_version
    ) VALUES (
      'd1100000-0000-4000-8000-000000000001','c7100000-0000-4000-8000-000000000001',
      DATE '2026-12-28','d8100000-0000-4000-8000-000000000001',repeat('b',64),
      jsonb_build_object('schemaVersion','plant-analysis-evidence-snapshot-v1',
       'assemblerVersion','a1-differential-input-v1',
       'tenantId','d1100000-0000-4000-8000-000000000001',
       'cycleId','c7100000-0000-4000-8000-000000000001','asOfDate','2026-12-28'),
      0,0,0,0,0,'d3100000-0000-4000-8000-000000000001','plant-analysis-evidence-snapshot-v1','a1-differential-input-v1'
    );
    RAISE EXCEPTION 'cross-tenant cycle reference unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END;
$snapshot_immutability$;

SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','c1100000-0000-4000-8000-000000000001',true);
DO $tenant_a_snapshot_visibility$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM plant_analysis_evidence_snapshots;
  IF n<>1 THEN RAISE EXCEPTION 'tenant A snapshot visibility mismatch: %',n; END IF;
END;
$tenant_a_snapshot_visibility$;
SELECT set_config('app.tenant_id','d1100000-0000-4000-8000-000000000001',true);
DO $tenant_b_snapshot_visibility$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM plant_analysis_evidence_snapshots;
  IF n<>0 THEN RAISE EXCEPTION 'tenant B must not see tenant A snapshots'; END IF;
END;
$tenant_b_snapshot_visibility$;
RESET ROLE;
ROLLBACK;

\echo 'Plant-analysis immutable evidence snapshot registry checks passed.'
