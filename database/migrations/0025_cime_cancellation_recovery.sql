-- TSRFARM CIME cancellation semantics and claim recovery.
-- Migration 0025 is additive; it does not provision LOGIN credentials or touch production.

BEGIN;

CREATE OR REPLACE FUNCTION tsrfarm.cime_claim_monitor_jobs(
  p_batch_size integer DEFAULT 5,
  p_lease_seconds integer DEFAULT 120
)
RETURNS TABLE (
  job_id uuid,
  job_type text,
  scope jsonb,
  lease_generation bigint,
  lease_until timestamptz,
  attempt integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
BEGIN
  IF p_batch_size IS NULL OR p_batch_size NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'batch_size must be between 1 and 20' USING ERRCODE = '22023';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RAISE EXCEPTION 'lease_seconds must be between 30 and 900' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH cancelled AS (
    UPDATE tsrfarm.maintenance_jobs j
    SET status = 'cancelled',
        completed_at = clock_timestamp(),
        lease_owner = NULL,
        lease_until = NULL,
        last_error_code = 'CANCELLED_BEFORE_CLAIM',
        last_error_summary = 'Cancellation was requested before the monitor worker claimed the job.'
    WHERE j.cancel_requested_at IS NOT NULL
      AND (
        j.status = 'queued'
        OR (j.status IN ('leased', 'running') AND j.lease_until <= clock_timestamp())
      )
      AND j.job_type IN (
        'health_check', 'database_integrity', 'backup_verify',
        'restore_rehearsal', 'dependency_audit', 'security_audit',
        'performance_review', 'maintenance_report'
      )
    RETURNING j.id, j.policy_version, j.correlation_id, j.status
  ),
  cancelled_audit AS (
    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      policy_version, correlation_id, after_state
    )
    SELECT 'system', 'cime.cancellation_recovery', 'cime.monitor_job.cancelled',
      'maintenance_job', c.id::text, c.policy_version, c.correlation_id,
      jsonb_build_object('status', 'cancelled', 'reason', 'cancel_requested')
    FROM cancelled c
    RETURNING target_id
  ),
  exhausted AS (
    UPDATE tsrfarm.maintenance_jobs j
    SET status = 'dead_letter',
        completed_at = clock_timestamp(),
        lease_owner = NULL,
        lease_until = NULL,
        last_error_code = 'LEASE_EXPIRED_RETRY_EXHAUSTED',
        last_error_summary = 'Lease expired after the configured attempt budget was exhausted.'
    WHERE j.status IN ('leased', 'running')
      AND j.cancel_requested_at IS NULL
      AND j.lease_until <= clock_timestamp()
      AND j.attempt >= j.max_attempts
      AND j.job_type IN (
        'health_check', 'database_integrity', 'backup_verify',
        'restore_rehearsal', 'dependency_audit', 'security_audit',
        'performance_review', 'maintenance_report'
      )
    RETURNING j.id, j.job_type, j.policy_version, j.correlation_id
  ),
  exhausted_audit AS (
    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      policy_version, correlation_id, after_state
    )
    SELECT 'system', 'cime.lease_recovery', 'cime.monitor_job.dead_letter',
      'maintenance_job', e.id::text, e.policy_version, e.correlation_id,
      jsonb_build_object('status', 'dead_letter', 'reason', 'lease_expired_retry_exhausted')
    FROM exhausted e
    RETURNING target_id
  ),
  candidates AS (
    SELECT j.id, j.status AS prior_status
    FROM tsrfarm.maintenance_jobs j
    WHERE j.job_type IN (
        'health_check', 'database_integrity', 'backup_verify',
        'restore_rehearsal', 'dependency_audit', 'security_audit',
        'performance_review', 'maintenance_report'
      )
      AND j.cancel_requested_at IS NULL
      AND j.attempt < j.max_attempts
      AND NOT EXISTS (SELECT 1 FROM exhausted e WHERE e.id = j.id)
      AND (SELECT count(*) FROM cancelled_audit) >= 0
      AND (SELECT count(*) FROM exhausted_audit) >= 0
      AND (
        (j.status = 'queued'
          AND j.scheduled_at <= clock_timestamp()
          AND j.available_at <= clock_timestamp())
        OR
        (j.status IN ('leased', 'running')
          AND j.lease_until <= clock_timestamp())
      )
    ORDER BY j.available_at, j.scheduled_at, j.created_at, j.id
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE tsrfarm.maintenance_jobs j
    SET status = 'leased',
        lease_owner = session_user,
        lease_generation = j.lease_generation + 1,
        lease_heartbeat_at = clock_timestamp(),
        lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds),
        attempt = j.attempt + 1,
        started_at = COALESCE(j.started_at, clock_timestamp())
    FROM candidates c
    WHERE j.id = c.id
      AND j.cancel_requested_at IS NULL
    RETURNING j.id, j.job_type, j.scope, j.lease_generation,
      j.lease_until, j.attempt, j.policy_version, j.correlation_id,
      c.prior_status
  ),
  audited AS (
    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      policy_version, correlation_id, before_state, after_state
    )
    SELECT 'service', session_user, 'cime.monitor_job.claimed',
      'maintenance_job', c.id::text, c.policy_version, c.correlation_id,
      jsonb_build_object('status', c.prior_status),
      jsonb_build_object(
        'status', 'leased',
        'lease_generation', c.lease_generation,
        'attempt', c.attempt
      )
    FROM claimed c
    RETURNING target_id
  )
  SELECT c.id, c.job_type, c.scope, c.lease_generation, c.lease_until, c.attempt
  FROM claimed c
  JOIN audited a ON a.target_id = c.id::text;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.cime_monitor_acknowledge_cancel(
  p_job_id uuid,
  p_lease_generation bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_job tsrfarm.maintenance_jobs%ROWTYPE;
BEGIN
  UPDATE tsrfarm.maintenance_jobs j
  SET status = 'cancelled',
      completed_at = clock_timestamp(),
      lease_owner = NULL,
      lease_until = NULL,
      last_error_code = 'CANCELLED_BY_WORKER_ACK',
      last_error_summary = 'Worker acknowledged the cancellation request.'
  WHERE j.id = p_job_id
    AND j.job_type IN (
      'health_check', 'database_integrity', 'backup_verify',
      'restore_rehearsal', 'dependency_audit', 'security_audit',
      'performance_review', 'maintenance_report'
    )
    AND j.status IN ('leased', 'running')
    AND j.cancel_requested_at IS NOT NULL
    AND j.lease_owner = session_user
    AND j.lease_generation = p_lease_generation
    AND j.lease_until > clock_timestamp()
  RETURNING j.* INTO v_job;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'service', session_user, 'cime.monitor_job.cancelled',
    'maintenance_job', v_job.id::text,
    v_job.policy_version, v_job.correlation_id,
    jsonb_build_object('status', 'cancelled', 'lease_generation', p_lease_generation)
  );
  RETURN true;
END;
$function$;

ALTER FUNCTION tsrfarm.cime_claim_monitor_jobs(integer, integer) OWNER TO cime_control_owner;
ALTER FUNCTION tsrfarm.cime_monitor_acknowledge_cancel(uuid, bigint) OWNER TO cime_control_owner;

REVOKE ALL ON FUNCTION tsrfarm.cime_monitor_acknowledge_cancel(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_monitor_acknowledge_cancel(uuid, bigint) TO cime_monitor_worker;

COMMIT;
