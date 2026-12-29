-- Real-login RLS isolation and transaction-local tenant context reuse.
-- Run after tenant_rls_smoke.sql has created the Alpha/Beta fixtures.
-- This file must be executed by connecting as app_runtime_ci, not SET ROLE.
\set ON_ERROR_STOP on

DO $runtime_login_identity$
BEGIN
  IF session_user <> 'app_runtime_ci' OR current_user <> 'app_runtime_ci' THEN
    RAISE EXCEPTION
      'Expected actual app_runtime_ci login; session_user %, current_user %',
      session_user, current_user;
  END IF;
END;
$runtime_login_identity$;

-- Reuse this same authenticated PostgreSQL session for Alpha, Beta and
-- no-context transactions. set_config(..., true) is transaction-local.
BEGIN;
SELECT set_config(
  'app.tenant_id',
  '10000000-0000-0000-0000-000000000001',
  true
);

DO $alpha_runtime_isolation$
DECLARE
  farm_count integer;
  audit_count integer;
  plot_count integer;
  cycle_count integer;
  observation_count integer;
  affected_rows integer;
BEGIN
  SELECT count(*) INTO farm_count FROM tsrfarm.farms;
  SELECT count(*) INTO audit_count FROM tsrfarm.audit_logs;
  SELECT count(*) INTO plot_count FROM tsrfarm.plots;
  SELECT count(*) INTO cycle_count FROM tsrfarm.planting_cycles;
  SELECT count(*) INTO observation_count FROM tsrfarm.observations;

  IF farm_count <> 1 OR audit_count <> 1 OR plot_count <> 1
     OR cycle_count <> 1 OR observation_count <> 1 THEN
    RAISE EXCEPTION
      'Alpha runtime visibility mismatch: farms %, audit %, plots %, cycles %, observations %',
      farm_count, audit_count, plot_count, cycle_count, observation_count;
  END IF;

  -- A direct cross-tenant INSERT must be rejected by WITH CHECK.
  BEGIN
    INSERT INTO tsrfarm.farms (tenant_id, name)
    VALUES (
      '20000000-0000-0000-0000-000000000002',
      'Runtime must not create Beta farm'
    );
    RAISE EXCEPTION 'Cross-tenant farm INSERT unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;

  -- A cross-tenant UPDATE is filtered by USING and must affect zero rows.
  UPDATE tsrfarm.farms
     SET name = 'Runtime must not rename Beta farm'
   WHERE id = '20000000-0000-0000-0000-000000000022';
  GET DIAGNOSTICS affected_rows = ROW_COUNT;

  IF affected_rows <> 0 THEN
    RAISE EXCEPTION 'Cross-tenant farm UPDATE affected % rows', affected_rows;
  END IF;

  SELECT count(*) INTO farm_count FROM tsrfarm.farms;
  IF farm_count <> 1 THEN
    RAISE EXCEPTION 'Alpha farm snapshot changed after denied cross-tenant writes';
  END IF;
END;
$alpha_runtime_isolation$;
COMMIT;

DO $alpha_context_cleared$
BEGIN
  IF NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Alpha tenant context leaked after transaction completion';
  END IF;
END;
$alpha_context_cleared$;

BEGIN;
SELECT set_config(
  'app.tenant_id',
  '20000000-0000-0000-0000-000000000002',
  true
);

DO $beta_runtime_isolation$
DECLARE
  farm_count integer;
  audit_count integer;
  plot_count integer;
  cycle_count integer;
  observation_count integer;
BEGIN
  SELECT count(*) INTO farm_count FROM tsrfarm.farms;
  SELECT count(*) INTO audit_count FROM tsrfarm.audit_logs;
  SELECT count(*) INTO plot_count FROM tsrfarm.plots;
  SELECT count(*) INTO cycle_count FROM tsrfarm.planting_cycles;
  SELECT count(*) INTO observation_count FROM tsrfarm.observations;

  IF farm_count <> 1 OR audit_count <> 1 OR plot_count <> 1
     OR cycle_count <> 1 OR observation_count <> 1 THEN
    RAISE EXCEPTION
      'Beta runtime visibility mismatch: farms %, audit %, plots %, cycles %, observations %',
      farm_count, audit_count, plot_count, cycle_count, observation_count;
  END IF;
END;
$beta_runtime_isolation$;
COMMIT;

DO $beta_context_cleared$
BEGIN
  IF NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Beta tenant context leaked after transaction completion';
  END IF;
END;
$beta_context_cleared$;

-- The same physical session is now reused without tenant context. It must
-- fail closed rather than retaining Alpha or Beta visibility.
BEGIN;
DO $runtime_no_context$
DECLARE
  farm_count integer;
  audit_count integer;
  plot_count integer;
  cycle_count integer;
  observation_count integer;
BEGIN
  SELECT count(*) INTO farm_count FROM tsrfarm.farms;
  SELECT count(*) INTO audit_count FROM tsrfarm.audit_logs;
  SELECT count(*) INTO plot_count FROM tsrfarm.plots;
  SELECT count(*) INTO cycle_count FROM tsrfarm.planting_cycles;
  SELECT count(*) INTO observation_count FROM tsrfarm.observations;

  IF farm_count <> 0 OR audit_count <> 0 OR plot_count <> 0
     OR cycle_count <> 0 OR observation_count <> 0 THEN
    RAISE EXCEPTION
      'No-context runtime did not fail closed: farms %, audit %, plots %, cycles %, observations %',
      farm_count, audit_count, plot_count, cycle_count, observation_count;
  END IF;
END;
$runtime_no_context$;
ROLLBACK;

\echo 'Actual app_runtime_ci tenant isolation and transaction context reuse checks passed.'
