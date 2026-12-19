-- TSRFARM
-- Migration: 0027_cime_idempotent_job_enqueue
-- Dedicated scheduler capability with key/hash conflict protection.
BEGIN;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_cime_scheduler_executor') THEN
    CREATE ROLE app_cime_scheduler_executor NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_cime_scheduler') THEN
    CREATE ROLE app_cime_scheduler NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END;
$roles$;

ALTER ROLE app_cime_scheduler_executor
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
ALTER ROLE app_cime_scheduler
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

GRANT USAGE, CREATE ON SCHEMA tsrfarm TO app_cime_scheduler_executor;
GRANT USAGE ON SCHEMA tsrfarm TO app_cime_scheduler;
GRANT SELECT, INSERT ON TABLE tsrfarm.maintenance_jobs TO app_cime_scheduler_executor;
GRANT INSERT ON TABLE tsrfarm.maintenance_audit_events TO app_cime_scheduler_executor;
GRANT INSERT ON TABLE tsrfarm.maintenance_outbox_events TO app_cime_scheduler_executor;

CREATE OR REPLACE FUNCTION tsrfarm.enqueue_cime_maintenance_job(
  p_job_type text,
  p_scope jsonb,
  p_idempotency_key text,
  p_input_hash text,
  p_policy_version text,
  p_autonomy_level text DEFAULT 'automatic',
  p_scheduled_at timestamptz DEFAULT NULL,
  p_max_attempts integer DEFAULT 5,
  p_correlation_id text DEFAULT NULL
)
RETURNS TABLE(job_id uuid, created boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_job tsrfarm.maintenance_jobs%ROWTYPE;
  v_created boolean := false;
  v_scheduled_at timestamptz := COALESCE(p_scheduled_at, clock_timestamp());
BEGIN
  IF p_job_type IS NULL OR p_job_type NOT IN (
       'health_check', 'database_integrity', 'backup_verify', 'restore_rehearsal',
       'dependency_audit', 'security_audit', 'knowledge_discovery', 'knowledge_ingestion',
       'knowledge_review_reminder', 'performance_review', 'repair_proposal', 'maintenance_report'
     )
     OR p_scope IS NULL OR jsonb_typeof(p_scope) <> 'object'
     OR pg_column_size(p_scope) > 16384
     OR p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) NOT BETWEEN 1 AND 200
     OR p_input_hash IS NULL OR p_input_hash !~ '^[0-9a-f]{64}$'
     OR p_policy_version IS NULL OR length(trim(p_policy_version)) NOT BETWEEN 1 AND 100
     OR p_autonomy_level IS NULL OR p_autonomy_level NOT IN ('automatic', 'controlled', 'approval_required')
     OR p_max_attempts IS NULL OR p_max_attempts NOT BETWEEN 1 AND 20
     OR (p_correlation_id IS NOT NULL AND length(p_correlation_id) > 160) THEN
    RAISE EXCEPTION 'Invalid CIME job enqueue contract'
      USING ERRCODE = '22023';
  END IF;

  IF p_scope ?| ARRAY['password', 'secret', 'token', 'authorization', 'credential', 'apiKey'] THEN
    RAISE EXCEPTION 'CIME job scope must not contain credential-like top-level fields'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO tsrfarm.maintenance_jobs(
    job_type, scope, status, autonomy_level, idempotency_key,
    policy_version, max_attempts, scheduled_at, available_at,
    input_hash, correlation_id
  ) VALUES (
    p_job_type, p_scope, 'queued', p_autonomy_level, p_idempotency_key,
    p_policy_version, p_max_attempts, v_scheduled_at, v_scheduled_at,
    p_input_hash, p_correlation_id
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING * INTO v_job;

  IF FOUND THEN
    v_created := true;

    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      policy_version, correlation_id, after_state
    ) VALUES (
      'service', 'cime-scheduler', 'maintenance_job.queued',
      'maintenance_job', v_job.id::text, p_policy_version, p_correlation_id,
      jsonb_build_object('jobType', p_job_type, 'status', 'queued',
                         'idempotencyKey', p_idempotency_key,
                         'inputHash', p_input_hash)
    );

    INSERT INTO tsrfarm.maintenance_outbox_events(
      event_type, aggregate_type, aggregate_id, idempotency_key, payload
    ) VALUES (
      'maintenance.job.queued', 'maintenance_job', v_job.id,
      'maintenance.job.queued:' || v_job.id::text,
      jsonb_build_object(
        'jobId', v_job.id,
        'jobType', p_job_type,
        'status', 'queued',
        'policyVersion', p_policy_version,
        'correlationId', p_correlation_id,
        'inputHash', p_input_hash
      )
    );
  ELSE
    SELECT * INTO v_job
      FROM tsrfarm.maintenance_jobs
     WHERE idempotency_key = p_idempotency_key
     FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Idempotent CIME enqueue conflict could not be resolved'
        USING ERRCODE = '40001';
    END IF;

    IF v_job.input_hash IS DISTINCT FROM p_input_hash
       OR v_job.job_type IS DISTINCT FROM p_job_type
       OR v_job.scope IS DISTINCT FROM p_scope
       OR v_job.policy_version IS DISTINCT FROM p_policy_version
       OR v_job.autonomy_level IS DISTINCT FROM p_autonomy_level
       OR v_job.max_attempts IS DISTINCT FROM p_max_attempts
       OR (p_scheduled_at IS NOT NULL AND v_job.scheduled_at IS DISTINCT FROM p_scheduled_at)
       OR v_job.correlation_id IS DISTINCT FROM p_correlation_id THEN
      RAISE EXCEPTION 'CIME idempotency key was reused with a different canonical input'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN QUERY SELECT v_job.id, v_created;
END;
$function$;

ALTER FUNCTION tsrfarm.enqueue_cime_maintenance_job(
  text, jsonb, text, text, text, text, timestamptz, integer, text
) OWNER TO app_cime_scheduler_executor;

REVOKE ALL ON FUNCTION tsrfarm.enqueue_cime_maintenance_job(
  text, jsonb, text, text, text, text, timestamptz, integer, text
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tsrfarm.enqueue_cime_maintenance_job(
  text, jsonb, text, text, text, text, timestamptz, integer, text
) TO app_cime_scheduler;

REVOKE CREATE ON SCHEMA tsrfarm FROM app_cime_scheduler_executor;

COMMIT;
