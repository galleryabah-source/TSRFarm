-- TSRFARM
-- Migration: 0028_cime_cooperative_cancellation_protocol
-- Operator cancellation requests are durable; active workers must acknowledge cooperatively.
BEGIN;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_cime_control_executor') THEN
    CREATE ROLE app_cime_control_executor NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_cime_control') THEN
    CREATE ROLE app_cime_control NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END;
$roles$;

ALTER ROLE app_cime_control_executor
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
ALTER ROLE app_cime_control
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

GRANT USAGE, CREATE ON SCHEMA tsrfarm TO app_cime_control_executor;
GRANT USAGE ON SCHEMA tsrfarm TO app_cime_control;
GRANT SELECT, UPDATE ON TABLE tsrfarm.maintenance_jobs TO app_cime_control_executor;
GRANT INSERT ON TABLE tsrfarm.maintenance_audit_events,
  tsrfarm.maintenance_outbox_events TO app_cime_control_executor;

CREATE OR REPLACE FUNCTION tsrfarm.claim_monitor_maintenance_job(
  p_worker_id text,
  p_lease_seconds integer DEFAULT 90
)
RETURNS TABLE (
  job_id uuid,
  job_type text,
  job_scope jsonb,
  attempt integer,
  max_attempts integer,
  lease_generation bigint,
  lease_token uuid,
  lease_until timestamptz,
  correlation_id text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_cancelled_count integer;
BEGIN
  IF p_worker_id IS NULL OR length(trim(p_worker_id)) NOT BETWEEN 1 AND 160
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 15 AND 900 THEN
    RAISE EXCEPTION 'Invalid worker identity or lease duration'
      USING ERRCODE = '22023';
  END IF;

  WITH cancelled AS (
    UPDATE tsrfarm.maintenance_jobs j
       SET status = 'cancelled',
           lease_owner = NULL,
           lease_token = NULL,
           lease_until = NULL,
           lease_heartbeat_at = NULL,
           completed_at = clock_timestamp()
     WHERE j.status IN ('leased', 'running')
       AND j.cancel_requested_at IS NOT NULL
       AND j.lease_until <= clock_timestamp()
    RETURNING j.id, j.job_type, j.attempt, j.policy_version,
              j.correlation_id, j.lease_generation
  ),
  audited AS (
    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      policy_version, correlation_id, after_state
    )
    SELECT 'system', p_worker_id, 'maintenance_job.cancelled',
           'maintenance_job', c.id::text, c.policy_version, c.correlation_id,
           jsonb_build_object('status', 'cancelled', 'attempt', c.attempt,
                              'reason', 'cancellation_requested_lease_expired')
      FROM cancelled c
  ),
  emitted AS (
    INSERT INTO tsrfarm.maintenance_outbox_events(
      event_type, schema_version, aggregate_type, aggregate_id,
      idempotency_key, payload
    )
    SELECT 'maintenance.job.cancelled', 1, 'maintenance_job', c.id,
           'maintenance_job.cancelled:' || c.id::text || ':' || c.lease_generation::text,
           jsonb_build_object('jobId', c.id, 'jobType', c.job_type,
                              'status', 'cancelled', 'attempt', c.attempt,
                              'correlationId', c.correlation_id,
                              'reason', 'cancellation_requested_lease_expired')
      FROM cancelled c
  )
  SELECT count(*) INTO v_cancelled_count FROM cancelled;

  WITH exhausted AS (
    UPDATE tsrfarm.maintenance_jobs j
       SET status = 'dead_letter',
           lease_owner = NULL,
           lease_token = NULL,
           lease_until = NULL,
           lease_heartbeat_at = NULL,
           completed_at = clock_timestamp(),
           last_error_code = 'LEASE_EXPIRED_RETRY_EXHAUSTED',
           last_error_summary = 'Lease expired after the configured attempt budget was exhausted.'
     WHERE j.status IN ('leased', 'running')
       AND j.lease_until <= clock_timestamp()
       AND j.attempt >= j.max_attempts
    RETURNING j.id, j.status, j.attempt
  )
  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  )
  SELECT 'system', p_worker_id, 'maintenance_job.dead_letter',
         'maintenance_job', e.id::text, NULL, NULL,
         jsonb_build_object('status', e.status, 'attempt', e.attempt,
                            'reason', 'lease_expired_retry_exhausted')
    FROM exhausted e;

  RETURN QUERY
  WITH candidate AS (
    SELECT j.id
      FROM tsrfarm.maintenance_jobs j
     WHERE j.job_type IN (
       'health_check', 'database_integrity', 'backup_verify',
       'restore_rehearsal', 'dependency_audit', 'security_audit',
       'performance_review', 'maintenance_report'
     )
       AND j.attempt < j.max_attempts
       AND j.cancel_requested_at IS NULL
       AND (
         (j.status = 'queued'
          AND j.available_at <= clock_timestamp()
          AND j.scheduled_at <= clock_timestamp())
         OR
         (j.status IN ('leased', 'running')
          AND j.lease_until <= clock_timestamp())
       )
     ORDER BY
       CASE WHEN j.status = 'queued' THEN 0 ELSE 1 END,
       j.available_at, j.scheduled_at, j.created_at, j.id
     FOR UPDATE SKIP LOCKED
     LIMIT 1
  ),
  claimed AS (
    UPDATE tsrfarm.maintenance_jobs j
       SET status = 'leased',
           lease_owner = p_worker_id,
           lease_token = gen_random_uuid(),
           lease_generation = j.lease_generation + 1,
           lease_heartbeat_at = clock_timestamp(),
           lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds),
           attempt = j.attempt + 1,
           started_at = COALESCE(j.started_at, clock_timestamp()),
           completed_at = NULL
      FROM candidate c
     WHERE j.id = c.id
    RETURNING j.id, j.job_type, j.scope, j.attempt, j.max_attempts,
              j.lease_generation, j.lease_token, j.lease_until, j.correlation_id
  ),
  audited AS (
    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      policy_version, correlation_id, after_state
    )
    SELECT 'service', p_worker_id, 'maintenance_job.claimed',
           'maintenance_job', c.id::text, j.policy_version, c.correlation_id,
           jsonb_build_object('status', 'leased', 'attempt', c.attempt,
                              'lease_generation', c.lease_generation)
      FROM claimed c
      JOIN tsrfarm.maintenance_jobs j ON j.id = c.id
  )
  SELECT c.id, c.job_type, c.scope, c.attempt, c.max_attempts,
         c.lease_generation, c.lease_token, c.lease_until, c.correlation_id
    FROM claimed c;
