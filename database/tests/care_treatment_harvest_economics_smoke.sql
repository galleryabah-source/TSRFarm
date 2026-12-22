-- Core operational lifecycle schema, tenant isolation and append-only contract.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO tsrfarm.tenants(id,name,slug)
VALUES
 ('26000000-0000-0000-0000-000000000001','TSRFarm Ops Tenant A','tsrfarm-ops-a'),
 ('26000000-0000-0000-0000-000000000002','TSRFarm Ops Tenant B','tsrfarm-ops-b');
INSERT INTO tsrfarm.app_users(id,auth_subject,display_name)
VALUES ('26000000-0000-0000-0000-000000000010','tsrfarm-ops-test-user','Ops Test User');
INSERT INTO tsrfarm.tenant_memberships(id,tenant_id,user_id,role,status)
VALUES
 ('26000000-0000-0000-0000-000000000020','26000000-0000-0000-0000-000000000001','26000000-0000-0000-0000-000000000010','owner','active');
INSERT INTO tsrfarm.farms(id,tenant_id,name)
VALUES ('26000000-0000-0000-0000-000000000030','26000000-0000-0000-0000-000000000001','Ops Test Farm');
INSERT INTO tsrfarm.plots(id,tenant_id,farm_id,name)
VALUES
 ('26000000-0000-0000-0000-000000000040','26000000-0000-0000-0000-000000000001','26000000-0000-0000-0000-000000000030','Plot A'),
 ('26000000-0000-0000-0000-000000000041','26000000-0000-0000-0000-000000000001','26000000-0000-0000-0000-000000000030','Plot B');
INSERT INTO tsrfarm.crops(id,code,name,is_active)
VALUES ('26000000-0000-0000-0000-000000000050','ops-test-crop','Ops Test Crop',true);
INSERT INTO tsrfarm.planting_cycles(id,tenant_id,plot_id,crop_id,name,status)
VALUES
 ('26000000-0000-0000-0000-000000000060','26000000-0000-0000-0000-000000000001','26000000-0000-0000-0000-000000000040','26000000-0000-0000-0000-000000000050','Cycle A','active'),
 ('26000000-0000-0000-0000-000000000061','26000000-0000-0000-0000-000000000001','26000000-0000-0000-0000-000000000041','26000000-0000-0000-0000-000000000050','Cycle B','active');

INSERT INTO tsrfarm.care_tasks(
 id,tenant_id,planting_cycle_id,task_type,title,status,created_by_membership_id,
 client_mutation_id,request_hash
) VALUES (
 '26000000-0000-0000-0000-000000000070','26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060','watering','Watering cycle A','open',
 '26000000-0000-0000-0000-000000000020',
 '26000000-0000-0000-0000-000000000071',repeat('a',64)
);

INSERT INTO tsrfarm.treatment_records(
 id,tenant_id,planting_cycle_id,care_task_id,treatment_class,material_name,
 applied_at,applied_by_membership_id,client_mutation_id
) VALUES (
 '26000000-0000-0000-0000-000000000080','26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060','26000000-0000-0000-0000-000000000070',
 'nutrient','Compost','2026-12-21T08:00:00+07:00',
 '26000000-0000-0000-0000-000000000020','26000000-0000-0000-0000-000000000081'
);

INSERT INTO tsrfarm.harvest_records(
 id,tenant_id,planting_cycle_id,harvested_at,quantity_gross,quantity_net,
 quantity_unit,recorded_by_membership_id,client_mutation_id
) VALUES (
 '26000000-0000-0000-0000-000000000090','26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060','2026-12-21T09:00:00+07:00',
 10,9,'kg','26000000-0000-0000-0000-000000000020','26000000-0000-0000-0000-000000000091'
);

DO $harvest_quantity_breakdown$
BEGIN
  BEGIN
    UPDATE tsrfarm.harvest_records
    SET quantity_net=9,rejected_quantity=2
    WHERE id='26000000-0000-0000-0000-000000000090';
    RAISE EXCEPTION 'Net plus rejected quantity exceeding gross was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$harvest_quantity_breakdown$;

