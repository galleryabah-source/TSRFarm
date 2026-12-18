-- TSRFarm: bootstrap snapshot accounting and terminal lifecycle metadata.
-- This migration does not set deployment quotas or create a cleanup worker.
BEGIN;

SET LOCAL search_path TO tsrfarm;

ALTER TABLE sync_bootstrap_sessions
  ADD COLUMN payload_bytes bigint NOT NULL DEFAULT 0
    CHECK (payload_bytes >= 0),
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN invalidated_at timestamptz,
  ADD CONSTRAINT sync_bootstrap_sessions_single_terminal_state
    CHECK (NOT (completed_at IS NOT NULL AND invalidated_at IS NOT NULL)),
  ADD CONSTRAINT sync_bootstrap_sessions_completed_after_creation
    CHECK (completed_at IS NULL OR completed_at >= created_at),
  ADD CONSTRAINT sync_bootstrap_sessions_invalidated_after_creation
    CHECK (invalidated_at IS NULL OR invalidated_at >= created_at);

-- Backfill existing sessions using the exact JSONB payload-size metric used
-- by quota accounting. This is not a measurement of total physical disk use.
UPDATE sync_bootstrap_sessions AS s
SET payload_bytes = COALESCE((
  SELECT SUM(octet_length(i.payload::text)::bigint)
  FROM sync_bootstrap_items AS i
  WHERE i.session_id = s.id
    AND i.tenant_id = s.tenant_id
), 0);

CREATE INDEX idx_sync_bootstrap_sessions_active_expiry
  ON sync_bootstrap_sessions(tenant_id, expires_at)
  WHERE completed_at IS NULL AND invalidated_at IS NULL;

COMMENT ON COLUMN sync_bootstrap_sessions.payload_bytes IS
  'Sum of octet_length(payload::text) across session items; logical serialized JSON bytes in the database encoding, not compressed or total physical storage.';
COMMENT ON COLUMN sync_bootstrap_sessions.completed_at IS
  'Timestamp when the client acknowledged applying the complete bootstrap snapshot.';
COMMENT ON COLUMN sync_bootstrap_sessions.invalidated_at IS
  'Timestamp when the snapshot was administratively or security-invalidated.';

-- Runtime may update only bootstrap accounting and lifecycle fields.
-- It still cannot delete snapshot rows or rewrite snapshot contents.
GRANT UPDATE(payload_bytes, completed_at, invalidated_at)
  ON sync_bootstrap_sessions TO app_runtime;

COMMIT;
