-- Real-login RLS isolation and transaction-local tenant context reuse.
-- Run after tenant_rls_smoke.sql has created the Alpha/Beta fixtures.
-- This file must be executed by connecting as app_runtime_ci, not SET ROLE.
\set ON_ERROR_STOP on

DO $runtime_login_identity$
BEGIN
  IF session_user <> 'app_runtime_ci' OR current_user <> 'app_runtime_ci' THEN
    RAISE EXCEPTION
      'Expected actual app_runtime_ci login; session_user %, current_user %',
      session_user, current_user;
  END IF;
END;
$runtime_login_identity$;

-- Reuse this same authenticated PostgreSQL session for Alpha, Beta and
-- no-context transactions. set_config(..., true) is transaction-local.
BEGIN;
SELECT set_config(
  'app.tenant_id',
  '10000000-0000-0000-0000-000000000001',
  true
);

DO $alpha_runtime_isolation$
DECLARE
  farm_count integer;
  audit_count integer;
  plot_count integer;
  cycle_count integer;
  observation_count integer;
  affected_rows integer;
BEGIN
  SELECT count(*) INTO farm_count FROM tsrfarm.farms;
  SELECT count(*) INTO audit_count FROM tsrfarm.audit_logs;
  SELECT count(*) INTO plot_count FROM tsrfarm.plots;
  SELECT count(*) INTO cycle_count FROM tsrfarm.planting_cycles;
  SELECT count(*) INTO observation_count FROM tsrfarm.observations;

  IF (SELECT count(*) FROM tsrfarm.farm_input_movements) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_records) <> 1
     OR (SELECT count(*) FROM tsrfarm.farm_ledger_entries) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_lots) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_sales) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_movements) <> 2 THEN
    RAISE EXCEPTION 'Alpha inventory/harvest/ledger visibility mismatch';
  END IF;
  IF (SELECT count(*) FROM tsrfarm.care_tasks) <> 1
     OR (SELECT count(*) FROM tsrfarm.farm_input_items) <> 1
     OR (SELECT count(*) FROM tsrfarm.farm_ledger_entries) <> 1
     OR (SELECT count(*) FROM tsrfarm.production_costing_policies) <> 1
     OR (SELECT count(*) FROM tsrfarm.plant_health_cases) <> 1
     OR (SELECT count(*) FROM tsrfarm.plant_health_assessments) <> 1
     OR (SELECT count(*) FROM tsrfarm.soil_samples) <> 1
     OR (SELECT count(*) FROM tsrfarm.soil_test_results) <> 1
     OR (SELECT count(*) FROM tsrfarm.observation_media_assets) <> 1 THEN
    RAISE EXCEPTION 'Alpha care/inventory/costing/health/soil/media visibility mismatch';
  END IF;

  -- The device identity smoke suite adds one verified Alpha receipt;
  -- its trigger-managed change-feed row is included in this actual-login view.
  IF (SELECT count(*) FROM tsrfarm.sync_operations) <> 2
     OR (SELECT count(*) FROM tsrfarm.sync_changes) <> 4
     OR (SELECT count(*) FROM tsrfarm.sync_devices) <> 1
     OR (SELECT count(*) FROM tsrfarm.sync_device_credentials) <> 1
     OR (SELECT count(*) FROM tsrfarm.sync_device_enrollment_challenges) <> 1 THEN
    RAISE EXCEPTION
      'Alpha sync/device RLS visibility mismatch: operations %, changes %, devices %, credentials %, challenges %',
      (SELECT count(*) FROM tsrfarm.sync_operations),
      (SELECT count(*) FROM tsrfarm.sync_changes),
      (SELECT count(*) FROM tsrfarm.sync_devices),
      (SELECT count(*) FROM tsrfarm.sync_device_credentials),
      (SELECT count(*) FROM tsrfarm.sync_device_enrollment_challenges);
  END IF;
  IF farm_count <> 1 OR audit_count <> 1 OR plot_count <> 1
     OR cycle_count <> 1 OR observation_count <> 1 THEN
    RAISE EXCEPTION
      'Alpha runtime visibility mismatch: farms %, audit %, plots %, cycles %, observations %',
      farm_count, audit_count, plot_count, cycle_count, observation_count;
  END IF;


  IF (SELECT count(*) FROM tsrfarm.farm_input_movements) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_records) <> 1
     OR (SELECT count(*) FROM tsrfarm.farm_ledger_entries) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_lots) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_sales) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_movements) <> 2 THEN
    RAISE EXCEPTION 'Alpha inventory/harvest/ledger visibility mismatch';
  END IF;

  -- A direct cross-tenant INSERT must be rejected by WITH CHECK.
  BEGIN
    INSERT INTO tsrfarm.farms (tenant_id, name)
    VALUES (
      '20000000-0000-0000-0000-000000000002',
      'Runtime must not create Beta farm'
    );
    RAISE EXCEPTION 'Cross-tenant farm INSERT unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;

  -- A cross-tenant UPDATE is filtered by USING and must affect zero rows.
  UPDATE tsrfarm.farms
     SET name = 'Runtime must not rename Beta farm'
   WHERE id = '20000000-0000-0000-0000-000000000022';
  GET DIAGNOSTICS affected_rows = ROW_COUNT;

  IF affected_rows <> 0 THEN
    RAISE EXCEPTION 'Cross-tenant farm UPDATE affected % rows', affected_rows;
  END IF;


  -- Only the explicitly granted stock balance columns may be updated.
  UPDATE tsrfarm.harvest_stock_lots
     SET quantity_available=6, updated_at=clock_timestamp()
   WHERE id='10000000-0000-0000-0000-000000000129';
  GET DIAGNOSTICS affected_rows = ROW_COUNT;
  IF affected_rows <> 1 THEN RAISE EXCEPTION 'Alpha stock balance update was unexpectedly denied'; END IF;
  UPDATE tsrfarm.harvest_stock_lots
     SET quantity_available=7, updated_at=clock_timestamp()
   WHERE id='10000000-0000-0000-0000-000000000129';
  UPDATE tsrfarm.harvest_stock_lots
     SET quantity_available=4
   WHERE id='20000000-0000-0000-0000-000000000131';
  GET DIAGNOSTICS affected_rows = ROW_COUNT;
  IF affected_rows <> 0 THEN RAISE EXCEPTION 'Cross-tenant stock update affected % rows',affected_rows; END IF;

  -- Cross-tenant writes must be rejected on operational, inventory and costing domains.
  BEGIN
    INSERT INTO tsrfarm.care_tasks
      (tenant_id,planting_cycle_id,task_type,title,status,created_by_membership_id)
    VALUES
      ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042',
       'watering','Unauthorized Beta care task','open','20000000-0000-0000-0000-000000000222');
    RAISE EXCEPTION 'Cross-tenant care task INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.farm_input_items
      (tenant_id,sku,name,category,quantity_unit,created_by_membership_id)
    VALUES
      ('20000000-0000-0000-0000-000000000002','RLS-UNAUTH','Unauthorized Beta stock',
       'fertilizer','kg','20000000-0000-0000-0000-000000000222');
    RAISE EXCEPTION 'Cross-tenant inventory INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.production_costing_policies
      (tenant_id,policy_code,version,name,currency,effective_from,created_by_membership_id)
    VALUES
      ('20000000-0000-0000-0000-000000000002','RLS-UNAUTH',1,'Unauthorized Beta policy',
       'IDR',DATE '2026-01-01','20000000-0000-0000-0000-000000000222');
    RAISE EXCEPTION 'Cross-tenant costing INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.plant_health_cases
      (tenant_id,planting_cycle_id,severity,symptom_summary,first_observed_at,created_by_membership_id)
    VALUES ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042',
      'high','Unauthorized Beta health case',now(),'20000000-0000-0000-0000-000000000222');
    RAISE EXCEPTION 'Cross-tenant plant health case INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.soil_samples
      (tenant_id,plot_id,sample_code,sampled_at,sampling_method,created_by_membership_id)
    VALUES ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000032',
      'RLS-UNAUTH-SOIL',now(),'composite','20000000-0000-0000-0000-000000000222');
    RAISE EXCEPTION 'Cross-tenant soil sample INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.observation_media_assets
      (id,tenant_id,planting_cycle_id,observation_id,storage_bucket,storage_path,content_type,size_bytes,created_by)
    VALUES ('20000000-0000-0000-0000-000000000901','20000000-0000-0000-0000-000000000002',
      '20000000-0000-0000-0000-000000000042','20000000-0000-0000-0000-000000000052',
      'field-evidence','tenants/20000000-0000-0000-0000-000000000002/cycles/20000000-0000-0000-0000-000000000042/observations/unauthorized.jpg',
      'image/jpeg',512,'20000000-0000-0000-0000-000000000202');
    RAISE EXCEPTION 'Cross-tenant media INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.plant_health_assessments
      (tenant_id,case_id,assessment_kind,diagnosis_method,candidate_causes,evidence_summary,created_by_membership_id)
    VALUES ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000092',
      'differential','manual',jsonb_build_array('fungal'),'Mismatched tenant parent',
      '10000000-0000-0000-0000-000000000111');
    RAISE EXCEPTION 'Cross-tenant assessment parent mismatch unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO tsrfarm.farm_input_movements
      (tenant_id,input_item_id,movement_type,quantity_delta,unit_cost,currency,occurred_at,
       client_mutation_id,request_hash,created_by_membership_id)
    VALUES ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000072',
      'receipt',1,1,'IDR',now(),'20000000-0000-0000-0000-000000000201',repeat('5',64),
      '20000000-0000-0000-0000-000000000222');
    RAISE EXCEPTION 'Cross-tenant inventory movement INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.harvest_stock_lots
      (tenant_id,planting_cycle_id,harvest_record_id,lot_code,quantity_unit,quantity_received,
       quantity_available,client_mutation_id,request_hash,created_by_membership_id)
    VALUES ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042',
      '20000000-0000-0000-0000-000000000123','RLS-UNAUTH-LOT','kg',1,1,
      '20000000-0000-0000-0000-000000000202',repeat('6',64),
      '20000000-0000-0000-0000-000000000222');
    RAISE EXCEPTION 'Cross-tenant harvest stock lot INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.harvest_stock_sales
      (tenant_id,planting_cycle_id,stock_lot_id,quantity,unit_price,total_amount,currency,
       sold_at,client_mutation_id,request_hash,recorded_by_membership_id)
    VALUES ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042',
      '20000000-0000-0000-0000-000000000131',1,100,100,'IDR',now(),
      '20000000-0000-0000-0000-000000000203',repeat('7',64),
      '20000000-0000-0000-0000-000000000222');
    RAISE EXCEPTION 'Cross-tenant harvest sale INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.harvest_stock_movements
      (tenant_id,planting_cycle_id,stock_lot_id,movement_type,quantity_delta,
       source_sale_id,created_by_membership_id)
    VALUES ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042',
      '20000000-0000-0000-0000-000000000131','sale',-1,
      '20000000-0000-0000-0000-000000000135','20000000-0000-0000-0000-000000000222');
    RAISE EXCEPTION 'Cross-tenant harvest stock movement INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.harvest_records
      (tenant_id,planting_cycle_id,harvested_at,quantity_gross,quantity_net,quantity_unit,
       recorded_by_membership_id,client_mutation_id,request_hash)
    VALUES ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042',
      now(),1,1,'kg','20000000-0000-0000-0000-000000000222',
      '20000000-0000-0000-0000-000000000204',repeat('8',64));
    RAISE EXCEPTION 'Cross-tenant harvest record INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.farm_ledger_entries
      (tenant_id,planting_cycle_id,entry_type,category,amount,currency,occurred_at,
       harvest_record_id,recorded_by_membership_id,client_mutation_id,request_hash)
    VALUES ('20000000-0000-0000-0000-000000000002',
      '20000000-0000-0000-0000-000000000042','revenue','rls-denied-probe',1,'IDR',now(),
      '20000000-0000-0000-0000-000000000123',
      '20000000-0000-0000-0000-000000000222',
      '20000000-0000-0000-0000-000000000205',repeat('9',64));
    RAISE EXCEPTION 'Cross-tenant farm ledger INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    INSERT INTO tsrfarm.sync_operations
      (tenant_id,device_id,operation_id,operation_type,payload_hash,status,result)
    VALUES
      ('20000000-0000-0000-0000-000000000002',
       '20000000-0000-0000-0000-000000000302',
       '20000000-0000-0000-0000-000000000901',
       'observation.create',repeat('e',64),'accepted','{}'::jsonb);
    RAISE EXCEPTION 'Cross-tenant sync operation INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.sync_changes
      (tenant_id,entity_type,entity_id,change_type,payload)
    VALUES
      ('20000000-0000-0000-0000-000000000002',
       'observation','20000000-0000-0000-0000-000000000902',
       'created','{}'::jsonb);
    RAISE EXCEPTION 'Cross-tenant sync change INSERT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  IF (SELECT count(*) FROM tsrfarm.care_tasks) <> 1
     OR (SELECT count(*) FROM tsrfarm.farm_input_items) <> 1
     OR (SELECT count(*) FROM tsrfarm.production_costing_policies) <> 1
     OR (SELECT count(*) FROM tsrfarm.plant_health_cases) <> 1
     OR (SELECT count(*) FROM tsrfarm.plant_health_assessments) <> 1
     OR (SELECT count(*) FROM tsrfarm.soil_samples) <> 1
     OR (SELECT count(*) FROM tsrfarm.soil_test_results) <> 1
     OR (SELECT count(*) FROM tsrfarm.observation_media_assets) <> 1 THEN
    RAISE EXCEPTION 'Domain snapshots changed after denied cross-tenant inserts';
  END IF;

  SELECT count(*) INTO farm_count FROM tsrfarm.farms;
  IF farm_count <> 1 THEN
    RAISE EXCEPTION 'Alpha farm snapshot changed after denied cross-tenant writes';
  END IF;