INSERT INTO tsrfarm.farm_ledger_entries(
 id,tenant_id,planting_cycle_id,entry_type,category,amount,currency,occurred_at,
 harvest_record_id,recorded_by_membership_id,client_mutation_id
) VALUES (
 '26000000-0000-0000-0000-000000000100','26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060','revenue','harvest-sale',150000,'IDR',
 '2026-12-21T10:00:00+07:00','26000000-0000-0000-0000-000000000090',
 '26000000-0000-0000-0000-000000000020','26000000-0000-0000-0000-000000000101'
);


-- A cancellation is a terminal, reason-bearing transition with immutable history.
UPDATE tsrfarm.care_tasks
SET status='cancelled',cancelled_at=clock_timestamp(),
    cancelled_by_membership_id='26000000-0000-0000-0000-000000000020',
    cancellation_reason='Weather conditions changed; task no longer required.'
WHERE id='26000000-0000-0000-0000-000000000070';
INSERT INTO tsrfarm.care_task_activities(
 tenant_id,planting_cycle_id,care_task_id,event_type,from_status,to_status,reason,actor_membership_id
) VALUES (
 '26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060',
 '26000000-0000-0000-0000-000000000070',
 'cancelled','open','cancelled',
 'Weather conditions changed; task no longer required.',
 '26000000-0000-0000-0000-000000000020'
);

DO $cancellation_constraints$
BEGIN
  BEGIN
    INSERT INTO tsrfarm.care_tasks(
      tenant_id,planting_cycle_id,task_type,title,status,created_by_membership_id
    ) VALUES (
      '26000000-0000-0000-0000-000000000001',
      '26000000-0000-0000-0000-000000000060',
      'watering','Cancelled without reason','cancelled',
      '26000000-0000-0000-0000-000000000020'
    );
    RAISE EXCEPTION 'Cancelled task without actor, timestamp and reason was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  BEGIN
    INSERT INTO tsrfarm.care_task_activities(
      tenant_id,planting_cycle_id,care_task_id,event_type,from_status,to_status,actor_membership_id
    ) VALUES (
      '26000000-0000-0000-0000-000000000001',
      '26000000-0000-0000-0000-000000000060',
      '26000000-0000-0000-0000-000000000070',
      'cancelled','open','cancelled',
      '26000000-0000-0000-0000-000000000020'
    );
    RAISE EXCEPTION 'Cancellation activity without reason was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$cancellation_constraints$;

DO $cross_cycle_guards$
BEGIN
  BEGIN
    INSERT INTO tsrfarm.treatment_records(
      tenant_id,planting_cycle_id,care_task_id,treatment_class,material_name,
      applied_at,applied_by_membership_id
    ) VALUES (
      '26000000-0000-0000-0000-000000000001',
      '26000000-0000-0000-0000-000000000061',
      '26000000-0000-0000-0000-000000000070',
      'nutrient','Invalid cross-cycle treatment',now(),
      '26000000-0000-0000-0000-000000000020'
    );
    RAISE EXCEPTION 'Treatment accepted a care task from another planting cycle';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO tsrfarm.farm_ledger_entries(
      tenant_id,planting_cycle_id,entry_type,category,amount,occurred_at,
      harvest_record_id,recorded_by_membership_id
    ) VALUES (
      '26000000-0000-0000-0000-000000000001',
      '26000000-0000-0000-0000-000000000061',
      'revenue','invalid-cross-cycle',1,now(),
      '26000000-0000-0000-0000-000000000090',
      '26000000-0000-0000-0000-000000000020'
    );
    RAISE EXCEPTION 'Ledger accepted a harvest from another planting cycle';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;
END;
$cross_cycle_guards$;

DO $care_task_state_constraints$
BEGIN
  BEGIN
    INSERT INTO tsrfarm.care_tasks(
      tenant_id,planting_cycle_id,task_type,title,status,assigned_membership_id,created_by_membership_id
    ) VALUES (
      '26000000-0000-0000-0000-000000000001',
      '26000000-0000-0000-0000-000000000060',
      'watering','Invalid in-progress task','in_progress',
      '26000000-0000-0000-0000-000000000020',
      '26000000-0000-0000-0000-000000000020'
    );
    RAISE EXCEPTION 'In-progress task without started_at was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$care_task_state_constraints$;

