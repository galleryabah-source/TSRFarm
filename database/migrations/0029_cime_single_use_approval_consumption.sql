-- TSRFARM
-- Migration: 0029_cime_single_use_approval_consumption
-- Bind an approved sensitive action to one live, fenced job execution.
BEGIN;

ALTER TABLE tsrfarm.maintenance_approvals
  ADD COLUMN consumed_at timestamptz,
  ADD COLUMN consumed_by_job_id uuid REFERENCES tsrfarm.maintenance_jobs(id) ON DELETE RESTRICT,
  ADD COLUMN consumed_by_worker_id text,
  ADD COLUMN consumed_by_lease_generation bigint;

ALTER TABLE tsrfarm.maintenance_approvals
  ADD CONSTRAINT maintenance_approvals_consumption_consistent
  CHECK (
    (
      consumed_at IS NULL
      AND consumed_by_job_id IS NULL
      AND consumed_by_worker_id IS NULL
      AND consumed_by_lease_generation IS NULL
    )
    OR
    (
      consumed_at IS NOT NULL
      AND consumed_by_job_id IS NOT NULL
      AND consumed_by_worker_id IS NOT NULL
      AND length(trim(consumed_by_worker_id)) BETWEEN 1 AND 160
      AND consumed_by_lease_generation IS NOT NULL
      AND consumed_by_lease_generation > 0
    )
  );

CREATE INDEX idx_maintenance_approvals_consumed_job
  ON tsrfarm.maintenance_approvals(consumed_by_job_id)
  WHERE consumed_at IS NOT NULL;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_cime_approval_executor') THEN
    CREATE ROLE app_cime_approval_executor NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_cime_approval_consumer') THEN
    CREATE ROLE app_cime_approval_consumer NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END;
$roles$;

ALTER ROLE app_cime_approval_executor
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
ALTER ROLE app_cime_approval_consumer
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

GRANT USAGE, CREATE ON SCHEMA tsrfarm TO app_cime_approval_executor;
GRANT USAGE ON SCHEMA tsrfarm TO app_cime_approval_consumer;
GRANT SELECT, UPDATE ON TABLE tsrfarm.maintenance_approvals TO app_cime_approval_executor;
GRANT SELECT ON TABLE tsrfarm.maintenance_jobs TO app_cime_approval_executor;
GRANT UPDATE (lease_heartbeat_at) ON TABLE tsrfarm.maintenance_jobs TO app_cime_approval_executor;
GRANT INSERT ON TABLE tsrfarm.maintenance_audit_events,
  tsrfarm.maintenance_outbox_events TO app_cime_approval_executor;

CREATE OR REPLACE FUNCTION tsrfarm.consume_cime_maintenance_approval(
  p_approval_id uuid,
  p_job_id uuid,
  p_worker_id text,
  p_lease_token uuid,
  p_action_type text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_job tsrfarm.maintenance_jobs%ROWTYPE;
  v_approval tsrfarm.maintenance_approvals%ROWTYPE;
BEGIN
  IF p_approval_id IS NULL OR p_job_id IS NULL
     OR p_worker_id IS NULL OR length(trim(p_worker_id)) NOT BETWEEN 1 AND 160
     OR p_lease_token IS NULL
     OR p_action_type IS NULL OR p_action_type NOT IN (
       'production_deploy', 'production_migration', 'data_repair',
       'data_deletion', 'security_change', 'knowledge_publish',
       'high_risk_agronomy_publish', 'retention_change', 'backup_policy_change'
     ) THEN
    RAISE EXCEPTION 'Invalid CIME approval consumption request'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_job
    FROM tsrfarm.maintenance_jobs j
   WHERE j.id = p_job_id
     AND j.status = 'running'
     AND j.autonomy_level = 'approval_required'
     AND j.lease_owner = p_worker_id
     AND j.lease_token = p_lease_token
     AND j.lease_until > clock_timestamp()
     AND j.cancel_requested_at IS NULL
     AND j.scope->>'actionType' = p_action_type
   FOR SHARE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  SELECT * INTO v_approval
    FROM tsrfarm.maintenance_approvals a
   WHERE a.id = p_approval_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_approval.job_id IS DISTINCT FROM p_job_id
     OR v_approval.action_type IS DISTINCT FROM p_action_type THEN
    RETURN false;
  END IF;

  -- A retry by the same live fenced execution is idempotently accepted.
  -- A different worker or lease generation cannot reuse the consumed approval.
  IF v_approval.consumed_at IS NOT NULL THEN
    RETURN v_approval.status = 'approved'
       AND v_approval.expires_at > clock_timestamp()
       AND v_approval.consumed_by_job_id = p_job_id
       AND v_approval.consumed_by_worker_id = p_worker_id
       AND v_approval.consumed_by_lease_generation = v_job.lease_generation;
  END IF;

  IF v_approval.status <> 'approved'
     OR v_approval.decided_at IS NULL
     OR v_approval.decided_by IS NULL
     OR v_approval.rationale IS NULL
     OR length(trim(v_approval.rationale)) NOT BETWEEN 1 AND 2000
     OR v_approval.expires_at IS NULL
     OR v_approval.expires_at <= clock_timestamp() THEN
    RETURN false;
  END IF;

  UPDATE tsrfarm.maintenance_approvals
     SET consumed_at = clock_timestamp(),
         consumed_by_job_id = p_job_id,
         consumed_by_worker_id = p_worker_id,
         consumed_by_lease_generation = v_job.lease_generation
   WHERE id = p_approval_id
  RETURNING * INTO v_approval;

  INSERT INTO tsrfarm.maintenance_audit_events(
    actor_type, actor_id, action, target_type, target_id,
    policy_version, correlation_id, after_state
  ) VALUES (
    'service', p_worker_id, 'maintenance_approval.consumed',
    'maintenance_approval', v_approval.id::text, v_job.policy_version,
    v_job.correlation_id,
    jsonb_build_object('approvalId', v_approval.id,
                       'jobId', p_job_id,
                       'actionType', p_action_type,
                       'leaseGeneration', v_job.lease_generation,
                       'consumedAt', v_approval.consumed_at)
  );

  INSERT INTO tsrfarm.maintenance_outbox_events(
    event_type, schema_version, aggregate_type, aggregate_id,
    idempotency_key, payload
  ) VALUES (
    'maintenance.approval.consumed', 1, 'maintenance_approval', v_approval.id,
    'maintenance.approval.consumed:' || v_approval.id::text,
    jsonb_build_object('approvalId', v_approval.id,
                       'jobId', p_job_id,
                       'actionType', p_action_type,
                       'workerId', p_worker_id,
                       'leaseGeneration', v_job.lease_generation,
                       'correlationId', v_job.correlation_id)
  );

  RETURN true;
END;
$function$;

ALTER FUNCTION tsrfarm.consume_cime_maintenance_approval(uuid, uuid, text, uuid, text)
  OWNER TO app_cime_approval_executor;

REVOKE ALL ON FUNCTION tsrfarm.consume_cime_maintenance_approval(uuid, uuid, text, uuid, text)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tsrfarm.consume_cime_maintenance_approval(uuid, uuid, text, uuid, text)
  TO app_cime_approval_consumer;

REVOKE CREATE ON SCHEMA tsrfarm FROM app_cime_approval_executor;

COMMIT;
