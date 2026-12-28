-- TSRFARM
-- Migration: 0060_weather_location_revision_lock
-- Expose a narrow RLS-scoped row-lock capability to the weather worker.
BEGIN;
SET LOCAL search_path TO tsrfarm, public;

DO $weather_location_lock_owner$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='weather_location_lock_owner') THEN
    CREATE ROLE weather_location_lock_owner NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END;
$weather_location_lock_owner$;
ALTER ROLE weather_location_lock_owner NOLOGIN NOSUPERUSER NOBYPASSRLS
  NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
GRANT USAGE ON SCHEMA tsrfarm TO weather_location_lock_owner;
GRANT SELECT ON tsrfarm.weather_locations TO weather_location_lock_owner;
-- PostgreSQL requires UPDATE privilege on at least one column for SELECT ... FOR SHARE.
-- Grant only the revision column to this NOLOGIN function owner; no UPDATE statement exists in the function.
GRANT UPDATE (location_revision) ON tsrfarm.weather_locations TO weather_location_lock_owner;

CREATE OR REPLACE FUNCTION tsrfarm.weather_lock_location_revision(
  p_tenant_id uuid,
  p_location_id uuid
)
RETURNS TABLE (
  location_revision bigint,
  latitude numeric,
  longitude numeric,
  is_active boolean
)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
  SELECT location.location_revision, location.latitude, location.longitude, location.is_active
  FROM tsrfarm.weather_locations AS location
  WHERE location.tenant_id = p_tenant_id
    AND location.id = p_location_id
  FOR SHARE
$function$;

-- The dedicated NOLOGIN owner has SELECT plus the minimum column-level UPDATE
-- privilege PostgreSQL requires for row locking; it does not own the table and
-- cannot bypass forced RLS. The worker receives EXECUTE, never table UPDATE.
ALTER FUNCTION tsrfarm.weather_lock_location_revision(uuid,uuid)
  OWNER TO weather_location_lock_owner;
-- Harden the new function owner's default ACL as well as this concrete function.
-- Without this, a NULL proacl is interpreted by PostgreSQL as the built-in
-- PUBLIC EXECUTE default when catalog checks expand acldefault().
ALTER DEFAULT PRIVILEGES FOR ROLE weather_location_lock_owner IN SCHEMA tsrfarm
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.weather_lock_location_revision(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tsrfarm.weather_lock_location_revision(uuid,uuid)
  TO app_runtime, weather_ingestion_runtime;

COMMIT;
