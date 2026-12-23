-- Harvest receipt, stock depletion, sales posting and tenant isolation.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO tsrfarm.tenants(id,name,slug)
VALUES
 ('38000000-0000-0000-0000-000000000001','Stock Tenant A','stock-tenant-a'),
 ('38000000-0000-0000-0000-000000000002','Stock Tenant B','stock-tenant-b');
INSERT INTO tsrfarm.app_users(id,auth_subject,display_name)
VALUES ('38000000-0000-0000-0000-000000000010','stock-test-user','Stock Test User');
INSERT INTO tsrfarm.tenant_memberships(id,tenant_id,user_id,role,status)
VALUES ('38000000-0000-0000-0000-000000000020','38000000-0000-0000-0000-000000000001',
 '38000000-0000-0000-0000-000000000010','owner','active');
INSERT INTO tsrfarm.farms(id,tenant_id,name)
VALUES ('38000000-0000-0000-0000-000000000030','38000000-0000-0000-0000-000000000001','Stock Test Farm');
INSERT INTO tsrfarm.plots(id,tenant_id,farm_id,name)
VALUES ('38000000-0000-0000-0000-000000000040','38000000-0000-0000-0000-000000000001',
 '38000000-0000-0000-0000-000000000030','Stock Test Plot');
INSERT INTO tsrfarm.crops(id,code,name,is_active)
VALUES ('38000000-0000-0000-0000-000000000050','stock-test-crop','Stock Test Crop',true);
INSERT INTO tsrfarm.planting_cycles(id,tenant_id,plot_id,crop_id,name,status)
VALUES ('38000000-0000-0000-0000-000000000060','38000000-0000-0000-0000-000000000001',
 '38000000-0000-0000-0000-000000000040','38000000-0000-0000-0000-000000000050','Stock Cycle','active');
INSERT INTO tsrfarm.harvest_records(
 id,tenant_id,planting_cycle_id,harvested_at,quantity_gross,quantity_net,rejected_quantity,
 quantity_unit,recorded_by_membership_id,client_mutation_id,request_hash
) VALUES (
 '38000000-0000-0000-0000-000000000070','38000000-0000-0000-0000-000000000001',
 '38000000-0000-0000-0000-000000000060',now(),12,10,2,'kg',
 '38000000-0000-0000-0000-000000000020','38000000-0000-0000-0000-000000000071',repeat('a',64)
);

INSERT INTO tsrfarm.harvest_stock_lots(
 id,tenant_id,planting_cycle_id,harvest_record_id,lot_code,quantity_unit,
 quantity_received,quantity_available,client_mutation_id,request_hash,created_by_membership_id
) VALUES (
 '38000000-0000-0000-0000-000000000080','38000000-0000-0000-0000-000000000001',
 '38000000-0000-0000-0000-000000000060','38000000-0000-0000-0000-000000000070',
 'LOT-STOCK-001','kg',10,7,'38000000-0000-0000-0000-000000000081',repeat('b',64),
 '38000000-0000-0000-0000-000000000020'
);
INSERT INTO tsrfarm.harvest_stock_sales(
 id,tenant_id,planting_cycle_id,stock_lot_id,quantity,unit_price,total_amount,currency,
 buyer_name,sold_at,client_mutation_id,request_hash,recorded_by_membership_id
) VALUES (
 '38000000-0000-0000-0000-000000000090','38000000-0000-0000-0000-000000000001',
 '38000000-0000-0000-0000-000000000060','38000000-0000-0000-0000-000000000080',
 3,15000,45000,'IDR','Buyer A',now(),
 '38000000-0000-0000-0000-000000000091',repeat('c',64),
 '38000000-0000-0000-0000-000000000020'
);
INSERT INTO tsrfarm.harvest_stock_movements(
 tenant_id,planting_cycle_id,stock_lot_id,movement_type,quantity_delta,source_harvest_record_id,created_by_membership_id
) VALUES (
 '38000000-0000-0000-0000-000000000001','38000000-0000-0000-0000-000000000060',
 '38000000-0000-0000-0000-000000000080','receipt',10,
 '38000000-0000-0000-0000-000000000070','38000000-0000-0000-0000-000000000020'
);
INSERT INTO tsrfarm.harvest_stock_movements(
 tenant_id,planting_cycle_id,stock_lot_id,movement_type,quantity_delta,source_sale_id,created_by_membership_id
) VALUES (
 '38000000-0000-0000-0000-000000000001','38000000-0000-0000-0000-000000000060',
 '38000000-0000-0000-0000-000000000080','sale',-3,
 '38000000-0000-0000-0000-000000000090','38000000-0000-0000-0000-000000000020'
);
INSERT INTO tsrfarm.farm_ledger_entries(
 tenant_id,planting_cycle_id,entry_type,category,amount,currency,occurred_at,
 harvest_record_id,recorded_by_membership_id,client_mutation_id,request_hash
) VALUES (
 '38000000-0000-0000-0000-000000000001','38000000-0000-0000-0000-000000000060',
 'revenue','harvest-sale',45000,'IDR',now(),
 '38000000-0000-0000-0000-000000000070',
 '38000000-0000-0000-0000-000000000020',
 '38000000-0000-0000-0000-000000000092',repeat('d',64)
);