END;
$function$;



CREATE OR REPLACE FUNCTION tsrfarm.fail_monitor_maintenance_job(
  p_job_id uuid, p_worker_id text, p_lease_token uuid,
  p_error_code text, p_error_summary text, p_transient boolean DEFAULT true
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_row tsrfarm.maintenance_jobs%ROWTYPE;
  v_next_status text;
  v_delay_seconds integer;
BEGIN
  IF p_error_code IS NULL OR length(trim(p_error_code)) NOT BETWEEN 1 AND 100
     OR p_error_summary IS NULL OR length(p_error_summary) > 1000
     OR p_transient IS NULL THEN
    RAISE EXCEPTION 'Invalid job failure metadata' USING ERRCODE = '22023';
  END IF;

  UPDATE tsrfarm.maintenance_jobs j
     SET status = CASE
           WHEN p_transient AND j.attempt < j.max_attempts THEN 'queued'
           WHEN p_transient THEN 'dead_letter'
           ELSE 'failed'
         END,
         available_at = CASE
           WHEN p_transient AND j.attempt < j.max_attempts THEN
             clock_timestamp() + make_interval(secs =>
               LEAST(3600, (30 * power(2, LEAST(j.attempt - 1, 7)))::integer)
               + floor(random() * 15)::integer)
           ELSE j.available_at
         END,
         last_error_code = p_error_code,
         last_error_summary = p_error_summary,
         completed_at = CASE
           WHEN p_transient AND j.attempt < j.max_attempts THEN NULL
           ELSE clock_timestamp()
         END,
         lease_owner = NULL,
         lease_token = NULL,
         lease_until = NULL,
         lease_heartbeat_at = NULL
   WHERE j.id = p_job_id
     AND j.status = 'running'
     AND j.lease_owner = p_worker_id
     AND j.lease_token = p_lease_token
     AND j.lease_until > clock_timestamp()
     AND j.cancel_requested_at IS NULL
  RETURNING j.* INTO v_row;

  IF NOT FOUND THEN RETURN NULL; END IF;

  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'service', p_worker_id, 'maintenance_job.' || v_row.status,
    'maintenance_job', v_row.id::text, v_row.policy_version, v_row.correlation_id,
    jsonb_build_object('status', v_row.status, 'attempt', v_row.attempt,
                       'errorCode', v_row.last_error_code,
                       'lease_generation', v_row.lease_generation)
  );

  IF v_row.status IN ('failed', 'dead_letter') THEN
    INSERT INTO tsrfarm.maintenance_outbox_events(
      event_type, schema_version, aggregate_type, aggregate_id,
      idempotency_key, payload
    ) VALUES (
      CASE WHEN v_row.status = 'dead_letter'
        THEN 'maintenance.job.dead_letter' ELSE 'maintenance.job.failed' END,
      1, 'maintenance_job', v_row.id,
      'maintenance_job.' || v_row.status || ':' || v_row.id::text || ':' || v_row.lease_generation::text,
      jsonb_build_object('jobId', v_row.id, 'jobType', v_row.job_type,
                         'status', v_row.status, 'errorCode', v_row.last_error_code,
                         'errorSummary', v_row.last_error_summary,
                         'correlationId', v_row.correlation_id)
    );
  END IF;

  RETURN v_row.status;
END;
$function$;



