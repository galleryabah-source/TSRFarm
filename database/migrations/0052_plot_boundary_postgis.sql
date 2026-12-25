-- Add optional, tenant-owned plot boundary geometry using PostGIS.
-- Extension provisioning is a privileged migration prerequisite; application runtime
-- must never receive extension-management or DDL privileges.
BEGIN;
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA public;

-- Some PostGIS container images also provision postgis_topology and grant
-- PUBLIC sequence privileges in its schema. Runtime identities must not
-- inherit extension-owned sequence access; the application uses no topology
-- objects. Preserve extension ownership and metadata while removing access.
DO $postgis_extension_acl$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'topology') THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA topology FROM PUBLIC';
    EXECUTE 'REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA topology FROM app_runtime';
    EXECUTE 'REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA topology FROM app_runtime_ci';
  END IF;
END;
$postgis_extension_acl$;

SET LOCAL search_path TO tsrfarm, public;

ALTER TABLE plots
  ADD COLUMN boundary geometry(MultiPolygon, 4326);

ALTER TABLE plots
  ADD CONSTRAINT plots_boundary_valid_wgs84_check
  CHECK (
    boundary IS NULL OR (
      NOT ST_IsEmpty(boundary)
      AND ST_IsValid(boundary)
      AND ST_SRID(boundary) = 4326
      AND ST_NPoints(boundary) BETWEEN 4 AND 10000
    )
  );

CREATE INDEX idx_plots_boundary_gist
  ON plots USING GIST (boundary)
  WHERE boundary IS NOT NULL;

COMMENT ON COLUMN plots.boundary IS
  'Optional authoritative plot boundary as valid WGS84 MultiPolygon (SRID 4326). NULL means boundary has not been surveyed or imported.';

COMMIT;
