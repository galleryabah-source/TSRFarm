\set ON_ERROR_STOP on
BEGIN;

DO $rls$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='cime_care_task_completion_receipts'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'Tenant-owned CIME consumer receipts must ENABLE and FORCE RLS';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='tsrfarm' AND tablename='cime_care_task_completion_receipts'
      AND policyname='cime_consumer_receipt_service_access'
      AND roles @> ARRAY['cime_event_consumer']::name[]
  ) THEN
    RAISE EXCEPTION 'Dedicated CIME consumer RLS service policy is missing';
  END IF;
END;
$rls$;

DO $privileges$
BEGIN
  IF NOT has_table_privilege('cime_event_consumer','tsrfarm.cime_consumer_inbox','INSERT')
     OR NOT has_table_privilege('cime_event_consumer','tsrfarm.cime_consumer_inbox','SELECT')
     OR NOT has_table_privilege('cime_event_consumer','tsrfarm.cime_care_task_completion_receipts','INSERT')
     OR NOT has_table_privilege('cime_event_consumer','tsrfarm.cime_care_task_completion_receipts','SELECT') THEN
    RAISE EXCEPTION 'CIME consumer capability is missing required inbox privileges';
  END IF;
  IF has_table_privilege('app_runtime','tsrfarm.cime_consumer_inbox','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.cime_care_task_completion_receipts','INSERT')
     OR has_table_privilege('cime_monitor_worker','tsrfarm.cime_consumer_inbox','INSERT')
     OR has_table_privilege('cime_monitor_worker','tsrfarm.cime_care_task_completion_receipts','INSERT') THEN
    RAISE EXCEPTION 'API runtime or monitor worker unexpectedly has consumer inbox privileges';
  END IF;
  IF has_table_privilege('cime_event_consumer','tsrfarm.maintenance_outbox_events','SELECT')
     OR has_table_privilege('cime_event_consumer','tsrfarm.maintenance_outbox_events','INSERT')
     OR has_table_privilege('cime_event_consumer','tsrfarm.maintenance_outbox_events','UPDATE') THEN
    RAISE EXCEPTION 'Consumer capability must not access the producer outbox';
  END IF;
END;
$privileges$;

DO $idempotency$
DECLARE
  inbox_id uuid;
  duplicate_count integer;
  receipt_count integer;
BEGIN
  INSERT INTO tsrfarm.cime_consumer_inbox
    (event_id,idempotency_key,event_type,schema_version,payload)
  VALUES (
    '57000000-0000-4000-8000-000000000001',
    'care_task.completed:57000000-0000-4000-8000-000000000002:57000000-0000-4000-8000-000000000004',
    'care_task.completed',1,
    jsonb_build_object(
      'tenantId','57000000-0000-4000-8000-000000000002',
      'plantingCycleId','57000000-0000-4000-8000-000000000003',
      'careTaskId','57000000-0000-4000-8000-000000000004',
      'correlationId','cime-consumer-smoke'
    )
  )
  ON CONFLICT DO NOTHING
  RETURNING id INTO inbox_id;

  IF inbox_id IS NULL THEN RAISE EXCEPTION 'First inbox delivery was not inserted'; END IF;

  INSERT INTO tsrfarm.cime_care_task_completion_receipts
    (inbox_id,event_id,idempotency_key,tenant_id,planting_cycle_id,care_task_id)
  VALUES (
    inbox_id,
    '57000000-0000-4000-8000-000000000001',
    'care_task.completed:57000000-0000-4000-8000-000000000002:57000000-0000-4000-8000-000000000004',
    '57000000-0000-4000-8000-000000000002',
    '57000000-0000-4000-8000-000000000003',
    '57000000-0000-4000-8000-000000000004'
  );

  INSERT INTO tsrfarm.cime_consumer_inbox
    (event_id,idempotency_key,event_type,schema_version,payload)
  VALUES (
    '57000000-0000-4000-8000-000000000001',
    'care_task.completed:57000000-0000-4000-8000-000000000002:57000000-0000-4000-8000-000000000004',
    'care_task.completed',1,
    jsonb_build_object(
      'tenantId','57000000-0000-4000-8000-000000000002',
      'plantingCycleId','57000000-0000-4000-8000-000000000003',
      'careTaskId','57000000-0000-4000-8000-000000000004',
      'correlationId','cime-consumer-smoke'
    )
  )
  ON CONFLICT DO NOTHING;

  SELECT count(*)::integer INTO duplicate_count
  FROM tsrfarm.cime_consumer_inbox
  WHERE idempotency_key = 'care_task.completed:57000000-0000-4000-8000-000000000002:57000000-0000-4000-8000-000000000004';
  SELECT count(*)::integer INTO receipt_count
  FROM tsrfarm.cime_care_task_completion_receipts
  WHERE idempotency_key = 'care_task.completed:57000000-0000-4000-8000-000000000002:57000000-0000-4000-8000-000000000004';

  IF duplicate_count <> 1 OR receipt_count <> 1 THEN
    RAISE EXCEPTION 'Duplicate delivery created duplicate durable side effects: inbox %, receipt %', duplicate_count, receipt_count;
  END IF;
END;
$idempotency$;

DO $atomic_persistence$
DECLARE
  v_event uuid := '57000000-0000-4000-8000-000000000031';
  v_inbox uuid;
  v_failed boolean := false;
BEGIN
  BEGIN
    INSERT INTO tsrfarm.cime_consumer_inbox
      (event_id,idempotency_key,event_type,schema_version,payload)
    VALUES
      (v_event,
       'care_task.completed:57000000-0000-4000-8000-000000000032:57000000-0000-4000-8000-000000000033',
       'care_task.completed',1,
       jsonb_build_object(
         'tenantId','57000000-0000-4000-8000-000000000032',
         'plantingCycleId','57000000-0000-4000-8000-000000000034',
         'careTaskId','57000000-0000-4000-8000-000000000033',
         'correlationId','atomic-persistence-negative-test'))
    RETURNING id INTO v_inbox;

    -- Deliberately reference a different event. The FK violation must roll
    -- back the preceding inbox insert in the same consumer transaction.
    INSERT INTO tsrfarm.cime_care_task_completion_receipts
      (inbox_id,event_id,idempotency_key,tenant_id,planting_cycle_id,care_task_id)
    VALUES
      (v_inbox,'57000000-0000-4000-8000-000000000035',
       'care_task.completed:57000000-0000-4000-8000-000000000032:57000000-0000-4000-8000-000000000033',
       '57000000-0000-4000-8000-000000000032',
       '57000000-0000-4000-8000-000000000034',
       '57000000-0000-4000-8000-000000000033');
  EXCEPTION WHEN foreign_key_violation THEN
    v_failed := true;
  END;

  IF NOT v_failed THEN
    RAISE EXCEPTION 'Invalid receipt identity unexpectedly committed';
  END IF;
  IF EXISTS (SELECT 1 FROM tsrfarm.cime_consumer_inbox WHERE event_id=v_event) THEN
    RAISE EXCEPTION 'Inbox insert survived failed receipt persistence; consumer transaction is not atomic';
  END IF;
END;
$atomic_persistence$;

ROLLBACK;
