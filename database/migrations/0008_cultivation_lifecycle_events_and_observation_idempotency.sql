-- TSRFarm
-- Migration: 0008_cultivation_lifecycle_events_and_observation_idempotency
-- Adds append-only lifecycle history and payload-safe observation replay detection.

BEGIN;

SET LOCAL search_path TO tsrfarm, pg_catalog;

ALTER TABLE observations
  ADD COLUMN request_hash char(64);

CREATE TABLE planting_cycle_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  event_type text NOT NULL CHECK (
    event_type IN ('cycle_created', 'status_changed', 'stage_changed')
  ),
  from_value jsonb,
  to_value jsonb NOT NULL,
  actor_user_id uuid REFERENCES app_users(id) ON DELETE SET NULL,
  request_id text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, planting_cycle_id)
    REFERENCES planting_cycles(tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE planting_cycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE planting_cycle_events FORCE ROW LEVEL SECURITY;
CREATE POLICY planting_cycle_events_tenant_scope ON planting_cycle_events
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE INDEX idx_cycle_events_tenant_cycle_time
  ON planting_cycle_events(tenant_id, planting_cycle_id, occurred_at DESC, id);

CREATE INDEX idx_observations_tenant_mutation
  ON observations(tenant_id, client_mutation_id)
  WHERE client_mutation_id IS NOT NULL;

-- Runtime may append lifecycle history and observations, but cannot rewrite them.
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON planting_cycle_events FROM app_runtime;
GRANT SELECT, INSERT ON planting_cycle_events TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON observations, observation_metrics FROM app_runtime;
GRANT SELECT, INSERT ON observations, observation_metrics TO app_runtime;

COMMIT;