-- Sales order consumes inventory and posts exactly one revenue entry.
SET LOCAL app.tenant_id = '26000000-0000-0000-0000-000000000001';
INSERT INTO tsrfarm.inventory_lots(
 id,tenant_id,planting_cycle_id,harvest_record_id,received_quantity,quantity_unit,received_at,
 created_by_membership_id,client_mutation_id,request_hash
) VALUES (
 '26000000-0000-0000-0000-000000000110','26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060','26000000-0000-0000-0000-000000000090',
 9,'kg','2026-12-21T09:00:00+07:00','26000000-0000-0000-0000-000000000020',
 '26000000-0000-0000-0000-000000000111',repeat('b',64)
);
INSERT INTO tsrfarm.inventory_movements(
 tenant_id,planting_cycle_id,inventory_lot_id,movement_type,quantity,quantity_unit,occurred_at,
 reference_type,reference_id,recorded_by_membership_id,client_mutation_id
) VALUES (
 '26000000-0000-0000-0000-000000000001','26000000-0000-0000-0000-000000000060',
 '26000000-0000-0000-0000-000000000110','receipt',9,'kg','2026-12-21T09:00:00+07:00',
 'harvest','26000000-0000-0000-0000-000000000090',
 '26000000-0000-0000-0000-000000000020','26000000-0000-0000-0000-000000000112'
);
INSERT INTO tsrfarm.sales_orders(
 id,tenant_id,planting_cycle_id,customer_name,currency,sold_at,recorded_by_membership_id,client_mutation_id,request_hash
) VALUES (
 '26000000-0000-0000-0000-000000000120','26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060','Pelanggan Uji','IDR','2026-12-21T11:00:00+07:00',
 '26000000-0000-0000-0000-000000000020','26000000-0000-0000-0000-000000000121',repeat('c',64)
);
INSERT INTO tsrfarm.sales_order_items(
 id,tenant_id,planting_cycle_id,sales_order_id,inventory_lot_id,quantity,quantity_unit,unit_price
) VALUES (
 '26000000-0000-0000-0000-000000000122','26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060','26000000-0000-0000-0000-000000000120',
 '26000000-0000-0000-0000-000000000110',5,'kg',20000
);
INSERT INTO tsrfarm.inventory_movements(
 tenant_id,planting_cycle_id,inventory_lot_id,movement_type,quantity,quantity_unit,occurred_at,
 reference_type,reference_id,recorded_by_membership_id,client_mutation_id,sales_order_id,sales_order_item_id
) VALUES (
 '26000000-0000-0000-0000-000000000001','26000000-0000-0000-0000-000000000060',
 '26000000-0000-0000-0000-000000000110','sale',5,'kg','2026-12-21T11:00:00+07:00',
 'sale','26000000-0000-0000-0000-000000000120','26000000-0000-0000-0000-000000000020',
 '26000000-0000-0000-0000-000000000123','26000000-0000-0000-0000-000000000120',
 '26000000-0000-0000-0000-000000000122'
);
INSERT INTO tsrfarm.farm_ledger_entries(
 id,tenant_id,planting_cycle_id,entry_type,category,amount,currency,occurred_at,sales_order_id,
 recorded_by_membership_id,client_mutation_id,request_hash
) VALUES (
 '26000000-0000-0000-0000-000000000124','26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060','revenue','sales',100000,'IDR','2026-12-21T11:00:00+07:00',
 '26000000-0000-0000-0000-000000000120','26000000-0000-0000-0000-000000000020',
 '26000000-0000-0000-0000-000000000125',repeat('c',64)
);
INSERT INTO tsrfarm.sales_payments(
 tenant_id,planting_cycle_id,sales_order_id,amount,currency,paid_at,payment_method,
 recorded_by_membership_id,client_mutation_id,request_hash
) VALUES (
 '26000000-0000-0000-0000-000000000001','26000000-0000-0000-0000-000000000060',
 '26000000-0000-0000-0000-000000000120',30000,'IDR','2026-12-21T12:00:00+07:00','cash',
 '26000000-0000-0000-0000-000000000020','26000000-0000-0000-0000-000000000126',repeat('d',64)
);

