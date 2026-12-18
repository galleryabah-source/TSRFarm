-- TSRFarm
-- Migration: 0015_sync_device_enrollment_and_verified_receipts
-- Short-lived single-use enrollment challenges and verified receipt idempotency.

BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE sync_device_enrollment_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  device_id uuid NOT NULL,
  code_hash bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  FOREIGN KEY (tenant_id, device_id)
    REFERENCES sync_devices(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

CREATE UNIQUE INDEX idx_sync_device_enrollment_one_open
  ON sync_device_enrollment_challenges(tenant_id, device_id)
  WHERE consumed_at IS NULL;
CREATE INDEX idx_sync_device_enrollment_expiry
  ON sync_device_enrollment_challenges(expires_at)
  WHERE consumed_at IS NULL;

ALTER TABLE sync_device_enrollment_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_device_enrollment_challenges FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_device_enrollment_tenant_scope
  ON sync_device_enrollment_challenges
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- API routes enforce owner/admin authorization before lifecycle writes.
-- RLS remains the tenant boundary; database runtime is not a migration owner.
REVOKE INSERT ON sync_devices FROM app_runtime;
GRANT INSERT (tenant_id,device_code,display_name,device_type,assigned_membership_id,created_by_membership_id)
  ON sync_devices TO app_runtime;
GRANT UPDATE (display_name, assigned_membership_id, status, updated_at, activated_at,
  revoked_by_membership_id, revoked_reason, revoked_at) ON sync_devices TO app_runtime;

REVOKE INSERT ON sync_device_credentials FROM app_runtime;
GRANT INSERT (tenant_id,device_id,secret_hash,created_by_membership_id)
  ON sync_device_credentials TO app_runtime;
GRANT UPDATE (status, revoked_at, revoked_by_membership_id, last_used_at)
  ON sync_device_credentials TO app_runtime;

GRANT SELECT ON sync_device_enrollment_challenges TO app_runtime;
GRANT INSERT (tenant_id,device_id,code_hash,created_by_membership_id,expires_at)
  ON sync_device_enrollment_challenges TO app_runtime;
GRANT UPDATE (consumed_at) ON sync_device_enrollment_challenges TO app_runtime;

-- Preserve the old client-keyed uniqueness only for unverified historical rows.
-- New writes are unique by server-resolved enrolled device identity.
ALTER TABLE sync_operations
  DROP CONSTRAINT IF EXISTS sync_operations_tenant_id_device_id_operation_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_operations_legacy_idempotency
  ON sync_operations(tenant_id, device_id, operation_id)
  WHERE verified_device_id IS NULL;
ALTER TABLE sync_operations
  ADD CONSTRAINT sync_operations_verified_device_mirror_check
  CHECK (verified_device_id IS NULL OR device_id = verified_device_id);

COMMIT;
