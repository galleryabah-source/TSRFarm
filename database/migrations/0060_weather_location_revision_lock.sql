-- TSRFARM
-- Migration: 0060_weather_location_revision_lock
-- Expose a narrow RLS-scoped row-lock capability to the weather worker.
BEGIN;
SET LOCAL search_path TO tsrfarm, public;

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

-- app_runtime already has tenant-scoped UPDATE authority on weather_locations.
-- Using it as the function owner grants no direct UPDATE privilege to the worker.
ALTER FUNCTION tsrfarm.weather_lock_location_revision(uuid,uuid) OWNER TO app_runtime;
REVOKE ALL ON FUNCTION tsrfarm.weather_lock_location_revision(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tsrfarm.weather_lock_location_revision(uuid,uuid)
  TO app_runtime, weather_ingestion_runtime;

COMMIT;
