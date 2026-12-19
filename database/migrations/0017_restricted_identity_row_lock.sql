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

CREATE OR REPLACE FUNCTION tsrfarm.lock_active_app_user(p_issuer text, p_subject text)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm
AS $function$
  SELECT u.id
  FROM tsrfarm.app_users AS u
  WHERE p_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
    AND p_subject = NULLIF(current_setting('app.auth_subject', true), '')
    AND u.auth_issuer = p_issuer
    AND u.auth_subject = p_subject
    AND u.status = 'active'
  LIMIT 1
  FOR SHARE OF u
$function$;

ALTER FUNCTION tsrfarm.lock_active_app_user(text, text) OWNER TO app_identity_lock;
REVOKE ALL ON FUNCTION tsrfarm.lock_active_app_user(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tsrfarm.lock_active_app_user(text, text) TO app_runtime;

COMMIT;
