-- Run after all migrations and prepare_runtime_role.sql as a database owner.
\set ON_ERROR_STOP on

INSERT INTO tenants (id, name, slug) VALUES
  ('10000000-0000-0000-0000-000000000001', 'Tenant Alpha', 'tenant-alpha'),
  ('20000000-0000-0000-0000-000000000002', 'Tenant Beta', 'tenant-beta');

INSERT INTO app_users (id, auth_issuer, auth_subject, email) VALUES
  ('10000000-0000-0000-0000-000000000101', 'https://issuer-one.example.test', 'alpha-subject', 'alpha@example.test'),
  ('20000000-0000-0000-0000-000000000202', 'https://issuer-one.example.test', 'beta-subject', 'beta@example.test');

INSERT INTO tenant_memberships (id, tenant_id, user_id, role, status) VALUES
  ('10000000-0000-0000-0000-000000000111', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000101', 'owner', 'active'),
  ('20000000-0000-0000-0000-000000000222', '20000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000202', 'owner', 'active');

INSERT INTO farms (id, tenant_id, name) VALUES
  ('10000000-0000-0000-0000-000000000011', '10000000-0000-0000-0000-000000000001', 'Alpha Farm'),
  ('20000000-0000-0000-0000-000000000022', '20000000-0000-0000-0000-000000000002', 'Beta Farm');

-- Minimal domain fixtures for actual-runtime tenant isolation probes.
-- The crop is platform catalog data; every downstream record remains tenant-owned.
INSERT INTO crops (id, code, name)
VALUES ('30000000-0000-0000-0000-000000000001', 'rls-probe-crop', 'RLS Probe Crop')
ON CONFLICT (code) DO NOTHING;

INSERT INTO plots (id, tenant_id, farm_id, name) VALUES
  ('10000000-0000-0000-0000-000000000031', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000011', 'Alpha Plot'),
  ('20000000-0000-0000-0000-000000000032', '20000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000022', 'Beta Plot');

INSERT INTO planting_cycles (id, tenant_id, plot_id, crop_id, name, status)
SELECT
  '10000000-0000-0000-0000-000000000041',
  '10000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000031',
  crops.id,
  'Alpha RLS Probe Cycle',
  'planned'
FROM crops WHERE code = 'rls-probe-crop';

INSERT INTO planting_cycles (id, tenant_id, plot_id, crop_id, name, status)
SELECT
  '20000000-0000-0000-0000-000000000042',
  '20000000-0000-0000-0000-000000000002',
  '20000000-0000-0000-0000-000000000032',
  crops.id,
  'Beta RLS Probe Cycle',
  'planned'
FROM crops WHERE code = 'rls-probe-crop';

INSERT INTO observations (id, tenant_id, planting_cycle_id, crop_id, observed_at, summary) VALUES
  ('10000000-0000-0000-0000-000000000051', '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000041', '30000000-0000-0000-0000-000000000001', now(), 'Alpha RLS probe observation'),
  ('20000000-0000-0000-0000-000000000052', '20000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000042', '30000000-0000-0000-0000-000000000001', now(), 'Beta RLS probe observation');


-- Representative plant-health, soil and media fixtures for actual-login RLS probes.
INSERT INTO plant_health_cases
 (id,tenant_id,planting_cycle_id,source_observation_id,severity,symptom_summary,first_observed_at,created_by_membership_id)
VALUES
 ('10000000-0000-0000-0000-000000000091','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000041','10000000-0000-0000-0000-000000000051','moderate','Alpha leaf spots',now(),'10000000-0000-0000-0000-000000000111'),
 ('20000000-0000-0000-0000-000000000092','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042','20000000-0000-0000-0000-000000000052','low','Beta leaf curl',now(),'20000000-0000-0000-0000-000000000222');

INSERT INTO plant_health_assessments
 (id,tenant_id,case_id,assessment_kind,diagnosis_method,candidate_causes,evidence_summary,created_by_membership_id)
VALUES
 ('10000000-0000-0000-0000-000000000093','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000091','differential','manual',jsonb_build_array('fungal'),'Alpha visual evidence','10000000-0000-0000-0000-000000000111'),
 ('20000000-0000-0000-0000-000000000094','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000092','differential','manual',jsonb_build_array('nutrient'),'Beta visual evidence','20000000-0000-0000-0000-000000000222');

INSERT INTO soil_samples
 (id,tenant_id,plot_id,planting_cycle_id,sample_code,sampled_at,sampling_method,created_by_membership_id)
VALUES
 ('10000000-0000-0000-0000-000000000095','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000031','10000000-0000-0000-0000-000000000041','ALPHA-SOIL-01',now(),'composite','10000000-0000-0000-0000-000000000111'),
 ('20000000-0000-0000-0000-000000000096','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000032','20000000-0000-0000-0000-000000000042','BETA-SOIL-01',now(),'point','20000000-0000-0000-0000-000000000222');

INSERT INTO soil_test_results
 (id,tenant_id,sample_id,parameter_code,parameter_label,numeric_value,unit,analytical_method,reported_by_membership_id)
VALUES
 ('10000000-0000-0000-0000-000000000097','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000095','ph_water','pH H2O',6.2,'pH','electrode','10000000-0000-0000-0000-000000000111'),
 ('20000000-0000-0000-0000-000000000098','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000096','ph_water','pH H2O',5.8,'pH','electrode','20000000-0000-0000-0000-000000000222');

INSERT INTO observation_media_assets
 (id,tenant_id,planting_cycle_id,observation_id,storage_bucket,storage_path,content_type,size_bytes,created_by)
VALUES
 ('10000000-0000-0000-0000-000000000099','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000041','10000000-0000-0000-0000-000000000051','field-evidence','tenants/10000000-0000-0000-0000-000000000001/cycles/10000000-0000-0000-0000-000000000041/observations/alpha.jpg','image/jpeg',1024,'10000000-0000-0000-0000-000000000101'),
 ('20000000-0000-0000-0000-000000000100','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042','20000000-0000-0000-0000-000000000052','field-evidence','tenants/20000000-0000-0000-0000-000000000002/cycles/20000000-0000-0000-0000-000000000042/observations/beta.jpg','image/jpeg',2048,'20000000-0000-0000-0000-000000000202');

-- Representative tenant-owned domain fixtures for actual-login RLS probes.
INSERT INTO care_tasks (
  id, tenant_id, planting_cycle_id, task_type, title, status, created_by_membership_id
) VALUES
  ('10000000-0000-0000-0000-000000000061','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000041','watering','Alpha RLS care task','open','10000000-0000-0000-0000-000000000111'),
  ('20000000-0000-0000-0000-000000000062','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042','watering','Beta RLS care task','open','20000000-0000-0000-0000-000000000222');

INSERT INTO farm_input_items (
  id, tenant_id, sku, name, category, quantity_unit, created_by_membership_id
) VALUES
  ('10000000-0000-0000-0000-000000000071','10000000-0000-0000-0000-000000000001','RLS-ALPHA','Alpha RLS fertilizer','fertilizer','kg','10000000-0000-0000-0000-000000000111'),
  ('20000000-0000-0000-0000-000000000072','20000000-0000-0000-0000-000000000002','RLS-BETA','Beta RLS fertilizer','fertilizer','kg','20000000-0000-0000-0000-000000000222');

INSERT INTO production_costing_policies (
  id, tenant_id, policy_code, version, name, currency, effective_from, created_by_membership_id
) VALUES
  ('10000000-0000-0000-0000-000000000081','10000000-0000-0000-0000-000000000001','RLS-PROBE',1,'Alpha RLS costing policy','IDR',DATE '2026-01-01','10000000-0000-0000-0000-000000000111'),
  ('20000000-0000-0000-0000-000000000082','20000000-0000-0000-0000-000000000002','RLS-PROBE',1,'Beta RLS costing policy','IDR',DATE '2026-01-01','20000000-0000-0000-0000-000000000222');


-- Representative harvest, stock, sales, ledger and inventory-movement fixtures.
INSERT INTO harvest_records
 (id,tenant_id,planting_cycle_id,harvested_at,quantity_gross,quantity_net,rejected_quantity,
  quantity_unit,recorded_by_membership_id,client_mutation_id,request_hash)
VALUES
 ('10000000-0000-0000-0000-000000000121','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000041',now(),12,10,2,'kg','10000000-0000-0000-0000-000000000111','10000000-0000-0000-0000-000000000122',repeat('a',64)),
 ('20000000-0000-0000-0000-000000000123','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042',now(),8,7,1,'kg','20000000-0000-0000-0000-000000000222','20000000-0000-0000-0000-000000000124',repeat('b',64));

INSERT INTO farm_ledger_entries
 (id,tenant_id,planting_cycle_id,entry_type,category,amount,currency,occurred_at,
  harvest_record_id,recorded_by_membership_id,client_mutation_id,request_hash)
VALUES
 ('10000000-0000-0000-0000-000000000125','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000041','revenue','rls-probe-sale',45000,'IDR',now(),'10000000-0000-0000-0000-000000000121','10000000-0000-0000-0000-000000000111','10000000-0000-0000-0000-000000000126',repeat('c',64)),
 ('20000000-0000-0000-0000-000000000127','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042','revenue','rls-probe-sale',35000,'IDR',now(),'20000000-0000-0000-0000-000000000123','20000000-0000-0000-0000-000000000222','20000000-0000-0000-0000-000000000128',repeat('d',64));

INSERT INTO harvest_stock_lots
 (id,tenant_id,planting_cycle_id,harvest_record_id,lot_code,quantity_unit,quantity_received,
  quantity_available,client_mutation_id,request_hash,created_by_membership_id)
VALUES
 ('10000000-0000-0000-0000-000000000129','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000041','10000000-0000-0000-0000-000000000121','RLS-ALPHA-LOT','kg',10,7,'10000000-0000-0000-0000-000000000130',repeat('e',64),'10000000-0000-0000-0000-000000000111'),
 ('20000000-0000-0000-0000-000000000131','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042','20000000-0000-0000-0000-000000000123','RLS-BETA-LOT','kg',7,5,'20000000-0000-0000-0000-000000000132',repeat('f',64),'20000000-0000-0000-0000-000000000222');

INSERT INTO harvest_stock_sales
 (id,tenant_id,planting_cycle_id,stock_lot_id,quantity,unit_price,total_amount,currency,buyer_name,
  sold_at,client_mutation_id,request_hash,recorded_by_membership_id)
VALUES
 ('10000000-0000-0000-0000-000000000133','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000041','10000000-0000-0000-0000-000000000129',3,15000,45000,'IDR','Alpha buyer',now(),'10000000-0000-0000-0000-000000000134',repeat('1',64),'10000000-0000-0000-0000-000000000111'),
 ('20000000-0000-0000-0000-000000000135','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042','20000000-0000-0000-0000-000000000131',2,17500,35000,'IDR','Beta buyer',now(),'20000000-0000-0000-0000-000000000136',repeat('2',64),'20000000-0000-0000-0000-000000000222');

INSERT INTO harvest_stock_movements
 (tenant_id,planting_cycle_id,stock_lot_id,movement_type,quantity_delta,source_harvest_record_id,created_by_membership_id)
VALUES
 ('10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000041','10000000-0000-0000-0000-000000000129','receipt',10,'10000000-0000-0000-0000-000000000121','10000000-0000-0000-0000-000000000111'),
 ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042','20000000-0000-0000-0000-000000000131','receipt',7,'20000000-0000-0000-0000-000000000123','20000000-0000-0000-0000-000000000222');

INSERT INTO harvest_stock_movements
 (tenant_id,planting_cycle_id,stock_lot_id,movement_type,quantity_delta,source_sale_id,created_by_membership_id)
VALUES
 ('10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000041','10000000-0000-0000-0000-000000000129','sale',-3,'10000000-0000-0000-0000-000000000133','10000000-0000-0000-0000-000000000111'),
 ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000042','20000000-0000-0000-0000-000000000131','sale',-2,'20000000-0000-0000-0000-000000000135','20000000-0000-0000-0000-000000000222');

INSERT INTO farm_input_movements
 (tenant_id,input_item_id,movement_type,quantity_delta,unit_cost,currency,occurred_at,
  client_mutation_id,request_hash,created_by_membership_id)
VALUES
 ('10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000071','receipt',25,12000,'IDR',now(),'10000000-0000-0000-0000-000000000137',repeat('3',64),'10000000-0000-0000-0000-000000000111'),
 ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000072','receipt',20,11000,'IDR',now(),'20000000-0000-0000-0000-000000000138',repeat('4',64),'20000000-0000-0000-0000-000000000222');

INSERT INTO audit_logs (tenant_id, action, resource_type) VALUES
  ('10000000-0000-0000-0000-000000000001', 'seed', 'tenant'),
  ('20000000-0000-0000-0000-000000000002', 'seed', 'tenant');

-- Resolve the authenticated user's memberships before a tenant has been selected.
BEGIN;
SET LOCAL ROLE app_runtime;
SELECT set_config('app.auth_issuer', 'https://issuer-one.example.test', true);
SELECT set_config('app.auth_subject', 'alpha-subject', true);

DO $bootstrap$
DECLARE user_count integer; membership_count integer; tenant_count integer;
BEGIN
  SELECT count(*) INTO user_count FROM app_users;
  SELECT count(*) INTO membership_count FROM tenant_memberships;
  SELECT count(*) INTO tenant_count FROM tenants;
  IF user_count <> 1 THEN
    RAISE EXCEPTION 'app_users self-scope failed: expected 1 row, got %', user_count;
  END IF;
  IF membership_count <> 1 THEN
    RAISE EXCEPTION 'Membership bootstrap failed: expected 1 row, got %', membership_count;
  END IF;
  IF tenant_count <> 1 THEN
    RAISE EXCEPTION 'Tenant bootstrap failed: expected 1 row, got %', tenant_count;
  END IF;
END;
$bootstrap$;
ROLLBACK;

BEGIN;
SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id', '10000000-0000-0000-0000-000000000001', true);

DO $tenant_read$
DECLARE visible_count integer; audit_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM farms;
  IF visible_count <> 1 THEN
    RAISE EXCEPTION 'RLS read isolation failed: expected 1 farm, got %', visible_count;
  END IF;
  SELECT count(*) INTO audit_count FROM audit_logs;
  IF audit_count <> 1 THEN
    RAISE EXCEPTION 'Audit tenant read isolation failed: expected 1 row, got %', audit_count;
  END IF;
END;
$tenant_read$;

DO $cross_tenant_write$
BEGIN
  BEGIN
    INSERT INTO farms (tenant_id, name)
    VALUES ('20000000-0000-0000-0000-000000000002', 'Unauthorized Beta Farm');
    RAISE EXCEPTION 'RLS write isolation failed: cross-tenant insert unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;
END;
$cross_tenant_write$;

-- Core cultivation records are lifecycle-managed; runtime cannot hard-delete them.
DO $core_delete_denied$
BEGIN
  IF has_table_privilege(current_user, 'tsrfarm.farms', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.plots', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.planting_cycles', 'DELETE') THEN
    RAISE EXCEPTION 'Runtime role must not hard-delete farms, plots, or planting cycles';
  END IF;
  BEGIN
    DELETE FROM farms WHERE false;
    RAISE EXCEPTION 'Farm DELETE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM plots WHERE false;
    RAISE EXCEPTION 'Plot DELETE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM planting_cycles WHERE false;
    RAISE EXCEPTION 'Planting cycle DELETE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$core_delete_denied$;

DO $audit_append_only$
BEGIN
  IF has_table_privilege(current_user, 'tsrfarm.audit_logs', 'UPDATE')
     OR has_table_privilege(current_user, 'tsrfarm.audit_logs', 'DELETE') THEN
    RAISE EXCEPTION 'Runtime role must not update or delete audit logs';
  END IF;
  BEGIN
    UPDATE audit_logs SET action='tampered' WHERE action='seed';
    RAISE EXCEPTION 'Audit UPDATE unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM audit_logs WHERE action='seed';
    RAISE EXCEPTION 'Audit DELETE unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;
END;
$audit_append_only$;

INSERT INTO audit_logs (tenant_id, action, resource_type)
VALUES ('10000000-0000-0000-0000-000000000001', 'runtime_append', 'test');

ROLLBACK;

-- Verify that no tenant context and no auth subject fail closed.
BEGIN;
SET LOCAL ROLE app_runtime;
DO $fail_closed$
DECLARE farm_count integer; user_count integer; membership_count integer;
BEGIN
  SELECT count(*) INTO farm_count FROM farms;
  SELECT count(*) INTO user_count FROM app_users;
  SELECT count(*) INTO membership_count FROM tenant_memberships;
  IF farm_count <> 0 OR user_count <> 0 OR membership_count <> 0 THEN
    RAISE EXCEPTION 'RLS fail-closed test failed: farms %, users %, memberships %',
      farm_count, user_count, membership_count;
  END IF;
END;
$fail_closed$;
ROLLBACK;

\echo 'Tenant RLS and identity bootstrap smoke tests passed.'