END;
$alpha_runtime_isolation$;
COMMIT;

DO $alpha_context_cleared$
BEGIN
  IF NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Alpha tenant context leaked after transaction completion';
  END IF;
END;
$alpha_context_cleared$;

BEGIN;
SELECT set_config(
  'app.tenant_id',
  '20000000-0000-0000-0000-000000000002',
  true
);

DO $beta_runtime_isolation$
DECLARE
  farm_count integer;
  audit_count integer;
  plot_count integer;
  cycle_count integer;
  observation_count integer;
BEGIN
  SELECT count(*) INTO farm_count FROM tsrfarm.farms;
  SELECT count(*) INTO audit_count FROM tsrfarm.audit_logs;
  SELECT count(*) INTO plot_count FROM tsrfarm.plots;
  SELECT count(*) INTO cycle_count FROM tsrfarm.planting_cycles;
  SELECT count(*) INTO observation_count FROM tsrfarm.observations;

  IF (SELECT count(*) FROM tsrfarm.farm_input_movements) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_records) <> 1
     OR (SELECT count(*) FROM tsrfarm.farm_ledger_entries) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_lots) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_sales) <> 1
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_movements) <> 2 THEN
    RAISE EXCEPTION 'Beta inventory/harvest/ledger visibility mismatch';
  END IF;
  IF (SELECT count(*) FROM tsrfarm.care_tasks) <> 1
     OR (SELECT count(*) FROM tsrfarm.farm_input_items) <> 1
     OR (SELECT count(*) FROM tsrfarm.production_costing_policies) <> 1
     OR (SELECT count(*) FROM tsrfarm.plant_health_cases) <> 1
     OR (SELECT count(*) FROM tsrfarm.plant_health_assessments) <> 1
     OR (SELECT count(*) FROM tsrfarm.soil_samples) <> 1
     OR (SELECT count(*) FROM tsrfarm.soil_test_results) <> 1
     OR (SELECT count(*) FROM tsrfarm.observation_media_assets) <> 1 THEN
    RAISE EXCEPTION 'Beta care/inventory/costing/health/soil/media visibility mismatch';
  END IF;

  IF (SELECT count(*) FROM tsrfarm.sync_operations) <> 1
     OR (SELECT count(*) FROM tsrfarm.sync_changes) <> 4
     OR (SELECT count(*) FROM tsrfarm.sync_devices) <> 1
     OR (SELECT count(*) FROM tsrfarm.sync_device_credentials) <> 1
     OR (SELECT count(*) FROM tsrfarm.sync_device_enrollment_challenges) <> 1 THEN
    RAISE EXCEPTION
      'Beta sync/device RLS visibility mismatch: operations %, changes %, devices %, credentials %, challenges %',
      (SELECT count(*) FROM tsrfarm.sync_operations),
      (SELECT count(*) FROM tsrfarm.sync_changes),
      (SELECT count(*) FROM tsrfarm.sync_devices),
      (SELECT count(*) FROM tsrfarm.sync_device_credentials),
      (SELECT count(*) FROM tsrfarm.sync_device_enrollment_challenges);
  END IF;
  IF farm_count <> 1 OR audit_count <> 1 OR plot_count <> 1
     OR cycle_count <> 1 OR observation_count <> 1 THEN
    RAISE EXCEPTION
      'Beta runtime visibility mismatch: farms %, audit %, plots %, cycles %, observations %',
      farm_count, audit_count, plot_count, cycle_count, observation_count;
  END IF;
