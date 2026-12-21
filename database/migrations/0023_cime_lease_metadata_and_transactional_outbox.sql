-- TSRFARM CIME durable execution foundation.
-- Migration: 0023_cime_lease_metadata_and_transactional_outbox
-- Adds durable protocol metadata to the canonical maintenance registry.
-- This migration does not create workers, claim functions, or grant runtime access.

BEGIN;

ALTER TABLE tsrfarm.maintenance_jobs
  ADD COLUMN lease_owner text,
  ADD COLUMN lease_generation bigint NOT NULL DEFAULT 0
    CHECK (lease_generation >= 0),
  ADD COLUMN lease_heartbeat_at timestamptz,
  ADD COLUMN available_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN input_hash char(64)
    CHECK (input_hash IS NULL OR input_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN last_error_code text
    CHECK (last_error_code IS NULL OR length(last_error_code) <= 120),
  ADD COLUMN last_error_summary text
    CHECK (last_error_summary IS NULL OR length(last_error_summary) <= 2000),
  ADD COLUMN cancel_requested_at timestamptz,
  ADD COLUMN replay_of_job_id uuid
    REFERENCES tsrfarm.maintenance_jobs(id) ON DELETE RESTRICT;

CREATE INDEX idx_maintenance_jobs_available
  ON tsrfarm.maintenance_jobs(available_at, scheduled_at, created_at)
  WHERE status = 'queued';

CREATE INDEX idx_maintenance_jobs_expired_lease
  ON tsrfarm.maintenance_jobs(lease_until)
  WHERE status IN ('leased', 'running');

CREATE TABLE tsrfarm.maintenance_outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL
    CHECK (event_type ~ '^[a-z][a-z0-9_.-]{1,119}$'),
  aggregate_type text NOT NULL
    CHECK (length(aggregate_type) BETWEEN 1 AND 80),
  aggregate_id text NOT NULL
    CHECK (length(aggregate_id) BETWEEN 1 AND 160),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0),
  idempotency_key text NOT NULL UNIQUE
    CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (octet_length(payload::text) <= 65536),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'leased', 'delivered', 'dead_letter')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts BETWEEN 1 AND 30),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_owner text,
  lease_generation bigint NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_until timestamptz,
  delivered_at timestamptz,
  last_error_code text
    CHECK (last_error_code IS NULL OR length(last_error_code) <= 120),
  last_error_summary text
    CHECK (last_error_summary IS NULL OR length(last_error_summary) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (status = 'leased' AND lease_owner IS NOT NULL
      AND lease_until IS NOT NULL AND lease_generation > 0)
    OR
    (status <> 'leased' AND lease_owner IS NULL AND lease_until IS NULL)
  ),
  CHECK (
    (status = 'delivered' AND delivered_at IS NOT NULL)
    OR (status <> 'delivered' AND delivered_at IS NULL)
  )
);

CREATE INDEX idx_maintenance_outbox_claimable
  ON tsrfarm.maintenance_outbox_events(available_at, created_at)
  WHERE status = 'queued';

CREATE INDEX idx_maintenance_outbox_expired_lease
  ON tsrfarm.maintenance_outbox_events(lease_until)
  WHERE status = 'leased';

-- Platform control-plane data is not available to the tenant API runtime.
REVOKE ALL ON TABLE tsrfarm.maintenance_outbox_events FROM PUBLIC;
REVOKE ALL ON TABLE tsrfarm.maintenance_outbox_events FROM app_runtime;
REVOKE ALL ON TABLE tsrfarm.maintenance_outbox_events FROM app_runtime_ci;

COMMIT;
