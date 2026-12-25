\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO tsrfarm, public;

DO $plot_spatial_schema$
DECLARE
  boundary_type text;
  boundary_srid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname='postgis') THEN
    RAISE EXCEPTION 'PostGIS extension is required';
  END IF;

  SELECT format_type(a.atttypid,a.atttypmod), postgis_typmod_srid(a.atttypmod)
    INTO boundary_type,boundary_srid
  FROM pg_attribute a
  WHERE a.attrelid='tsrfarm.plots'::regclass
    AND a.attname='boundary' AND NOT a.attisdropped;

  IF boundary_type NOT LIKE 'geometry(MultiPolygon,4326)%' OR boundary_srid <> 4326 THEN
    RAISE EXCEPTION 'Unexpected plot boundary type/SRID: %, %',boundary_type,boundary_srid;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plots'::regclass
      AND conname='plots_boundary_valid_wgs84_check'
  ) THEN
    RAISE EXCEPTION 'Plot boundary validity constraint is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class idx ON idx.oid=i.indexrelid
    WHERE i.indrelid='tsrfarm.plots'::regclass
      AND idx.relname='idx_plots_boundary_gist'
      AND i.indisvalid
  ) THEN
    RAISE EXCEPTION 'Plot boundary GiST index is missing or invalid';
  END IF;

  IF NOT ST_IsValid(ST_GeomFromText(
    'MULTIPOLYGON(((107 -6.8,107.001 -6.8,107.001 -6.801,107 -6.801,107 -6.8)))',4326
  )) THEN
    RAISE EXCEPTION 'Valid WGS84 MultiPolygon fixture was rejected';
  END IF;
END;
$plot_spatial_schema$;

ROLLBACK;
