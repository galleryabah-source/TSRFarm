-- TSRFARM
-- Migration: 0023_cime_durable_execution_foundation
-- Extend the canonical maintenance job registry with restart-safe lease fencing,
-- bounded retry metadata, cancellation and replay lineage. Add a distinct outbox
-- for durable external delivery. No application runtime or worker privileges
-- are granted by this migration.

BEGIN;

SET LOCAL search_path TO tsrfarm;

ALTER TABLE maintenance_jobs
  ADD COLUMN lease_owner text,
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_generation bigint NOT NULL DEFAULT 0,
  ADD COLUMN lease_heartbeat_at timestamptz,
  ADD COLUMN available_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN input_hash char(64),
  ADD COLUMN last_error_code text,
  ADD COLUMN last_error_summary text,
  ADD COLUMN cancel_requested_at timestamptz,
  ADD COLUMN replay_of_job_id uuid REFERENCES maintenance_jobs(id) ON DELETE RESTRICT;

DO $cime_migration_preflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM maintenance_jobs
    WHERE status IN ('leased', 'running')
  ) THEN
    RAISE EXCEPTION
      'CIME migration requires explicit recovery of pre-existing leased/running jobs';
  END IF;
END;
$cime_migration_preflight$;

ALTER TABLE maintenance_jobs
  ADD CONSTRAINT maintenance_jobs_lease_generation_nonnegative
    CHECK (lease_generation >= 0),
  ADD CONSTRAINT maintenance_jobs_input_hash_format
    CHECK (input_hash IS NULL OR input_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT maintenance_jobs_error_code_bounded
    CHECK (last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 100),
  ADD CONSTRAINT maintenance_jobs_error_summary_bounded
    CHECK (last_error_summary IS NULL OR length(last_error_summary) <= 1000),
  ADD CONSTRAINT maintenance_jobs_lease_state_consistent
    CHECK (
      (
        status IN ('leased', 'running')
        AND lease_owner IS NOT NULL
        AND length(trim(lease_owner)) BETWEEN 1 AND 160
        AND lease_token IS NOT NULL
        AND lease_until IS NOT NULL
        AND lease_heartbeat_at IS NOT NULL
      )
      OR
      (
        status NOT IN ('leased', 'running')
        AND lease_owner IS NULL
        AND lease_token IS NULL
        AND lease_until IS NULL
        AND lease_heartbeat_at IS NULL
      )
    );

CREATE INDEX idx_maintenance_jobs_claimable
  ON maintenance_jobs(available_at, scheduled_at, created_at)
  WHERE status = 'queued';

CREATE INDEX idx_maintenance_jobs_expired_lease
  ON maintenance_jobs(lease_until, created_at)
  WHERE status IN ('leased', 'running');

CREATE INDEX idx_maintenance_jobs_replay_lineage
  ON maintenance_jobs(replay_of_job_id)
  WHERE replay_of_job_id IS NOT NULL;

CREATE TABLE maintenance_outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL
    CHECK (event_type ~ '^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,7}$'),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version BETWEEN 1 AND 1000),
  aggregate_type text NOT NULL
    CHECK (aggregate_type IN ('maintenance_job', 'maintenance_finding', 'maintenance_approval')),
  aggregate_id uuid NOT NULL,
  idempotency_key text NOT NULL UNIQUE
    CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 200),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 65536),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'leased', 'delivered', 'dead_letter')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_owner text,
  lease_token uuid,
  lease_until timestamptz,
  delivered_at timestamptz,
  last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 100),
  last_error_summary text CHECK (last_error_summary IS NULL OR length(last_error_summary) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (attempt_count <= max_attempts),
  CHECK (
    (status = 'leased'
      AND lease_owner IS NOT NULL
      AND length(trim(lease_owner)) BETWEEN 1 AND 160
      AND lease_token IS NOT NULL
      AND lease_until IS NOT NULL)
    OR
    (status <> 'leased'
      AND lease_owner IS NULL
      AND lease_token IS NULL
      AND lease_until IS NULL)
  ),
  CHECK (
    (status = 'delivered' AND delivered_at IS NOT NULL)
    OR (status <> 'delivered' AND delivered_at IS NULL)
  )
);

CREATE INDEX idx_maintenance_outbox_claimable
  ON maintenance_outbox_events(available_at, created_at)
  WHERE status = 'queued';

CREATE INDEX idx_maintenance_outbox_expired_lease
  ON maintenance_outbox_events(lease_until, created_at)
  WHERE status = 'leased';

CREATE INDEX idx_maintenance_outbox_aggregate
  ON maintenance_outbox_events(aggregate_type, aggregate_id, created_at DESC);

-- Platform control-plane data remains unavailable to ordinary API runtime.
REVOKE ALL ON TABLE maintenance_jobs, maintenance_outbox_events FROM PUBLIC, app_runtime;

COMMIT;
