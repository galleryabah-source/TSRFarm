-- Disposable CI identity only. Never reuse this password outside local/CI tests.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='bootstrap_cleanup_ci') THEN
    CREATE ROLE bootstrap_cleanup_ci LOGIN PASSWORD 'ci-only-not-for-production'
      NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END
$$;

ALTER ROLE bootstrap_cleanup_ci LOGIN PASSWORD 'ci-only-not-for-production'
  NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
GRANT bootstrap_cleanup_worker TO bootstrap_cleanup_ci;
