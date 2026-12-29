-- TSRFARM
-- Migration: 0057_cime_consumer_inbox_and_care_completion_receipts
-- Durable idempotent consumer boundary for care_task.completed schema v1.

BEGIN;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cime_event_consumer') THEN
    CREATE ROLE cime_event_consumer NOLOGIN NOINHERIT;
  END IF;
END;
$roles$;

CREATE TABLE tsrfarm.cime_consumer_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL UNIQUE,
  idempotency_key text NOT NULL UNIQUE,
  event_type text NOT NULL,
  schema_version integer NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT cime_consumer_inbox_event_type_check
    CHECK (event_type = 'care_task.completed' AND schema_version = 1),
  CONSTRAINT cime_consumer_inbox_idempotency_key_check
    CHECK (length(idempotency_key) BETWEEN 1 AND 240),
  CONSTRAINT cime_consumer_inbox_payload_check
    CHECK (
      jsonb_typeof(payload) = 'object'
      AND payload ? 'tenantId'
      AND payload ? 'plantingCycleId'
      AND payload ? 'careTaskId'
      AND payload ? 'correlationId'
    )
);

CREATE TABLE tsrfarm.cime_care_task_completion_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inbox_id uuid NOT NULL UNIQUE
    REFERENCES tsrfarm.cime_consumer_inbox(id) ON DELETE RESTRICT,
  event_id uuid NOT NULL UNIQUE,
  idempotency_key text NOT NULL UNIQUE,
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  care_task_id uuid NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT cime_care_task_receipt_key_check
    CHECK (idempotency_key = 'care_task.completed:' || tenant_id::text || ':' || care_task_id::text)
);

CREATE INDEX cime_consumer_inbox_received_idx
  ON tsrfarm.cime_consumer_inbox (received_at, id);

-- The receipt is tenant-owned data. The consumer is a narrowly privileged
-- cross-tenant service, so give only this capability role an explicit service
-- policy while retaining ENABLE + FORCE RLS for every other access path.
ALTER TABLE tsrfarm.cime_care_task_completion_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE tsrfarm.cime_care_task_completion_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY cime_consumer_receipt_service_access
  ON tsrfarm.cime_care_task_completion_receipts
  FOR ALL TO cime_event_consumer
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    OR pg_has_role(session_user, 'cime_event_consumer', 'member')
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    OR pg_has_role(session_user, 'cime_event_consumer', 'member')
  );

REVOKE ALL ON TABLE tsrfarm.cime_consumer_inbox FROM PUBLIC, app_runtime, cime_monitor_worker;
REVOKE ALL ON TABLE tsrfarm.cime_care_task_completion_receipts FROM PUBLIC, app_runtime, cime_monitor_worker;
GRANT SELECT, INSERT ON TABLE tsrfarm.cime_consumer_inbox TO cime_event_consumer;
GRANT SELECT, INSERT ON TABLE tsrfarm.cime_care_task_completion_receipts TO cime_event_consumer;
GRANT USAGE ON SCHEMA tsrfarm TO cime_event_consumer;

COMMENT ON TABLE tsrfarm.cime_consumer_inbox IS
  'Durable inbox for CIME consumers. Unique event and idempotency keys make duplicate delivery observable without duplicate processing.';
COMMENT ON TABLE tsrfarm.cime_care_task_completion_receipts IS
  'Atomic durable receipt side effect for care_task.completed schema v1. One receipt per idempotency key.';

COMMIT;
