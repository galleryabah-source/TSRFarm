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
GRANT USAGE, SELECT ON SEQUENCE
  audit_logs_id_seq,
  sync_changes_change_cursor_seq,
  sync_bootstrap_items_item_cursor_seq
TO app_runtime;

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
