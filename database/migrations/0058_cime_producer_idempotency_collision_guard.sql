-- TSRFARM
-- Migration: 0058_cime_producer_idempotency_collision_guard
-- Preserve migration 0056 and harden deterministic outbox-key replay validation.

BEGIN;

GRANT SELECT ON TABLE tsrfarm.maintenance_outbox_events TO cime_control_owner;

CREATE OR REPLACE FUNCTION tsrfarm.cime_enqueue_care_task_completed(
  p_tenant_id uuid,
  p_planting_cycle_id uuid,
  p_care_task_id uuid,
  p_correlation_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_event_id uuid;
  v_existing tsrfarm.maintenance_outbox_events%ROWTYPE;
BEGIN
  IF p_tenant_id IS NULL OR p_planting_cycle_id IS NULL
     OR p_care_task_id IS NULL OR p_correlation_id IS NULL
     OR length(p_correlation_id) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid care task completion event context'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM tsrfarm.care_tasks task
    JOIN tsrfarm.planting_cycles cycle
      ON cycle.id = task.planting_cycle_id
     AND cycle.tenant_id = task.tenant_id
    WHERE task.id = p_care_task_id
      AND task.tenant_id = p_tenant_id
      AND task.planting_cycle_id = p_planting_cycle_id
      AND task.status = 'completed'
  ) THEN
    RAISE EXCEPTION 'Care task completion event does not match a completed tenant task'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO tsrfarm.maintenance_outbox_events
    (event_type, aggregate_type, aggregate_id, schema_version, idempotency_key, payload)
  VALUES (
    'care_task.completed',
    'care_task',
    p_care_task_id::text,
    1,
    'care_task.completed:' || p_tenant_id::text || ':' || p_care_task_id::text,
    jsonb_build_object(
      'tenantId', p_tenant_id,
      'plantingCycleId', p_planting_cycle_id,
      'careTaskId', p_care_task_id,
      'correlationId', p_correlation_id
    )
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_event_id;

  IF v_event_id IS NULL THEN
    SELECT * INTO v_existing
    FROM tsrfarm.maintenance_outbox_events
    WHERE idempotency_key =
      'care_task.completed:' || p_tenant_id::text || ':' || p_care_task_id::text;

    IF NOT FOUND
       OR v_existing.event_type <> 'care_task.completed'
       OR v_existing.aggregate_type <> 'care_task'
       OR v_existing.aggregate_id <> p_care_task_id::text
       OR v_existing.schema_version <> 1
       OR v_existing.payload->>'tenantId' <> p_tenant_id::text
       OR v_existing.payload->>'plantingCycleId' <> p_planting_cycle_id::text
       OR v_existing.payload->>'careTaskId' <> p_care_task_id::text THEN
      RAISE EXCEPTION 'Care task completion idempotency key conflicts with a different outbox event'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN true;
END;
$function$;

ALTER FUNCTION tsrfarm.cime_enqueue_care_task_completed(uuid,uuid,uuid,text)
  OWNER TO cime_control_owner;

REVOKE ALL ON FUNCTION tsrfarm.cime_enqueue_care_task_completed(uuid,uuid,uuid,text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_enqueue_care_task_completed(uuid,uuid,uuid,text)
  TO app_runtime;

COMMIT;
