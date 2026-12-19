-- TSRFARM
-- Migration: 0020_serialize_tenant_lifecycle_authorization
-- Serialize active tenant authorization against concurrent tenant suspension.
-- Lock order: app_user -> tenant -> tenant_membership -> domain rows.
-- The identity-lock role receives UPDATE(id) only, never tenant status mutation.

BEGIN;

GRANT SELECT ON TABLE tsrfarm.tenants, tsrfarm.tenant_memberships, tsrfarm.app_users
  TO app_identity_lock;
GRANT UPDATE (id) ON TABLE tsrfarm.tenants TO app_identity_lock;

-- Runtime application traffic has no tenant lifecycle mutation path. Remove
-- its broad UPDATE grant; tenant lifecycle administration must use a separate,
-- explicitly controlled principal/workflow.
REVOKE UPDATE ON TABLE tsrfarm.tenants FROM app_runtime;

DROP POLICY IF EXISTS tenants_identity_lock ON tsrfarm.tenants;
CREATE POLICY tenants_identity_lock
  ON tsrfarm.tenants
  FOR UPDATE
  TO app_identity_lock
  USING (
    status = 'active'
    AND EXISTS (
      SELECT 1
      FROM tsrfarm.app_users AS u
      WHERE u.auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
        AND u.auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
        AND u.status = 'active'
    )
    AND EXISTS (
      SELECT 1
      FROM tsrfarm.tenant_memberships AS tm
      WHERE tm.tenant_id = tenants.id
        AND tm.status = 'active'
        AND tm.user_id IN (
          SELECT u.id
          FROM tsrfarm.app_users AS u
          WHERE u.auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
            AND u.auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
            AND u.status = 'active'
        )
    )
  )
  WITH CHECK (
    status = 'active'
    AND EXISTS (
      SELECT 1
      FROM tsrfarm.app_users AS u
      WHERE u.auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
        AND u.auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
        AND u.status = 'active'
    )
    AND EXISTS (
      SELECT 1
      FROM tsrfarm.tenant_memberships AS tm
      WHERE tm.tenant_id = tenants.id
        AND tm.status = 'active'
        AND tm.user_id IN (
          SELECT u.id
          FROM tsrfarm.app_users AS u
          WHERE u.auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
            AND u.auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
            AND u.status = 'active'
        )
    )
  );

-- Lock the tenant row before membership. This creates one deterministic order
-- for all request authorization paths: app_user -> tenant -> membership.
-- A tenant status UPDATE takes a conflicting row lock and cannot commit while
-- an already-authorized request retains this SHARE lock.
CREATE OR REPLACE FUNCTION tsrfarm.lock_active_tenant_membership(
  p_tenant_id uuid,
  p_user_id uuid
)
RETURNS TABLE(id uuid, role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_tenant_id uuid;
BEGIN
  SELECT t.id
    INTO v_tenant_id
  FROM tsrfarm.tenants AS t
  WHERE t.id = p_tenant_id
    AND t.status = 'active'
  FOR SHARE OF t;

  IF v_tenant_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT tm.id, tm.role
  FROM tsrfarm.tenant_memberships AS tm
  WHERE tm.tenant_id = v_tenant_id
    AND tm.user_id = p_user_id
    AND tm.status = 'active'
    AND EXISTS (
      SELECT 1
      FROM tsrfarm.app_users AS u
      WHERE u.id = p_user_id
        AND u.auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
        AND u.auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
        AND u.status = 'active'
    )
  LIMIT 1
  FOR SHARE OF tm;
END;
$function$;

ALTER FUNCTION tsrfarm.lock_active_tenant_membership(uuid, uuid)
  OWNER TO app_identity_lock;
REVOKE ALL ON FUNCTION tsrfarm.lock_active_tenant_membership(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tsrfarm.lock_active_tenant_membership(uuid, uuid) TO app_runtime;

COMMIT;