END;
$beta_runtime_isolation$;
COMMIT;

DO $beta_context_cleared$
BEGIN
  IF NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Beta tenant context leaked after transaction completion';
  END IF;
END;
$beta_context_cleared$;

-- The same physical session is now reused without tenant context. It must
-- fail closed rather than retaining Alpha or Beta visibility.
BEGIN;
DO $runtime_no_context$
DECLARE
  farm_count integer;
  audit_count integer;
  plot_count integer;
  cycle_count integer;
  observation_count integer;
BEGIN
  SELECT count(*) INTO farm_count FROM tsrfarm.farms;
  SELECT count(*) INTO audit_count FROM tsrfarm.audit_logs;
  SELECT count(*) INTO plot_count FROM tsrfarm.plots;
  SELECT count(*) INTO cycle_count FROM tsrfarm.planting_cycles;
  SELECT count(*) INTO observation_count FROM tsrfarm.observations;

  IF (SELECT count(*) FROM tsrfarm.care_tasks) <> 0
     OR (SELECT count(*) FROM tsrfarm.farm_input_movements) <> 0
     OR (SELECT count(*) FROM tsrfarm.harvest_records) <> 0
     OR (SELECT count(*) FROM tsrfarm.farm_ledger_entries) <> 0
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_lots) <> 0
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_sales) <> 0
     OR (SELECT count(*) FROM tsrfarm.harvest_stock_movements) <> 0
     OR (SELECT count(*) FROM tsrfarm.farm_input_items) <> 0
     OR (SELECT count(*) FROM tsrfarm.farm_input_items) <> 0
     OR (SELECT count(*) FROM tsrfarm.production_costing_policies) <> 0
     OR (SELECT count(*) FROM tsrfarm.plant_health_cases) <> 0
     OR (SELECT count(*) FROM tsrfarm.plant_health_assessments) <> 0
     OR (SELECT count(*) FROM tsrfarm.soil_samples) <> 0
     OR (SELECT count(*) FROM tsrfarm.soil_test_results) <> 0
     OR (SELECT count(*) FROM tsrfarm.observation_media_assets) <> 0 THEN
    RAISE EXCEPTION 'No-context health/soil/media reads did not fail closed';
  END IF;

  IF (SELECT count(*) FROM tsrfarm.sync_operations) <> 0
     OR (SELECT count(*) FROM tsrfarm.sync_changes) <> 0
     OR (SELECT count(*) FROM tsrfarm.sync_devices) <> 0
     OR (SELECT count(*) FROM tsrfarm.sync_device_credentials) <> 0
     OR (SELECT count(*) FROM tsrfarm.sync_device_enrollment_challenges) <> 0 THEN
    RAISE EXCEPTION 'No-context sync/device reads did not fail closed';
  END IF;
  IF farm_count <> 0 OR audit_count <> 0 OR plot_count <> 0
     OR cycle_count <> 0 OR observation_count <> 0 THEN
    RAISE EXCEPTION
      'No-context runtime did not fail closed: farms %, audit %, plots %, cycles %, observations %',
      farm_count, audit_count, plot_count, cycle_count, observation_count;
  END IF;
END;
$runtime_no_context$;
ROLLBACK;

\echo 'Actual app_runtime_ci tenant isolation and transaction context reuse checks passed.'