DO $sales_invariants$
DECLARE v_balance numeric(18,6); v_total numeric(18,2); v_paid numeric(18,2);
BEGIN
 SELECT sum(CASE WHEN movement_type IN ('receipt','adjustment_in') THEN quantity ELSE -quantity END)
 INTO v_balance FROM tsrfarm.inventory_movements
 WHERE tenant_id='26000000-0000-0000-0000-000000000001'
   AND inventory_lot_id='26000000-0000-0000-0000-000000000110';
 SELECT sum(line_total) INTO v_total FROM tsrfarm.sales_order_items
 WHERE tenant_id='26000000-0000-0000-0000-000000000001'
   AND sales_order_id='26000000-0000-0000-0000-000000000120';
 SELECT sum(amount) INTO v_paid FROM tsrfarm.sales_payments
 WHERE tenant_id='26000000-0000-0000-0000-000000000001'
   AND sales_order_id='26000000-0000-0000-0000-000000000120';
 IF v_balance <> 4 OR v_total <> 100000 OR v_paid <> 30000 THEN
   RAISE EXCEPTION 'Sales, stock or receivable projection is incorrect: stock %, total %, paid %',v_balance,v_total,v_paid;
 END IF;
 IF (SELECT count(*) FROM tsrfarm.farm_ledger_entries
     WHERE tenant_id='26000000-0000-0000-0000-000000000001'
       AND sales_order_id='26000000-0000-0000-0000-000000000120') <> 1 THEN
   RAISE EXCEPTION 'A sales order must post exactly one ledger revenue entry';
 END IF;
 BEGIN
   INSERT INTO tsrfarm.sales_payments(
     tenant_id,planting_cycle_id,sales_order_id,amount,currency,paid_at,payment_method,
     recorded_by_membership_id,client_mutation_id,request_hash
   ) VALUES (
     '26000000-0000-0000-0000-000000000001','26000000-0000-0000-0000-000000000060',
     '26000000-0000-0000-0000-000000000120',70001,'IDR',now(),'cash',
     '26000000-0000-0000-0000-000000000020','26000000-0000-0000-0000-000000000127',repeat('e',64)
   );
   RAISE EXCEPTION 'Overpayment was accepted';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 BEGIN
   INSERT INTO tsrfarm.inventory_movements(
     tenant_id,planting_cycle_id,inventory_lot_id,movement_type,quantity,quantity_unit,occurred_at,
     reference_type,reference_id,recorded_by_membership_id,client_mutation_id,sales_order_id,sales_order_item_id
   ) VALUES (
     '26000000-0000-0000-0000-000000000001','26000000-0000-0000-0000-000000000060',
     '26000000-0000-0000-0000-000000000110','sale',1,'kg',now(),'sale',
     '26000000-0000-0000-0000-000000000120','26000000-0000-0000-0000-000000000020',
     '26000000-0000-0000-0000-000000000128','26000000-0000-0000-0000-000000000120',
     '26000000-0000-0000-0000-000000000129' );
   RAISE EXCEPTION 'Stock movement quantity diverging from sales line was accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL;
 END;
END;
$sales_invariants$;

-- The deferred finalization guard rejects a committed order without lines,
-- stock movements and its single ledger revenue entry.
DO $sales_completion_guard_test$
BEGIN
  BEGIN
    INSERT INTO tsrfarm.sales_orders(
      tenant_id,planting_cycle_id,customer_name,currency,sold_at,
      recorded_by_membership_id,client_mutation_id,request_hash
    ) VALUES (
      '26000000-0000-0000-0000-000000000001',
      '26000000-0000-0000-0000-000000000060',
      'Pesanan tidak lengkap','IDR',now(),
      '26000000-0000-0000-0000-000000000020',
      '26000000-0000-0000-0000-000000000130',repeat('f',64)
    );
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Incomplete sales order was committed';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$sales_completion_guard_test$;

