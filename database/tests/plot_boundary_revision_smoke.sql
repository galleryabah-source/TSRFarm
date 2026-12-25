\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO tsrfarm, public;
DO $boundary_revision$
DECLARE
  column_type text;
  default_value text;
BEGIN
  SELECT format_type(a.atttypid,a.atttypmod), pg_get_expr(d.adbin,d.adrelid)
    INTO column_type,default_value
  FROM pg_attribute a
  JOIN pg_class t ON t.oid=a.attrelid
  LEFT JOIN pg_attrdef d ON d.adrelid=t.oid AND d.adnum=a.attnum
  WHERE t.oid='tsrfarm.plots'::regclass
    AND a.attname='boundary_revision' AND NOT a.attisdropped;
  IF column_type <> 'bigint' OR default_value <> '0' THEN
    RAISE EXCEPTION 'Unexpected boundary_revision type/default: %, %',column_type,default_value;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plots'::regclass
      AND conname='plots_boundary_revision_nonnegative'
  ) THEN
    RAISE EXCEPTION 'Boundary revision non-negative constraint missing';
  END IF;
END;
$boundary_revision$;
ROLLBACK;
