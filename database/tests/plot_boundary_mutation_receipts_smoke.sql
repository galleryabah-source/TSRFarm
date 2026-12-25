\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO tsrfarm, public;
DO $plot_boundary_receipts$
DECLARE
  rls_enabled boolean;
  rls_forced boolean;
  runtime_insert boolean;
  runtime_update boolean;
  runtime_delete boolean;
BEGIN
  SELECT relrowsecurity, relforcerowsecurity
    INTO rls_enabled, rls_forced
  FROM pg_class WHERE oid='tsrfarm.plot_boundary_mutation_receipts'::regclass;
  IF NOT rls_enabled OR NOT rls_forced THEN
    RAISE EXCEPTION 'Plot boundary mutation receipts must ENABLE and FORCE RLS';
  END IF;
  SELECT has_table_privilege('app_runtime','tsrfarm.plot_boundary_mutation_receipts','INSERT'),
         has_table_privilege('app_runtime','tsrfarm.plot_boundary_mutation_receipts','UPDATE'),
         has_table_privilege('app_runtime','tsrfarm.plot_boundary_mutation_receipts','DELETE')
    INTO runtime_insert,runtime_update,runtime_delete;
  IF NOT runtime_insert OR runtime_update OR runtime_delete THEN
    RAISE EXCEPTION 'Unexpected plot boundary receipt runtime ACL: insert %, update %, delete %',
      runtime_insert,runtime_update,runtime_delete;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.plot_boundary_mutation_receipts'::regclass
      AND contype='p'
      AND pg_get_constraintdef(oid) LIKE '%tenant_id, plot_id, client_mutation_id%'
  ) THEN
    RAISE EXCEPTION 'Plot boundary receipt composite idempotency key is missing';
  END IF;
END;
$plot_boundary_receipts$;
ROLLBACK;
