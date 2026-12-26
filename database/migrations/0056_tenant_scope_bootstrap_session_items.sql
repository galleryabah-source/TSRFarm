-- TSRFarm
-- Migration: 0056_tenant_scope_bootstrap_session_items
-- Ensure a bootstrap item can only belong to a session in the same tenant.

BEGIN;

SET LOCAL search_path TO tsrfarm;

-- The parent session ID is globally unique, but the composite key makes
-- tenant ownership part of the database-enforced relationship.
ALTER TABLE sync_bootstrap_sessions
  ADD CONSTRAINT sync_bootstrap_sessions_tenant_id_id_key
  UNIQUE (tenant_id, id);

-- Replace the ID-only cascade with a tenant-aware composite foreign key.
-- Existing mismatched rows, if any, intentionally make this migration fail
-- rather than silently reassigning ownership.
ALTER TABLE sync_bootstrap_items
  DROP CONSTRAINT sync_bootstrap_items_session_id_fkey;

ALTER TABLE sync_bootstrap_items
  ADD CONSTRAINT sync_bootstrap_items_tenant_session_fkey
  FOREIGN KEY (tenant_id, session_id)
  REFERENCES sync_bootstrap_sessions (tenant_id, id)
  ON DELETE CASCADE;

COMMIT;
