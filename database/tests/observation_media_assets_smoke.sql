-- Schema contract for tenant-scoped observation media metadata.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $$
DECLARE
  media_table regclass := to_regclass('tsrfarm.observation_media_assets');
  rls_enabled boolean;
  rls_forced boolean;
  policy_count integer;
  select_insert_grants integer;
  update_delete_grants integer;
BEGIN
  IF media_table IS NULL THEN
    RAISE EXCEPTION 'observation_media_assets table is missing';
  END IF;
  SELECT c.relrowsecurity,c.relforcerowsecurity
    INTO rls_enabled,rls_forced FROM pg_class c WHERE c.oid=media_table;
  IF NOT rls_enabled OR NOT rls_forced THEN
    RAISE EXCEPTION 'observation_media_assets must enable and force RLS';
  END IF;
  SELECT count(*) INTO policy_count FROM pg_policies
    WHERE schemaname='tsrfarm' AND tablename='observation_media_assets'
      AND policyname='observation_media_assets_tenant_scope'
      AND qual LIKE '%app.tenant_id%' AND with_check LIKE '%app.tenant_id%';
  IF policy_count<>1 THEN
    RAISE EXCEPTION 'tenant scope RLS policy is missing or incomplete';
  END IF;
  SELECT count(*) INTO select_insert_grants FROM information_schema.role_table_grants
    WHERE table_schema='tsrfarm' AND table_name='observation_media_assets'
      AND grantee='app_runtime' AND privilege_type IN ('SELECT','INSERT');
  IF select_insert_grants<>2 THEN
    RAISE EXCEPTION 'app_runtime must have SELECT and INSERT on observation_media_assets';
  END IF;
  SELECT count(*) INTO update_delete_grants FROM information_schema.role_table_grants
    WHERE table_schema='tsrfarm' AND table_name='observation_media_assets'
      AND grantee='app_runtime' AND privilege_type IN ('UPDATE','DELETE','TRUNCATE');
  IF update_delete_grants<>0 THEN
    RAISE EXCEPTION 'app_runtime must not mutate or delete registered media metadata';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid=media_table AND contype='f'
      AND pg_get_constraintdef(oid) LIKE '%observations%'
  ) THEN
    RAISE EXCEPTION 'media metadata must reference its observation';
  END IF;
END $$;

ROLLBACK;
