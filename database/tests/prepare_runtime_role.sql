DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime NOLOGIN;
  END IF;
END
$$;

ALTER ROLE app_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
REVOKE CREATE ON SCHEMA tsrfarm FROM app_runtime;
GRANT USAGE ON SCHEMA tsrfarm TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  tenants, tenant_memberships, farms, plots, planting_cycles,
  observations, observation_metrics, audit_logs,
  app_users
TO app_runtime;

-- Global crop catalogs are curated platform reference data. Runtime API
-- requests consume them read-only; catalog writes belong to a separate
-- reviewed maintenance/migration identity.
GRANT SELECT ON crops, crop_varieties, growth_stages, crop_metrics TO app_runtime;
-- Grant sequence access only for append-only runtime paths. Do not expose
-- identity sequences belonging to platform knowledge/maintenance workflows.
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA tsrfarm FROM app_runtime;
DO $runtime_sequences$
DECLARE
  sequence_record record;
BEGIN
  -- Resolve sequence names from PostgreSQL ownership metadata rather than
  -- assuming names derived from column naming conventions.
  FOR sequence_record IN
    SELECT sequence_ns.nspname AS schema_name, sequence_class.relname AS sequence_name
    FROM pg_class sequence_class
    JOIN pg_namespace sequence_ns ON sequence_ns.oid = sequence_class.relnamespace
    JOIN pg_depend dependency
      ON dependency.classid = 'pg_class'::regclass
     AND dependency.objid = sequence_class.oid
     AND dependency.refclassid = 'pg_class'::regclass
     AND dependency.deptype IN ('a', 'i')
    JOIN pg_class owning_table ON owning_table.oid = dependency.refobjid
    JOIN pg_namespace table_ns ON table_ns.oid = owning_table.relnamespace
    WHERE sequence_class.relkind = 'S'
      AND sequence_ns.nspname = 'tsrfarm'
      AND table_ns.nspname = 'tsrfarm'
      AND owning_table.relname IN ('audit_logs', 'sync_changes', 'sync_bootstrap_items')
  LOOP
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I.%I TO app_runtime',
      sequence_record.schema_name, sequence_record.sequence_name);
  END LOOP;
END
$runtime_sequences$;

GRANT SELECT ON published_crop_encyclopedia TO app_runtime;

-- Login-capable CI identity for API integration tests. This role inherits the
-- restricted runtime grants but is not a table owner and has no BYPASSRLS.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime_ci') THEN
    CREATE ROLE app_runtime_ci LOGIN INHERIT PASSWORD 'ci-only-not-for-production';
  END IF;
END
$$;
ALTER ROLE app_runtime_ci LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD 'ci-only-not-for-production';
GRANT app_runtime TO app_runtime_ci;