CREATE OR REPLACE FUNCTION tsrfarm.request_cime_maintenance_job_cancellation(
  p_job_id uuid,
  p_actor_id text,
  p_reason text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_row tsrfarm.maintenance_jobs%ROWTYPE;
  v_result text;
BEGIN
  IF p_job_id IS NULL
     OR p_actor_id IS NULL OR length(trim(p_actor_id)) NOT BETWEEN 1 AND 160
     OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Invalid CIME cancellation request'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
    FROM tsrfarm.maintenance_jobs
   WHERE id = p_job_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_row.status NOT IN ('queued', 'leased', 'running') THEN
    RETURN 'not_cancellable';
  END IF;

  IF v_row.cancel_requested_at IS NOT NULL THEN
    RETURN 'cancellation_requested';
  END IF;

  IF v_row.status = 'queued' THEN
    UPDATE tsrfarm.maintenance_jobs
       SET status = 'cancelled',
           cancel_requested_at = clock_timestamp(),
           completed_at = clock_timestamp()
     WHERE id = p_job_id
    RETURNING * INTO v_row;
    v_result := 'cancelled';
  ELSE
    UPDATE tsrfarm.maintenance_jobs
       SET cancel_requested_at = clock_timestamp()
     WHERE id = p_job_id
    RETURNING * INTO v_row;
    v_result := 'cancellation_requested';
  END IF;

  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'human', p_actor_id, 'maintenance_job.cancellation_requested',
    'maintenance_job', v_row.id::text, v_row.policy_version, v_row.correlation_id,
    jsonb_build_object('status', v_row.status,
                       'cancelRequestedAt', v_row.cancel_requested_at,
                       'reason', p_reason,
                       'leaseGeneration', v_row.lease_generation)
  );

  INSERT INTO tsrfarm.maintenance_outbox_events(
    event_type, schema_version, aggregate_type, aggregate_id,
    idempotency_key, payload
  ) VALUES (
    CASE WHEN v_result = 'cancelled'
      THEN 'maintenance.job.cancelled'
      ELSE 'maintenance.job.cancellation_requested' END,
    1, 'maintenance_job', v_row.id,
    'maintenance_job.' || v_result || ':' || v_row.id::text || ':' || v_row.lease_generation::text,
    jsonb_build_object('jobId', v_row.id, 'jobType', v_row.job_type,
                       'status', v_row.status, 'reason', p_reason,
                       'correlationId', v_row.correlation_id)
  );

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.finish_monitor_maintenance_job_cancellation(
  p_job_id uuid,
  p_worker_id text,
  p_lease_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_row tsrfarm.maintenance_jobs%ROWTYPE;
BEGIN
  UPDATE tsrfarm.maintenance_jobs j
     SET status = 'cancelled',
         completed_at = clock_timestamp(),
         lease_owner = NULL,
         lease_token = NULL,
         lease_until = NULL,
         lease_heartbeat_at = NULL
   WHERE j.id = p_job_id
     AND j.status IN ('leased', 'running')
     AND j.lease_owner = p_worker_id
     AND j.lease_token = p_lease_token
     AND j.lease_until > clock_timestamp()
     AND j.cancel_requested_at IS NOT NULL
  RETURNING j.* INTO v_row;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'service', p_worker_id, 'maintenance_job.cancelled',
    'maintenance_job', v_row.id::text, v_row.policy_version, v_row.correlation_id,
    jsonb_build_object('status', 'cancelled', 'attempt', v_row.attempt,
                       'leaseGeneration', v_row.lease_generation)
  );

  INSERT INTO tsrfarm.maintenance_outbox_events(
    event_type, schema_version, aggregate_type, aggregate_id,
    idempotency_key, payload
  ) VALUES (
    'maintenance.job.cancelled', 1, 'maintenance_job', v_row.id,
    'maintenance_job.cancelled:' || v_row.id::text || ':' || v_row.lease_generation::text,
    jsonb_build_object('jobId', v_row.id, 'jobType', v_row.job_type,
                       'status', 'cancelled', 'attempt', v_row.attempt,
                       'correlationId', v_row.correlation_id)
  );

  RETURN true;
END;
$function$;

ALTER FUNCTION tsrfarm.request_cime_maintenance_job_cancellation(uuid, text, text)
  OWNER TO app_cime_control_executor;
ALTER FUNCTION tsrfarm.finish_monitor_maintenance_job_cancellation(uuid, text, uuid)
  OWNER TO app_cime_monitor_executor;

REVOKE ALL ON FUNCTION tsrfarm.request_cime_maintenance_job_cancellation(uuid, text, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.finish_monitor_maintenance_job_cancellation(uuid, text, uuid)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tsrfarm.request_cime_maintenance_job_cancellation(uuid, text, text)
  TO app_cime_control;
GRANT EXECUTE ON FUNCTION tsrfarm.finish_monitor_maintenance_job_cancellation(uuid, text, uuid)
  TO app_cime_monitor;

REVOKE CREATE ON SCHEMA tsrfarm FROM app_cime_control_executor;

COMMIT;
