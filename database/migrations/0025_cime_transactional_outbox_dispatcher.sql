-- TSRFARM
-- Migration: 0025_cime_transactional_outbox_dispatcher
-- Dedicated outbox delivery capability. Dispatcher cannot mutate maintenance jobs.
BEGIN;

ALTER TABLE tsrfarm.maintenance_outbox_events
  ADD COLUMN lease_generation bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT maintenance_outbox_lease_generation_nonnegative
    CHECK (lease_generation >= 0);

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_cime_outbox_executor') THEN
    CREATE ROLE app_cime_outbox_executor NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_cime_outbox_dispatcher') THEN
    CREATE ROLE app_cime_outbox_dispatcher NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END;
$roles$;

ALTER ROLE app_cime_outbox_executor
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
ALTER ROLE app_cime_outbox_dispatcher
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

GRANT USAGE, CREATE ON SCHEMA tsrfarm TO app_cime_outbox_executor;
GRANT USAGE ON SCHEMA tsrfarm TO app_cime_outbox_dispatcher;
GRANT SELECT, UPDATE ON TABLE tsrfarm.maintenance_outbox_events TO app_cime_outbox_executor;
GRANT INSERT ON TABLE tsrfarm.maintenance_audit_events TO app_cime_outbox_executor;

CREATE OR REPLACE FUNCTION tsrfarm.claim_cime_outbox_event(
  p_worker_id text,
  p_lease_seconds integer DEFAULT 60
)
RETURNS TABLE (
  event_id uuid,
  event_type text,
  schema_version integer,
  aggregate_type text,
  aggregate_id uuid,
  idempotency_key text,
  payload jsonb,
  attempt_count integer,
  max_attempts integer,
  lease_generation bigint,
  lease_token uuid,
  lease_until timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
BEGIN
  IF p_worker_id IS NULL OR length(trim(p_worker_id)) NOT BETWEEN 1 AND 160
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 15 AND 600 THEN
    RAISE EXCEPTION 'Invalid outbox worker identity or lease duration'
      USING ERRCODE = '22023';
  END IF;

  WITH exhausted AS (
    UPDATE tsrfarm.maintenance_outbox_events e
       SET status = 'dead_letter',
           lease_owner = NULL,
           lease_token = NULL,
           lease_until = NULL,
           last_error_code = 'OUTBOX_LEASE_EXPIRED_RETRY_EXHAUSTED',
           last_error_summary = 'Outbox lease expired after the configured delivery attempt budget was exhausted.',
           updated_at = clock_timestamp()
     WHERE e.status = 'leased'
       AND e.lease_until <= clock_timestamp()
       AND e.attempt_count >= e.max_attempts
    RETURNING e.id, e.event_type, e.attempt_count
  )
  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  )
  SELECT 'system', p_worker_id, 'maintenance_outbox.dead_letter',
         'maintenance_outbox_event', x.id::text, NULL, NULL,
         jsonb_build_object('status', 'dead_letter',
                            'eventType', x.event_type,
                            'attemptCount', x.attempt_count,
                            'reason', 'lease_expired_retry_exhausted')
    FROM exhausted x;

  RETURN QUERY
  WITH candidate AS (
    SELECT e.id
      FROM tsrfarm.maintenance_outbox_events e
     WHERE e.attempt_count < e.max_attempts
       AND (
         (e.status = 'queued' AND e.available_at <= clock_timestamp())
         OR
         (e.status = 'leased' AND e.lease_until <= clock_timestamp())
       )
     ORDER BY
       CASE WHEN e.status = 'queued' THEN 0 ELSE 1 END,
       e.available_at, e.created_at, e.id
     FOR UPDATE SKIP LOCKED
     LIMIT 1
  ),
  claimed AS (
    UPDATE tsrfarm.maintenance_outbox_events e
       SET status = 'leased',
           lease_owner = p_worker_id,
           lease_token = gen_random_uuid(),
           lease_generation = e.lease_generation + 1,
           lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds),
           attempt_count = e.attempt_count + 1,
           updated_at = clock_timestamp()
      FROM candidate c
     WHERE e.id = c.id
    RETURNING e.id, e.event_type, e.schema_version, e.aggregate_type,
              e.aggregate_id, e.idempotency_key, e.payload, e.attempt_count,
              e.max_attempts, e.lease_generation, e.lease_token, e.lease_until
  ),
  audited AS (
    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      policy_version, correlation_id, after_state
    )
    SELECT 'service', p_worker_id, 'maintenance_outbox.claimed',
           'maintenance_outbox_event', c.id::text, NULL,
           c.payload->>'correlationId',
           jsonb_build_object('status', 'leased',
                              'eventType', c.event_type,
                              'attemptCount', c.attempt_count,
                              'leaseGeneration', c.lease_generation)
      FROM claimed c
  )
  SELECT c.id, c.event_type, c.schema_version, c.aggregate_type,
         c.aggregate_id, c.idempotency_key, c.payload, c.attempt_count,
         c.max_attempts, c.lease_generation, c.lease_token, c.lease_until
    FROM claimed c;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.ack_cime_outbox_event(
  p_event_id uuid, p_worker_id text, p_lease_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_row tsrfarm.maintenance_outbox_events%ROWTYPE;
BEGIN
  UPDATE tsrfarm.maintenance_outbox_events e
     SET status = 'delivered',
         delivered_at = clock_timestamp(),
         lease_owner = NULL,
         lease_token = NULL,
         lease_until = NULL,
         updated_at = clock_timestamp()
   WHERE e.id = p_event_id
     AND e.status = 'leased'
     AND e.lease_owner = p_worker_id
     AND e.lease_token = p_lease_token
     AND e.lease_until > clock_timestamp()
  RETURNING e.* INTO v_row;

  IF NOT FOUND THEN RETURN false; END IF;

  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'service', p_worker_id, 'maintenance_outbox.delivered',
    'maintenance_outbox_event', v_row.id::text, NULL,
    v_row.payload->>'correlationId',
    jsonb_build_object('status', 'delivered', 'eventType', v_row.event_type,
                       'attemptCount', v_row.attempt_count,
                       'leaseGeneration', v_row.lease_generation)
  );
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.fail_cime_outbox_event(
  p_event_id uuid, p_worker_id text, p_lease_token uuid,
  p_error_code text, p_error_summary text, p_retryable boolean DEFAULT true
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_row tsrfarm.maintenance_outbox_events%ROWTYPE;
  v_status text;
BEGIN
  IF p_error_code IS NULL OR length(trim(p_error_code)) NOT BETWEEN 1 AND 100
     OR p_error_summary IS NULL OR length(p_error_summary) > 1000
     OR p_retryable IS NULL THEN
    RAISE EXCEPTION 'Invalid outbox delivery failure metadata'
      USING ERRCODE = '22023';
  END IF;

  UPDATE tsrfarm.maintenance_outbox_events e
     SET status = CASE
           WHEN p_retryable AND e.attempt_count < e.max_attempts THEN 'queued'
           ELSE 'dead_letter'
         END,
         available_at = CASE
           WHEN p_retryable AND e.attempt_count < e.max_attempts THEN
             clock_timestamp() + make_interval(secs =>
               LEAST(3600, (15 * power(2, LEAST(e.attempt_count - 1, 7)))::integer)
               + floor(random() * 10)::integer)
           ELSE e.available_at
         END,
         last_error_code = p_error_code,
         last_error_summary = p_error_summary,
         lease_owner = NULL,
         lease_token = NULL,
         lease_until = NULL,
         updated_at = clock_timestamp()
   WHERE e.id = p_event_id
     AND e.status = 'leased'
     AND e.lease_owner = p_worker_id
     AND e.lease_token = p_lease_token
     AND e.lease_until > clock_timestamp()
  RETURNING e.* INTO v_row;

  IF NOT FOUND THEN RETURN NULL; END IF;
  v_status := v_row.status;

  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'service', p_worker_id, 'maintenance_outbox.' || v_status,
    'maintenance_outbox_event', v_row.id::text, NULL,
    v_row.payload->>'correlationId',
    jsonb_build_object('status', v_status, 'eventType', v_row.event_type,
                       'attemptCount', v_row.attempt_count,
                       'errorCode', v_row.last_error_code,
                       'leaseGeneration', v_row.lease_generation)
  );

  RETURN v_status;
END;
$function$;

ALTER FUNCTION tsrfarm.claim_cime_outbox_event(text, integer) OWNER TO app_cime_outbox_executor;
ALTER FUNCTION tsrfarm.ack_cime_outbox_event(uuid, text, uuid) OWNER TO app_cime_outbox_executor;
ALTER FUNCTION tsrfarm.fail_cime_outbox_event(uuid, text, uuid, text, text, boolean) OWNER TO app_cime_outbox_executor;

REVOKE ALL ON FUNCTION tsrfarm.claim_cime_outbox_event(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.ack_cime_outbox_event(uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.fail_cime_outbox_event(uuid, text, uuid, text, text, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tsrfarm.claim_cime_outbox_event(text, integer) TO app_cime_outbox_dispatcher;
GRANT EXECUTE ON FUNCTION tsrfarm.ack_cime_outbox_event(uuid, text, uuid) TO app_cime_outbox_dispatcher;
GRANT EXECUTE ON FUNCTION tsrfarm.fail_cime_outbox_event(uuid, text, uuid, text, text, boolean) TO app_cime_outbox_dispatcher;

REVOKE CREATE ON SCHEMA tsrfarm FROM app_cime_outbox_executor;

COMMIT;
