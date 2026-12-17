-- Smart Tani AI
-- Migration: 0007_tenant_identity_bootstrap_and_audit_hardening
-- Permit authenticated membership discovery before tenant context is selected.
-- app.auth_subject is set only by trusted backend code after token verification.

BEGIN;

SET LOCAL search_path TO tsrfarm, pg_catalog;

ALTER TABLE app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_users FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS app_users_self_read ON app_users;
CREATE POLICY app_users_self_read ON app_users
  FOR SELECT
  USING (
    auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
  );

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON app_users FROM app_runtime;
GRANT SELECT ON app_users TO app_runtime;

DROP POLICY IF EXISTS memberships_tenant_scope ON tenant_memberships;
DROP POLICY IF EXISTS memberships_select_scope ON tenant_memberships;
DROP POLICY IF EXISTS memberships_insert_scope ON tenant_memberships;
DROP POLICY IF EXISTS memberships_update_scope ON tenant_memberships;
DROP POLICY IF EXISTS memberships_delete_scope ON tenant_memberships;

CREATE POLICY memberships_select_scope ON tenant_memberships
  FOR SELECT
  USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    OR (
      status = 'active'
      AND user_id IN (SELECT id FROM app_users)
    )
  );

CREATE POLICY memberships_insert_scope ON tenant_memberships
  FOR INSERT
  WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY memberships_update_scope ON tenant_memberships
  FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY memberships_delete_scope ON tenant_memberships
  FOR DELETE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS tenants_tenant_scope ON tenants;
DROP POLICY IF EXISTS tenants_select_scope ON tenants;
DROP POLICY IF EXISTS tenants_update_scope ON tenants;

CREATE POLICY tenants_select_scope ON tenants
  FOR SELECT
  USING (
    id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    OR EXISTS (
      SELECT 1
      FROM tenant_memberships tm
      WHERE tm.tenant_id = tenants.id
        AND tm.status = 'active'
    )
  );

CREATE POLICY tenants_update_scope ON tenants
  FOR UPDATE
  USING (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Runtime may append and read audit events in its tenant, but cannot rewrite history.
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON audit_logs FROM app_runtime;
GRANT SELECT, INSERT ON audit_logs TO app_runtime;

COMMIT;