DO $tenant_rls_assertion$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='care_tasks'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN RAISE EXCEPTION 'care_tasks must have ENABLE and FORCE RLS'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='treatment_records'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN RAISE EXCEPTION 'treatment_records must have ENABLE and FORCE RLS'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='harvest_records'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN RAISE EXCEPTION 'harvest_records must have ENABLE and FORCE RLS'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='farm_ledger_entries'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN RAISE EXCEPTION 'farm_ledger_entries must have ENABLE and FORCE RLS'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='care_task_activities'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN RAISE EXCEPTION 'care_task_activities must have ENABLE and FORCE RLS'; END IF;
  IF has_table_privilege('app_runtime','treatment_records','UPDATE')
    OR has_table_privilege('app_runtime','harvest_records','UPDATE')
    OR has_table_privilege('app_runtime','farm_ledger_entries','UPDATE')
    OR has_table_privilege('app_runtime','treatment_records','DELETE')
    OR has_table_privilege('app_runtime','harvest_records','DELETE')
    OR has_table_privilege('app_runtime','farm_ledger_entries','DELETE')
    OR has_table_privilege('app_runtime','care_task_activities','UPDATE')
    OR has_table_privilege('app_runtime','care_task_activities','DELETE') THEN
    RAISE EXCEPTION 'Append-only operational records are mutable by app_runtime';
  END IF;
END;
$tenant_rls_assertion$;

SET LOCAL app.tenant_id = '26000000-0000-0000-0000-000000000001';
SET LOCAL ROLE app_runtime;
DO $runtime_scope$
DECLARE v_count integer;
BEGIN
  SELECT count(*) INTO v_count FROM tsrfarm.care_tasks;
  IF v_count <> 1 THEN RAISE EXCEPTION 'Runtime cannot see tenant A care task'; END IF;
  PERFORM set_config('app.tenant_id','26000000-0000-0000-0000-000000000002',true);
  SELECT count(*) INTO v_count FROM tsrfarm.care_tasks;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Runtime can see another tenant care task'; END IF;
  PERFORM set_config('app.tenant_id','26000000-0000-0000-0000-000000000001',true);
  SELECT count(*) INTO v_count FROM tsrfarm.sales_orders;
  IF v_count <> 1 THEN RAISE EXCEPTION 'Runtime cannot see tenant A sales order'; END IF;
  SELECT count(*) INTO v_count FROM tsrfarm.sales_order_items;
  IF v_count <> 1 THEN RAISE EXCEPTION 'Runtime cannot see tenant A sales line'; END IF;
  SELECT count(*) INTO v_count FROM tsrfarm.sales_payments;
  IF v_count <> 1 THEN RAISE EXCEPTION 'Runtime cannot see tenant A payment'; END IF;
  PERFORM set_config('app.tenant_id','26000000-0000-0000-0000-000000000002',true);
  SELECT count(*) INTO v_count FROM tsrfarm.sales_orders;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Runtime can see another tenant sales order'; END IF;
  SELECT count(*) INTO v_count FROM tsrfarm.sales_order_items;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Runtime can see another tenant sales line'; END IF;
  SELECT count(*) INTO v_count FROM tsrfarm.sales_payments;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Runtime can see another tenant payment'; END IF;
  PERFORM set_config('app.tenant_id','26000000-0000-0000-0000-000000000001',true);
  SELECT count(*) INTO v_count FROM tsrfarm.care_task_activities;
  IF v_count <> 1 THEN RAISE EXCEPTION 'Runtime cannot see tenant A care-task activity'; END IF;
  PERFORM set_config('app.tenant_id','26000000-0000-0000-0000-000000000002',true);
  SELECT count(*) INTO v_count FROM tsrfarm.care_task_activities;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Runtime can see another tenant care-task activity'; END IF;
END;
$runtime_scope$;
RESET ROLE;

ROLLBACK;
SELECT 'care_treatment_harvest_economics_schema_checks_passed' AS result;
