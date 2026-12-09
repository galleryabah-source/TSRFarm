-- Offline sync receipts and change-feed security contract.
DO $$
BEGIN
  IF to_regclass('public.sync_operations') IS NULL OR to_regclass('public.sync_changes') IS NULL THEN
    RAISE EXCEPTION 'offline sync tables are missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.sync_operations'::regclass AND relrowsecurity AND relforcerowsecurity)
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.sync_changes'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION 'offline sync RLS must be enabled and forced';
  END IF;
  IF has_table_privilege('app_runtime','sync_operations','UPDATE')
     OR has_table_privilege('app_runtime','sync_operations','DELETE')
     OR has_table_privilege('app_runtime','sync_changes','UPDATE')
     OR has_table_privilege('app_runtime','sync_changes','DELETE') THEN
    RAISE EXCEPTION 'runtime role must not rewrite sync receipts or change history';
  END IF;
  IF NOT has_table_privilege('app_runtime','sync_operations','INSERT')
     OR NOT has_table_privilege('app_runtime','sync_changes','SELECT') THEN
    RAISE EXCEPTION 'runtime sync privileges are incomplete';
  END IF;
END $$;
