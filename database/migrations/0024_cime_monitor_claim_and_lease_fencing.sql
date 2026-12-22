-- TSRFARM CIME monitor-worker claim and lease-fencing protocol.
-- Migration 0024: capability-scoped, function-only monitor execution.
-- No LOGIN principals or production credentials are provisioned here.

BEGIN;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cime_control_owner') THEN
    CREATE ROLE cime_control_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cime_monitor_worker') THEN
    CREATE ROLE cime_monitor_worker NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END
$roles$;

ALTER ROLE cime_control_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
ALTER ROLE cime_monitor_worker NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

GRANT USAGE ON SCHEMA tsrfarm TO cime_control_owner, cime_monitor_worker;
GRANT CREATE ON SCHEMA tsrfarm TO cime_control_owner;
GRANT SELECT, UPDATE ON TABLE tsrfarm.maintenance_jobs TO cime_control_owner;
GRANT SELECT, INSERT ON TABLE tsrfarm.maintenance_audit_events TO cime_control_owner;

DO $sequence_grant$
DECLARE
  sequence_name text;
BEGIN
  sequence_name := pg_get_serial_sequence('tsrfarm.maintenance_audit_events', 'id');
  IF sequence_name IS NULL THEN
    RAISE EXCEPTION 'Could not resolve maintenance audit identity sequence';
  END IF;
  EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO cime_control_owner', sequence_name);
