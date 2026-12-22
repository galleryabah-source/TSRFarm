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


DO $completion_checklist_contract$
DECLARE
  stored_checklist jsonb;
BEGIN
  SELECT completion_checklist INTO stored_checklist
  FROM tsrfarm.care_tasks
  WHERE id='26000000-0000-0000-0000-000000000070';

  IF stored_checklist IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'New care tasks must default to an empty structured checklist';
  END IF;

  UPDATE tsrfarm.care_tasks
  SET completion_checklist='["instruction_followed","result_verified"]'::jsonb
  WHERE id='26000000-0000-0000-0000-000000000070';

  SELECT completion_checklist INTO stored_checklist
  FROM tsrfarm.care_tasks
  WHERE id='26000000-0000-0000-0000-000000000070';

  IF stored_checklist IS DISTINCT FROM '["instruction_followed","result_verified"]'::jsonb THEN
    RAISE EXCEPTION 'Structured completion checklist did not persist as JSONB';
  END IF;

  BEGIN
    UPDATE tsrfarm.care_tasks
    SET completion_checklist='{"invalid":"object"}'::jsonb
    WHERE id='26000000-0000-0000-0000-000000000070';
    RAISE EXCEPTION 'Non-array completion checklist was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE tsrfarm.care_tasks
    SET completion_checklist=jsonb_build_array(repeat('x',4096))
    WHERE id='26000000-0000-0000-0000-000000000070';
    RAISE EXCEPTION 'Oversized completion checklist was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$completion_checklist_contract$;


INSERT INTO tsrfarm.care_task_media_assets(
 id,tenant_id,planting_cycle_id,care_task_id,storage_bucket,storage_path,
 content_type,size_bytes,caption,created_by_membership_id
) VALUES (
 '26000000-0000-0000-0000-000000000110',
 '26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060',
 '26000000-0000-0000-0000-000000000070',
 'tsrfarm-private-evidence',
 'tenants/26000000-0000-0000-0000-000000000001/cycles/26000000-0000-0000-0000-000000000060/care-tasks/26000000-0000-0000-0000-000000000070/26000000-0000-0000-0000-000000000110.jpg',
 'image/jpeg',1024,'Before maintenance photo',
 '26000000-0000-0000-0000-000000000020'
);


INSERT INTO tsrfarm.care_task_media_upload_intents(
 id,tenant_id,planting_cycle_id,care_task_id,storage_bucket,storage_path,
 content_type,expected_size_bytes,caption,created_by_membership_id,expires_at
) VALUES (
 '26000000-0000-0000-0000-000000000120',
 '26000000-0000-0000-0000-000000000001',
 '26000000-0000-0000-0000-000000000060',
 '26000000-0000-0000-0000-000000000070',
 'tsrfarm-private-evidence',
 'tenants/26000000-0000-0000-0000-000000000001/cycles/26000000-0000-0000-0000-000000000060/care-tasks/26000000-0000-0000-0000-000000000070/26000000-0000-0000-0000-000000000120.jpg',
 'image/jpeg',1024,'Pending upload test',
 '26000000-0000-0000-0000-000000000020',clock_timestamp()+interval '10 minutes'
);

