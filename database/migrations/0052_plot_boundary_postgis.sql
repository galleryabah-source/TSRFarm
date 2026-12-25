-- Add optional, tenant-owned plot boundary geometry using PostGIS.
-- Extension provisioning is a privileged migration prerequisite; application runtime
-- must never receive extension-management or DDL privileges.
BEGIN;
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA public;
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