END
$sequence_grant$;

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
  WITH exhausted AS (
    UPDATE tsrfarm.maintenance_jobs j
    SET status = 'dead_letter',
        completed_at = clock_timestamp(),
        lease_owner = NULL,
        lease_until = NULL,
        last_error_code = 'LEASE_EXPIRED_RETRY_EXHAUSTED',
        last_error_summary = 'Lease expired after the configured attempt budget was exhausted.'
    WHERE j.status IN ('leased', 'running')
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
      AND j.attempt < j.max_attempts
      AND NOT EXISTS (SELECT 1 FROM exhausted e WHERE e.id = j.id)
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

CREATE OR REPLACE FUNCTION tsrfarm.cime_monitor_heartbeat(
  p_job_id uuid,
  p_lease_generation bigint,
  p_lease_seconds integer DEFAULT 120
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_job tsrfarm.maintenance_jobs%ROWTYPE;
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RAISE EXCEPTION 'lease_seconds must be between 30 and 900' USING ERRCODE = '22023';
  END IF;

  SELECT j.* INTO v_job
  FROM tsrfarm.maintenance_jobs j
  WHERE j.id = p_job_id
    AND j.job_type IN (
      'health_check', 'database_integrity', 'backup_verify',
      'restore_rehearsal', 'dependency_audit', 'security_audit',
      'performance_review', 'maintenance_report'
    )
    AND j.status IN ('leased', 'running')
    AND j.lease_owner = session_user
    AND j.lease_generation = p_lease_generation
    AND j.lease_until > clock_timestamp()
    AND j.cancel_requested_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE tsrfarm.maintenance_jobs j
  SET lease_heartbeat_at = clock_timestamp(),
      lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds),
      status = 'running'
  WHERE j.id = p_job_id;

  IF v_job.status = 'leased' THEN
    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      policy_version, correlation_id, before_state, after_state
    ) VALUES (
      'service', session_user, 'cime.monitor_job.started',
      'maintenance_job', v_job.id::text,
      v_job.policy_version, v_job.correlation_id,
      jsonb_build_object('status', 'leased'),
      jsonb_build_object('status', 'running', 'lease_generation', p_lease_generation)
    );
  END IF;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.cime_monitor_complete(
  p_job_id uuid,
  p_lease_generation bigint,
  p_result_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_job tsrfarm.maintenance_jobs%ROWTYPE;
BEGIN
  IF p_result_metadata IS NULL
     OR jsonb_typeof(p_result_metadata) <> 'object'
     OR octet_length(p_result_metadata::text) > 65536 THEN
    RAISE EXCEPTION 'result_metadata must be an object no larger than 65536 bytes'
      USING ERRCODE = '22023';
  END IF;

  UPDATE tsrfarm.maintenance_jobs j
  SET status = 'succeeded',
      result_metadata = p_result_metadata,
      completed_at = clock_timestamp(),
      lease_owner = NULL,
      lease_until = NULL
  WHERE j.id = p_job_id
    AND j.job_type IN (
      'health_check', 'database_integrity', 'backup_verify',
      'restore_rehearsal', 'dependency_audit', 'security_audit',
      'performance_review', 'maintenance_report'
    )
    AND j.status IN ('leased', 'running')
    AND j.lease_owner = session_user
    AND j.lease_generation = p_lease_generation
    AND j.lease_until > clock_timestamp()
    AND j.cancel_requested_at IS NULL
  RETURNING j.* INTO v_job;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'service', session_user, 'cime.monitor_job.succeeded',
    'maintenance_job', v_job.id::text,
    v_job.policy_version, v_job.correlation_id,
    jsonb_build_object('status', 'succeeded', 'lease_generation', p_lease_generation)
  );
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.cime_monitor_fail(
  p_job_id uuid,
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
  v_job tsrfarm.maintenance_jobs%ROWTYPE;
  v_next_status text;
BEGIN
  IF p_error_code IS NULL OR p_error_code !~ '^[A-Z0-9_.-]{1,120}$' THEN
    RAISE EXCEPTION 'error_code must be a bounded uppercase code' USING ERRCODE = '22023';
  END IF;
  IF p_retryable IS NULL THEN
    RAISE EXCEPTION 'retryable must be explicitly true or false' USING ERRCODE = '22023';
  END IF;
  IF p_error_summary IS NULL OR length(p_error_summary) > 2000 THEN
    RAISE EXCEPTION 'error_summary must be present and no longer than 2000 characters'
      USING ERRCODE = '22023';
  END IF;

  UPDATE tsrfarm.maintenance_jobs j
  SET status = CASE
        WHEN p_retryable AND j.attempt < j.max_attempts THEN 'queued'
        WHEN p_retryable THEN 'dead_letter'
        ELSE 'failed'
      END,
      available_at = CASE
        WHEN p_retryable AND j.attempt < j.max_attempts
          THEN clock_timestamp() + make_interval(
            secs => LEAST(3600, (5 * power(2, LEAST(j.attempt - 1, 10)))::integer)
          )
        ELSE j.available_at
      END,
      completed_at = CASE
        WHEN p_retryable AND j.attempt < j.max_attempts THEN NULL
        ELSE clock_timestamp()
      END,
      last_error_code = p_error_code,
      last_error_summary = p_error_summary,
      lease_owner = NULL,
      lease_until = NULL
  WHERE j.id = p_job_id
    AND j.job_type IN (
      'health_check', 'database_integrity', 'backup_verify',
      'restore_rehearsal', 'dependency_audit', 'security_audit',
      'performance_review', 'maintenance_report'
    )
    AND j.status IN ('leased', 'running')
    AND j.lease_owner = session_user
    AND j.lease_generation = p_lease_generation
    AND j.lease_until > clock_timestamp()
  RETURNING j.* INTO v_job;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_next_status := v_job.status;
  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'service', session_user, 'cime.monitor_job.failed',
    'maintenance_job', v_job.id::text,
    v_job.policy_version, v_job.correlation_id,
    jsonb_build_object(
      'status', v_next_status,
      'attempt', v_job.attempt,
      'error_code', v_job.last_error_code
    )
  );
  RETURN v_next_status;
END;
$function$;

ALTER FUNCTION tsrfarm.cime_claim_monitor_jobs(integer, integer) OWNER TO cime_control_owner;
ALTER FUNCTION tsrfarm.cime_monitor_heartbeat(uuid, bigint, integer) OWNER TO cime_control_owner;
ALTER FUNCTION tsrfarm.cime_monitor_complete(uuid, bigint, jsonb) OWNER TO cime_control_owner;
ALTER FUNCTION tsrfarm.cime_monitor_fail(uuid, bigint, text, text, boolean) OWNER TO cime_control_owner;

REVOKE CREATE ON SCHEMA tsrfarm FROM cime_control_owner;
REVOKE ALL ON FUNCTION tsrfarm.cime_claim_monitor_jobs(integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.cime_monitor_heartbeat(uuid, bigint, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.cime_monitor_complete(uuid, bigint, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.cime_monitor_fail(uuid, bigint, text, text, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tsrfarm.cime_claim_monitor_jobs(integer, integer) TO cime_monitor_worker;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_monitor_heartbeat(uuid, bigint, integer) TO cime_monitor_worker;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_monitor_complete(uuid, bigint, jsonb) TO cime_monitor_worker;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_monitor_fail(uuid, bigint, text, text, boolean) TO cime_monitor_worker;

COMMIT;