DO $care_task_media_constraints$
BEGIN
  BEGIN
    INSERT INTO tsrfarm.care_task_media_assets(
      id,tenant_id,planting_cycle_id,care_task_id,storage_bucket,storage_path,
      content_type,size_bytes,created_by_membership_id
    ) VALUES (
      '26000000-0000-0000-0000-000000000111',
      '26000000-0000-0000-0000-000000000001',
      '26000000-0000-0000-0000-000000000060',
      '26000000-0000-0000-0000-000000000070',
      'tsrfarm-private-evidence',
      'tenants/26000000-0000-0000-0000-000000000001/cycles/26000000-0000-0000-0000-000000000060/care-tasks/26000000-0000-0000-0000-000000000070/invalid.gif',
      'image/gif',1024,'26000000-0000-0000-0000-000000000020'
    );
    RAISE EXCEPTION 'Unsupported media content type was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO tsrfarm.care_task_media_assets(
      id,tenant_id,planting_cycle_id,care_task_id,storage_bucket,storage_path,
      content_type,size_bytes,created_by_membership_id
    ) VALUES (
      '26000000-0000-0000-0000-000000000113',
      '26000000-0000-0000-0000-000000000001',
      '26000000-0000-0000-0000-000000000060',
      '26000000-0000-0000-0000-000000000070',
      'public-evidence',
      'tenants/26000000-0000-0000-0000-000000000001/cycles/26000000-0000-0000-0000-000000000060/care-tasks/26000000-0000-0000-0000-000000000070/26000000-0000-0000-0000-000000000113.jpg',
      'image/jpeg',1024,'26000000-0000-0000-0000-000000000020'
    );
    RAISE EXCEPTION 'Public storage bucket was accepted for field evidence';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO tsrfarm.care_task_media_assets(
      id,tenant_id,planting_cycle_id,care_task_id,storage_bucket,storage_path,
      content_type,size_bytes,created_by_membership_id
    ) VALUES (
      '26000000-0000-0000-0000-000000000112',
      '26000000-0000-0000-0000-000000000001',
      '26000000-0000-0000-0000-000000000060',
      '26000000-0000-0000-0000-000000000070',
      'tsrfarm-private-evidence',
      'tenants/26000000-0000-0000-0000-000000000001/cycles/26000000-0000-0000-0000-000000000060/care-tasks/26000000-0000-0000-0000-000000000070/oversized.jpg',
      'image/jpeg',5242881,'26000000-0000-0000-0000-000000000020'
    );
    RAISE EXCEPTION 'Media larger than 5 MiB was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$care_task_media_constraints$;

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

DO $harvest_quantity_reconciliation$
BEGIN
  BEGIN
    INSERT INTO tsrfarm.harvest_records(
      id,tenant_id,planting_cycle_id,harvested_at,quantity_gross,quantity_net,
      rejected_quantity,quantity_unit,recorded_by_membership_id,client_mutation_id
    ) VALUES (
      '26000000-0000-0000-0000-000000000092',
      '26000000-0000-0000-0000-000000000001',
      '26000000-0000-0000-0000-000000000060',
      '2026-12-21T09:30:00+07:00',12,10,4,'kg',
      '26000000-0000-0000-0000-000000000020',
      '26000000-0000-0000-0000-000000000093'
    );
    RAISE EXCEPTION 'Harvest accepted net plus rejected quantities greater than gross';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$harvest_quantity_reconciliation$;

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
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='care_task_media_assets'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN RAISE EXCEPTION 'care_task_media_assets must have ENABLE and FORCE RLS'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='care_task_media_upload_intents'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN RAISE EXCEPTION 'care_task_media_upload_intents must have ENABLE and FORCE RLS'; END IF;
  IF NOT has_column_privilege('app_runtime','care_task_media_upload_intents','consumed_at','UPDATE')
    OR has_column_privilege('app_runtime','care_task_media_upload_intents','storage_path','UPDATE')
    OR has_table_privilege('app_runtime','care_task_media_upload_intents','DELETE') THEN
    RAISE EXCEPTION 'Upload intents must permit only consumed_at updates and no deletes';
  END IF;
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
  SELECT count(*) INTO v_count FROM tsrfarm.care_task_activities;
  IF v_count <> 1 THEN RAISE EXCEPTION 'Runtime cannot see tenant A care-task activity'; END IF;
  SELECT count(*) INTO v_count FROM tsrfarm.care_task_media_assets;
  IF v_count <> 1 THEN RAISE EXCEPTION 'Runtime cannot see tenant A care task media'; END IF;
  SELECT count(*) INTO v_count FROM tsrfarm.care_task_media_upload_intents;
  IF v_count <> 1 THEN RAISE EXCEPTION 'Runtime cannot see tenant A upload intent'; END IF;
  PERFORM set_config('app.tenant_id','26000000-0000-0000-0000-000000000002',true);
  SELECT count(*) INTO v_count FROM tsrfarm.care_task_activities;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Runtime can see another tenant care-task activity'; END IF;
  SELECT count(*) INTO v_count FROM tsrfarm.care_task_media_assets;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Runtime can see another tenant care task media'; END IF;
  SELECT count(*) INTO v_count FROM tsrfarm.care_task_media_upload_intents;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Runtime can see another tenant upload intent'; END IF;
END;
$runtime_scope$;
RESET ROLE;

ROLLBACK;
SELECT 'care_treatment_harvest_economics_schema_checks_passed' AS result;
