-- Run after migration and prepare_runtime_role.sql as a database owner.
\set ON_ERROR_STOP on

INSERT INTO tenants (id, name, slug) VALUES
  ('10000000-0000-0000-0000-000000000001', 'Tenant Alpha', 'tenant-alpha'),
  ('20000000-0000-0000-0000-000000000002', 'Tenant Beta', 'tenant-beta');

INSERT INTO farms (id, tenant_id, name) VALUES
  ('10000000-0000-0000-0000-000000000011', '10000000-0000-0000-0000-000000000001', 'Alpha Farm'),
  ('20000000-0000-0000-0000-000000000022', '20000000-0000-0000-0000-000000000002', 'Beta Farm');

BEGIN;
SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id', '10000000-0000-0000-0000-000000000001', true);

DO $$
DECLARE visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM farms;
  IF visible_count <> 1 THEN
    RAISE EXCEPTION 'RLS read isolation failed: expected 1 farm, got %', visible_count;
  END IF;
END
$$;

DO $$
BEGIN
  BEGIN
    INSERT INTO farms (tenant_id, name)
    VALUES ('20000000-0000-0000-0000-000000000002', 'Unauthorized Beta Farm');
    RAISE EXCEPTION 'RLS write isolation failed: cross-tenant insert unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL; -- Expected RLS WITH CHECK rejection.
  END;
END
$$;

ROLLBACK;

-- Verify that no tenant context fails closed.
BEGIN;
SET LOCAL ROLE app_runtime;
DO $$
DECLARE visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM farms;
  IF visible_count <> 0 THEN
    RAISE EXCEPTION 'RLS fail-closed test failed: expected 0 rows, got %', visible_count;
  END IF;
END
$$;
ROLLBACK;

\echo 'Tenant RLS smoke tests passed.'
