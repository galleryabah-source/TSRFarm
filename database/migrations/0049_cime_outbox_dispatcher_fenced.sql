-- TSRFARM CIME outbox dispatcher on the canonical session_user + generation-fencing contract.
-- Canonical integration migration 0049; source implementation reviewed from PR #37.
-- This deliberately uses the existing text aggregate_id, attempt, and lease_generation columns.
-- No LOGIN role or runtime credential is provisioned.

BEGIN;

GRANT SELECT, UPDATE ON TABLE tsrfarm.maintenance_outbox_events TO cime_control_owner;

CREATE OR REPLACE FUNCTION tsrfarm.cime_claim_outbox_events(
  p_batch_size integer DEFAULT 10,
  p_lease_seconds integer DEFAULT 60
)
RETURNS TABLE (
  event_id uuid,
  event_type text,
  schema_version integer,
  aggregate_type text,
  aggregate_id text,
  idempotency_key text,
  payload jsonb,
  attempt integer,
  max_attempts integer,
  lease_generation bigint,
  lease_until timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
BEGIN
  IF p_batch_size IS NULL OR p_batch_size NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'batch_size must be between 1 and 50' USING ERRCODE = '22023';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 15 AND 600 THEN
    RAISE EXCEPTION 'lease_seconds must be between 15 and 600' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH exhausted AS (
    UPDATE tsrfarm.maintenance_outbox_events e
    SET status = 'dead_letter',
        lease_owner = NULL,
        lease_until = NULL,
        last_error_code = 'OUTBOX_LEASE_EXPIRED_RETRY_EXHAUSTED',
        last_error_summary = 'Outbox lease expired after the configured delivery attempt budget was exhausted.'
    WHERE e.status = 'leased'
      AND e.lease_until <= clock_timestamp()
      AND e.attempt >= e.max_attempts
    RETURNING e.id, e.event_type, e.attempt, e.payload
  ),
  exhausted_audit AS (
    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      policy_version, correlation_id, after_state
    )
    SELECT 'system', 'cime.outbox.recovery', 'maintenance_outbox.dead_letter',
      'maintenance_outbox_event', x.id::text, NULL,
      x.payload->>'correlationId',
      jsonb_build_object('status','dead_letter','eventType',x.event_type,
        'attempt',x.attempt,'reason','lease_expired_retry_exhausted')
    FROM exhausted x
    RETURNING target_id
  ),
  candidates AS (
    SELECT e.id
    FROM tsrfarm.maintenance_outbox_events e
    WHERE e.attempt < e.max_attempts
      AND (
        (e.status = 'queued' AND e.available_at <= clock_timestamp())
        OR (e.status = 'leased' AND e.lease_until <= clock_timestamp())
      )
      AND NOT EXISTS (SELECT 1 FROM exhausted x WHERE x.id = e.id)
      AND (SELECT count(*) FROM exhausted_audit) >= 0
    ORDER BY CASE WHEN e.status = 'queued' THEN 0 ELSE 1 END,
      e.available_at, e.created_at, e.id
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE tsrfarm.maintenance_outbox_events e
    SET status = 'leased',
        lease_owner = session_user,
        lease_generation = e.lease_generation + 1,
        lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds),
        attempt = e.attempt + 1
    FROM candidates c
    WHERE e.id = c.id
    RETURNING e.id, e.event_type, e.schema_version, e.aggregate_type,
      e.aggregate_id, e.idempotency_key, e.payload, e.attempt,
      e.max_attempts, e.lease_generation, e.lease_until
  ),
  audited AS (
    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      policy_version, correlation_id, after_state
    )
    SELECT 'service', session_user, 'maintenance_outbox.claimed',
      'maintenance_outbox_event', c.id::text, NULL,
      c.payload->>'correlationId',
      jsonb_build_object('status','leased','eventType',c.event_type,
        'attempt',c.attempt,'leaseGeneration',c.lease_generation)
    FROM claimed c
    RETURNING target_id
  )
  SELECT c.id,c.event_type,c.schema_version,c.aggregate_type,c.aggregate_id,
    c.idempotency_key,c.payload,c.attempt,c.max_attempts,c.lease_generation,c.lease_until
  FROM claimed c JOIN audited a ON a.target_id = c.id::text;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.cime_ack_outbox_event(
  p_event_id uuid,
  p_lease_generation bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_event tsrfarm.maintenance_outbox_events%ROWTYPE;
BEGIN
  UPDATE tsrfarm.maintenance_outbox_events e
  SET status = 'delivered',
      delivered_at = clock_timestamp(),
      lease_owner = NULL,
      lease_until = NULL
  WHERE e.id = p_event_id
    AND e.status = 'leased'
    AND e.lease_owner = session_user
    AND e.lease_generation = p_lease_generation
    AND e.lease_until > clock_timestamp()
  RETURNING e.* INTO v_event;

  IF NOT FOUND THEN RETURN false; END IF;

  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'service', session_user, 'maintenance_outbox.delivered',
    'maintenance_outbox_event', v_event.id::text, NULL,
    v_event.payload->>'correlationId',
    jsonb_build_object('status','delivered','eventType',v_event.event_type,
      'attempt',v_event.attempt,'leaseGeneration',p_lease_generation)
  );
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.cime_fail_outbox_event(
  p_event_id uuid,
  p_lease_generation bigint,
  p_error_code text,
  p_error_summary text,
  p_retryable boolean DEFAULT true
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_event tsrfarm.maintenance_outbox_events%ROWTYPE;
BEGIN
  IF p_error_code IS NULL OR p_error_code !~ '^[A-Z0-9_.-]{1,120}$'
     OR p_error_summary IS NULL OR length(p_error_summary) > 2000
     OR p_retryable IS NULL THEN
    RAISE EXCEPTION 'Invalid outbox failure metadata' USING ERRCODE = '22023';
  END IF;

  UPDATE tsrfarm.maintenance_outbox_events e
  SET status = CASE
        WHEN p_retryable AND e.attempt < e.max_attempts THEN 'queued'
        ELSE 'dead_letter'
      END,
      available_at = CASE
        WHEN p_retryable AND e.attempt < e.max_attempts THEN
          clock_timestamp() + make_interval(secs =>
            LEAST(3600,(15 * power(2,LEAST(e.attempt - 1,7)))::integer))
        ELSE e.available_at
      END,
      last_error_code = p_error_code,
      last_error_summary = p_error_summary,
      lease_owner = NULL,
      lease_until = NULL
  WHERE e.id = p_event_id
    AND e.status = 'leased'
    AND e.lease_owner = session_user
    AND e.lease_generation = p_lease_generation
    AND e.lease_until > clock_timestamp()
  RETURNING e.* INTO v_event;

  IF NOT FOUND THEN RETURN NULL; END IF;

  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'service', session_user, 'maintenance_outbox.' || v_event.status,
    'maintenance_outbox_event', v_event.id::text, NULL,
    v_event.payload->>'correlationId',
    jsonb_build_object('status',v_event.status,'eventType',v_event.event_type,
      'attempt',v_event.attempt,'errorCode',v_event.last_error_code,
      'leaseGeneration',p_lease_generation)
  );
  RETURN v_event.status;
END;
$function$;

ALTER FUNCTION tsrfarm.cime_claim_outbox_events(integer,integer) OWNER TO cime_control_owner;
ALTER FUNCTION tsrfarm.cime_ack_outbox_event(uuid,bigint) OWNER TO cime_control_owner;
ALTER FUNCTION tsrfarm.cime_fail_outbox_event(uuid,bigint,text,text,boolean) OWNER TO cime_control_owner;

REVOKE ALL ON FUNCTION tsrfarm.cime_claim_outbox_events(integer,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.cime_ack_outbox_event(uuid,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.cime_fail_outbox_event(uuid,bigint,text,text,boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tsrfarm.cime_claim_outbox_events(integer,integer) TO cime_monitor_worker;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_ack_outbox_event(uuid,bigint) TO cime_monitor_worker;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_fail_outbox_event(uuid,bigint,text,text,boolean) TO cime_monitor_worker;

COMMIT;
