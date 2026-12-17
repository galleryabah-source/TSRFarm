DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA tsrfarm TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  tenants, tenant_memberships, farms, plots, planting_cycles,
  observations, observation_metrics, audit_logs,
  app_users, crops, crop_varieties, growth_stages, crop_metrics
TO app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA tsrfarm TO app_runtime;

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
GRANT app_runtime TO app_runtime_ci;
