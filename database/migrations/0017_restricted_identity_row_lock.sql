-- TSRFARM
-- Migration: 0017_restricted_identity_row_lock
-- Keep app_runtime read-only on app_users while allowing the API to retain
-- an identity row lock for the duration of its tenant transaction.

BEGIN;

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_identity_lock') THEN
    CREATE ROLE app_identity_lock NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$role$;

ALTER ROLE app_identity_lock NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

GRANT USAGE ON SCHEMA tsrfarm TO app_identity_lock;
GRANT SELECT ON TABLE tsrfarm.app_users TO app_identity_lock;
GRANT UPDATE (id) ON TABLE tsrfarm.app_users TO app_identity_lock;

-- The original self-read policy matched auth_subject alone. Subjects are only
-- unique within an issuer, so bind all runtime identity visibility to both
-- verified OIDC claims before membership discovery.
DROP POLICY IF EXISTS app_users_self_read ON tsrfarm.app_users;
CREATE POLICY app_users_self_read
  ON tsrfarm.app_users
  FOR SELECT
  USING (
    auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
    AND auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
  );

-- PostgreSQL applies UPDATE row-security policy checks to row-locking to row-locking
-- SELECT ... FOR SHARE operations. Scope this policy to the non-login function
-- owner and only the identity already established by trusted transaction GUCs.
DROP POLICY IF EXISTS app_users_identity_lock ON tsrfarm.app_users;
CREATE POLICY app_users_identity_lock
  ON tsrfarm.app_users
  FOR UPDATE
  TO app_identity_lock
  USING (
    auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
    AND auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
  )
  WITH CHECK (
    auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
    AND auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
  );

-- Membership is resolved before app.tenant_id exists. Give only the isolated
-- function owner a row-lock policy limited to the authenticated user's active
-- membership; app_runtime retains its tenant-context-bound UPDATE policy.
GRANT SELECT ON TABLE tsrfarm.tenants, tsrfarm.tenant_memberships TO app_identity_lock;
GRANT UPDATE (id) ON TABLE tsrfarm.tenant_memberships TO app_identity_lock;

DROP POLICY IF EXISTS memberships_identity_lock ON tsrfarm.tenant_memberships;
CREATE POLICY memberships_identity_lock
  ON tsrfarm.tenant_memberships
  FOR UPDATE
  TO app_identity_lock
  USING (
    status = 'active'
    AND user_id IN (
      SELECT id
      FROM tsrfarm.app_users
      WHERE auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
        AND auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
    )
  )
  WITH CHECK (
    status = 'active'
    AND user_id IN (
      SELECT id
      FROM tsrfarm.app_users
      WHERE auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
        AND auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
    )
  );

CREATE OR REPLACE FUNCTION tsrfarm.lock_active_tenant_membership(
  p_tenant_id uuid,
  p_user_id uuid
)
RETURNS TABLE(id uuid, role text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm
AS $function$
  SELECT tm.id, tm.role
  FROM tsrfarm.tenant_memberships AS tm
  JOIN tsrfarm.tenants AS t ON t.id = tm.tenant_id
  WHERE tm.tenant_id = $1
    AND tm.user_id = $2
    AND tm.status = 'active'
    AND t.status = 'active'
    AND EXISTS (
      SELECT 1
      FROM tsrfarm.app_users AS u
      WHERE u.id = tm.user_id
        AND u.id = $2
        AND u.auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
        AND u.auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
        AND u.status = 'active'
    )
  LIMIT 1
  FOR SHARE OF tm
$function$;

ALTER FUNCTION tsrfarm.lock_active_tenant_membership(uuid, uuid) OWNER TO app_identity_lock;
REVOKE ALL ON FUNCTION tsrfarm.lock_active_tenant_membership(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tsrfarm.lock_active_tenant_membership(uuid, uuid) TO app_runtime;

CREATE OR REPLACE FUNCTION tsrfarm.lock_active_app_user(p_issuer text, p_subject text)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm
AS $function$
  SELECT u.id
  FROM tsrfarm.app_users AS u
  -- RLS enforces the verified issuer/subject transaction context. Positional
  -- arguments avoid SQL-language parameter-name resolution ambiguity.
  WHERE $1 = NULLIF(current_setting('app.auth_issuer', true), '')
    AND $2 = NULLIF(current_setting('app.auth_subject', true), '')
    AND u.auth_issuer = $1
    AND u.auth_subject = $2
    AND u.status = 'active'
  LIMIT 1
  FOR SHARE OF u
$function$;

ALTER FUNCTION tsrfarm.lock_active_app_user(text, text) OWNER TO app_identity_lock;
REVOKE ALL ON FUNCTION tsrfarm.lock_active_app_user(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tsrfarm.lock_active_app_user(text, text) TO app_runtime;

COMMIT;
