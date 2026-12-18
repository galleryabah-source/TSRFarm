-- TSRFarm
-- Migration: 0014_shared_sync_device_identity
-- Tenant-owned device registry and credential verifier foundation.
-- Existing sync_operations.device_id values remain unverified historical identifiers.

BEGIN;

SET LOCAL search_path TO tsrfarm;

CREATE TABLE sync_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  device_code text NOT NULL CHECK (length(trim(device_code)) BETWEEN 2 AND 80),
  display_name text NOT NULL CHECK (length(trim(display_name)) BETWEEN 2 AND 120),
  device_type text NOT NULL CHECK (
    device_type IN ('shared_mobile', 'shared_tablet', 'esp32', 'other')
  ),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'revoked')),
  assigned_membership_id uuid,
  created_by_membership_id uuid NOT NULL,
  revoked_by_membership_id uuid,
  revoked_reason text CHECK (
    revoked_reason IS NULL OR length(trim(revoked_reason)) BETWEEN 3 AND 500
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, device_code),
  FOREIGN KEY (tenant_id, assigned_membership_id)
    REFERENCES tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, revoked_by_membership_id)
    REFERENCES tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL
      AND revoked_by_membership_id IS NOT NULL AND revoked_reason IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL
      AND revoked_by_membership_id IS NULL)
  ),
  CHECK (
    (status = 'active' AND activated_at IS NOT NULL)
    OR (status = 'pending' AND activated_at IS NULL)
    OR status = 'revoked'
  ),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  CHECK (activated_at IS NULL OR activated_at >= created_at)
);

CREATE INDEX idx_sync_devices_tenant_status
  ON sync_devices(tenant_id, status, created_at DESC);
CREATE INDEX idx_sync_devices_assigned_membership
  ON sync_devices(tenant_id, assigned_membership_id)
  WHERE assigned_membership_id IS NOT NULL;

COMMENT ON TABLE sync_devices IS
  'Tenant-owned enrolled device registry. Device UUID/code are identifiers, never proof of possession.';
COMMENT ON COLUMN sync_devices.assigned_membership_id IS
  'Optional tenant membership assignment. Authorization must re-check active membership and active user at request time.';
COMMENT ON COLUMN sync_devices.created_by_membership_id IS
  'Tenant membership that initiated device registration; kept tenant-consistent by composite foreign key.';

CREATE TABLE sync_device_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  device_id uuid NOT NULL,
  secret_hash bytea NOT NULL CHECK (octet_length(secret_hash) = 32),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by_membership_id uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id)
    REFERENCES sync_devices(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, revoked_by_membership_id)
    REFERENCES tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL
      AND revoked_by_membership_id IS NOT NULL)
    OR (status = 'active' AND revoked_at IS NULL
      AND revoked_by_membership_id IS NULL)
  ),
  CHECK (expires_at IS NULL OR expires_at > created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

CREATE UNIQUE INDEX idx_sync_device_credentials_one_active
  ON sync_device_credentials(tenant_id, device_id)
  WHERE status = 'active';
CREATE INDEX idx_sync_device_credentials_device
  ON sync_device_credentials(tenant_id, device_id, created_at DESC);

COMMENT ON TABLE sync_device_credentials IS
  'Revocable device credentials. Stores only a SHA-256 verifier of a uniformly random 256-bit secret; plaintext is never persisted.';
COMMENT ON COLUMN sync_device_credentials.secret_hash IS
  'SHA-256 verifier. This is appropriate only for high-entropy random secrets, not human passwords or low-entropy PINs.';

-- The historical client-supplied value remains for compatibility and audit.
-- Only verified_device_id is a server-resolved, FK-backed device identity.
ALTER TABLE sync_operations
  ADD COLUMN verified_device_id uuid;

ALTER TABLE sync_operations
  ADD CONSTRAINT sync_operations_verified_device_fk
  FOREIGN KEY (tenant_id, verified_device_id)
  REFERENCES sync_devices(tenant_id, id) ON DELETE RESTRICT;

CREATE INDEX idx_sync_operations_verified_device_received
  ON sync_operations(tenant_id, verified_device_id, received_at DESC)
  WHERE verified_device_id IS NOT NULL;
CREATE UNIQUE INDEX idx_sync_operations_verified_idempotency
  ON sync_operations(tenant_id, verified_device_id, operation_id)
  WHERE verified_device_id IS NOT NULL;

COMMENT ON COLUMN sync_operations.device_id IS
  'Legacy/client compatibility identifier. Historical values are untrusted and must not be used as authenticated device identity.';
COMMENT ON COLUMN sync_operations.verified_device_id IS
  'Nullable server-resolved enrolled device identity. NULL denotes a legacy/unverified receipt.';

ALTER TABLE sync_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_devices_tenant_scope ON sync_devices
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE sync_device_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_device_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_device_credentials_tenant_scope ON sync_device_credentials
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Runtime may resolve enrolled devices and verify credentials, but this migration
-- does not grant device enrollment, assignment, credential issuance or revocation.
GRANT SELECT ON sync_devices TO app_runtime;
GRANT SELECT (
  id, tenant_id, device_id, secret_hash, status, created_at, expires_at,
  last_used_at, revoked_at
) ON sync_device_credentials TO app_runtime;
GRANT UPDATE (last_seen_at) ON sync_devices TO app_runtime;
GRANT UPDATE (last_used_at) ON sync_device_credentials TO app_runtime;

COMMIT;
