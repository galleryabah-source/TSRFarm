\set ON_ERROR_STOP on
BEGIN;

-- Reconciliation contract for the first enabled CIME event path.
-- Fixtures are isolated in this transaction and rolled back at the end.

DO $baseline$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM tsrfarm.cime_care_task_completion_receipts receipt
    LEFT JOIN tsrfarm.cime_consumer_inbox inbox ON inbox.id=receipt.inbox_id
    LEFT JOIN tsrfarm.maintenance_outbox_events outbox ON outbox.id=receipt.event_id
    WHERE inbox.id IS NULL OR outbox.id IS NULL
  ) THEN
    RAISE EXCEPTION 'CIME reconciliation found an orphan receipt in the baseline database';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM tsrfarm.cime_consumer_inbox inbox
    LEFT JOIN tsrfarm.maintenance_outbox_events outbox
      ON outbox.id=inbox.event_id
     AND outbox.idempotency_key=inbox.idempotency_key
    WHERE outbox.id IS NULL
  ) THEN
    RAISE EXCEPTION 'CIME reconciliation found an inbox row without its matching outbox event';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM tsrfarm.cime_consumer_inbox inbox
    JOIN tsrfarm.maintenance_outbox_events outbox ON outbox.id=inbox.event_id
    WHERE inbox.event_type <> outbox.event_type
       OR inbox.schema_version <> outbox.schema_version
       OR inbox.payload IS DISTINCT FROM outbox.payload
  ) THEN
    RAISE EXCEPTION 'CIME reconciliation found an inbox/outbox event contract or payload mismatch';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM tsrfarm.maintenance_outbox_events outbox
    LEFT JOIN tsrfarm.cime_consumer_inbox inbox
      ON inbox.event_id=outbox.id AND inbox.idempotency_key=outbox.idempotency_key
    LEFT JOIN tsrfarm.cime_care_task_completion_receipts receipt
      ON receipt.event_id=outbox.id AND receipt.inbox_id=inbox.id
     AND receipt.idempotency_key=outbox.idempotency_key
    WHERE outbox.event_type='care_task.completed'
      AND outbox.status='delivered'
      AND (inbox.id IS NULL OR receipt.id IS NULL)
  ) THEN
    RAISE EXCEPTION 'CIME reconciliation found a delivered care-task event without its durable inbox and receipt';
  END IF;
END;
$baseline$;

DO $fixture$
DECLARE
  v_event uuid := '57000000-0000-4000-8000-000000000061';
  v_tenant uuid := '57000000-0000-4000-8000-000000000062';
  v_cycle uuid := '57000000-0000-4000-8000-000000000063';
  v_task uuid := '57000000-0000-4000-8000-000000000064';
  v_key text;
  v_inbox uuid;
  v_joined integer;
  v_orphans integer;
BEGIN
  v_key := 'care_task.completed:' || v_tenant::text || ':' || v_task::text;

  INSERT INTO tsrfarm.maintenance_outbox_events
    (id,event_type,aggregate_type,aggregate_id,schema_version,idempotency_key,payload,status,delivered_at)
  VALUES
    (v_event,'care_task.completed','care_task',v_task::text,1,v_key,
     jsonb_build_object('tenantId',v_tenant,'plantingCycleId',v_cycle,'careTaskId',v_task,'correlationId','reconciliation-smoke'),
     'delivered',clock_timestamp());

  INSERT INTO tsrfarm.cime_consumer_inbox
    (event_id,idempotency_key,event_type,schema_version,payload)
  VALUES
    (v_event,v_key,'care_task.completed',1,
     jsonb_build_object('tenantId',v_tenant,'plantingCycleId',v_cycle,'careTaskId',v_task,'correlationId','reconciliation-smoke'))
  RETURNING id INTO v_inbox;

  INSERT INTO tsrfarm.cime_care_task_completion_receipts
    (inbox_id,event_id,idempotency_key,tenant_id,planting_cycle_id,care_task_id)
  VALUES (v_inbox,v_event,v_key,v_tenant,v_cycle,v_task);

  SELECT count(*)::integer INTO v_joined
  FROM tsrfarm.maintenance_outbox_events outbox
  JOIN tsrfarm.cime_consumer_inbox inbox
    ON inbox.event_id=outbox.id AND inbox.idempotency_key=outbox.idempotency_key
  JOIN tsrfarm.cime_care_task_completion_receipts receipt
    ON receipt.event_id=outbox.id AND receipt.inbox_id=inbox.id
   AND receipt.idempotency_key=outbox.idempotency_key
  WHERE outbox.id=v_event
    AND outbox.status='delivered'
    AND outbox.event_type='care_task.completed'
    AND inbox.event_type=outbox.event_type
    AND inbox.schema_version=outbox.schema_version
    AND receipt.tenant_id=(outbox.payload->>'tenantId')::uuid
    AND receipt.planting_cycle_id=(outbox.payload->>'plantingCycleId')::uuid
    AND receipt.care_task_id=(outbox.payload->>'careTaskId')::uuid;

  IF v_joined <> 1 THEN
    RAISE EXCEPTION 'CIME reconciliation failed to join exactly one delivered outbox, inbox and receipt; joined %',v_joined;
  END IF;

  SELECT count(*)::integer INTO v_orphans
  FROM tsrfarm.cime_care_task_completion_receipts receipt
  LEFT JOIN tsrfarm.cime_consumer_inbox inbox ON inbox.id=receipt.inbox_id
  LEFT JOIN tsrfarm.maintenance_outbox_events outbox ON outbox.id=receipt.event_id
  WHERE receipt.event_id=v_event
    AND (inbox.id IS NULL OR outbox.id IS NULL
      OR inbox.event_id<>outbox.id
      OR inbox.idempotency_key<>outbox.idempotency_key);

  IF v_orphans <> 0 THEN
    RAISE EXCEPTION 'CIME reconciliation found % orphan or mismatched receipt rows',v_orphans;
  END IF;
END;
$fixture$;

ROLLBACK;
