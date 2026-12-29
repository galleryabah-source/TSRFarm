-- TSRFARM
-- Migration: 0056_cime_care_task_completion_producer
-- Exposes one narrow transactional producer; the API runtime never receives
-- direct table privileges on the platform outbox.

BEGIN;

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
BEGIN
  IF p_tenant_id IS NULL OR p_planting_cycle_id IS NULL
     OR p_care_task_id IS NULL OR p_correlation_id IS NULL
     OR length(p_correlation_id) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid care task completion event context'
      USING ERRCODE = '22023';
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
  ON CONFLICT (idempotency_key) DO NOTHING;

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
