-- TSRFarm
-- Migration: 0016_bind_bootstrap_sessions_to_verified_device
-- Prevent a different enrolled device from reading a bootstrap session identifier.

BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE sync_bootstrap_sessions
  ADD COLUMN verified_device_id uuid;

ALTER TABLE sync_bootstrap_sessions
  ADD CONSTRAINT sync_bootstrap_sessions_verified_device_fk
  FOREIGN KEY (tenant_id, verified_device_id)
  REFERENCES sync_devices(tenant_id, id) ON DELETE RESTRICT;

CREATE INDEX idx_sync_bootstrap_sessions_verified_device
  ON sync_bootstrap_sessions(tenant_id, verified_device_id, expires_at DESC)
  WHERE verified_device_id IS NOT NULL;

COMMENT ON COLUMN sync_bootstrap_sessions.verified_device_id IS
  'Server-resolved enrolled device that created this snapshot. NULL identifies legacy sessions created before device binding; those sessions cannot be paged by the verified-device API.';

COMMIT;