DO $stock_integrity$
DECLARE available numeric; movement_total numeric; ledger_total numeric;
BEGIN
 SELECT quantity_available INTO available FROM tsrfarm.harvest_stock_lots
 WHERE id='38000000-0000-0000-0000-000000000080';
 SELECT sum(quantity_delta) INTO movement_total FROM tsrfarm.harvest_stock_movements
 WHERE stock_lot_id='38000000-0000-0000-0000-000000000080';
 SELECT sum(amount) INTO ledger_total FROM tsrfarm.farm_ledger_entries
 WHERE harvest_record_id='38000000-0000-0000-0000-000000000070' AND category='harvest-sale';
 IF available<>7 OR movement_total<>7 OR ledger_total<>45000 THEN
   RAISE EXCEPTION 'Stock, movement and revenue ledger are not reconciled: %, %, %',available,movement_total,ledger_total;
 END IF;
 BEGIN
   UPDATE tsrfarm.harvest_stock_lots SET quantity_available=-1
   WHERE id='38000000-0000-0000-0000-000000000080';
   RAISE EXCEPTION 'Negative stock balance was accepted';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 IF NOT EXISTS (
   SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='tsrfarm' AND c.relname='harvest_stock_lots'
     AND c.relrowsecurity AND c.relforcerowsecurity
 ) OR NOT EXISTS (
   SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='tsrfarm' AND c.relname='harvest_stock_sales'
     AND c.relrowsecurity AND c.relforcerowsecurity
 ) OR NOT EXISTS (
   SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='tsrfarm' AND c.relname='harvest_stock_movements'
     AND c.relrowsecurity AND c.relforcerowsecurity
 ) THEN RAISE EXCEPTION 'Stock and sales tables must use forced tenant RLS'; END IF;
 IF has_table_privilege('app_runtime','harvest_stock_sales','UPDATE')
   OR has_table_privilege('app_runtime','harvest_stock_movements','UPDATE')
   OR has_table_privilege('app_runtime','harvest_stock_sales','DELETE')
   OR has_table_privilege('app_runtime','harvest_stock_movements','DELETE')
   OR NOT has_column_privilege('app_runtime','harvest_stock_lots','quantity_available','UPDATE')
 THEN RAISE EXCEPTION 'Stock and sales runtime grants are not least privilege'; END IF;
END;
$stock_integrity$;

SET LOCAL app.tenant_id='38000000-0000-0000-0000-000000000001';
SET LOCAL ROLE app_runtime;
DO $tenant_scope$
DECLARE v_count integer;
BEGIN
 SELECT count(*) INTO v_count FROM tsrfarm.harvest_stock_lots;
 IF v_count<>1 THEN RAISE EXCEPTION 'Tenant A cannot see its stock lot'; END IF;
 PERFORM set_config('app.tenant_id','38000000-0000-0000-0000-000000000002',true);
 SELECT count(*) INTO v_count FROM tsrfarm.harvest_stock_lots;
 IF v_count<>0 THEN RAISE EXCEPTION 'Tenant B can see Tenant A stock'; END IF;
 SELECT count(*) INTO v_count FROM tsrfarm.harvest_stock_sales;
 IF v_count<>0 THEN RAISE EXCEPTION 'Tenant B can see Tenant A sales'; END IF;
 SELECT count(*) INTO v_count FROM tsrfarm.harvest_stock_movements;
 IF v_count<>0 THEN RAISE EXCEPTION 'Tenant B can see Tenant A stock movements'; END IF;
END;
$tenant_scope$;
RESET ROLE;

ROLLBACK;
SELECT 'harvest_stock_and_sales_schema_checks_passed' AS result;
