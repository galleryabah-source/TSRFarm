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

-- PostgreSQL applies UPDATE row-security policy checks to row-locking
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
  WHERE u.auth_issuer = $1
    AND u.auth_subject = $2
    AND u.status = 'active'
  LIMIT 1
  FOR SHARE OF u
$function$;

ALTER FUNCTION tsrfarm.lock_active_app_user(text, text) OWNER TO app_identity_lock;
REVOKE ALL ON FUNCTION tsrfarm.lock_active_app_user(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tsrfarm.lock_active_app_user(text, text) TO app_runtime;

COMMIT;
