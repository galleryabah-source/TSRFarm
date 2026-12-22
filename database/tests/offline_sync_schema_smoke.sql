-- Offline sync receipts and change-feed security contract.
DO $$
BEGIN
  IF to_regclass('tsrfarm.sync_operations') IS NULL OR to_regclass('tsrfarm.sync_changes') IS NULL THEN
    RAISE EXCEPTION 'offline sync tables are missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='tsrfarm.sync_operations'::regclass AND relrowsecurity AND relforcerowsecurity)
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='tsrfarm.sync_changes'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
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
  IF to_regclass('tsrfarm.sync_bootstrap_sessions') IS NULL OR to_regclass('tsrfarm.sync_bootstrap_items') IS NULL THEN
    RAISE EXCEPTION 'offline bootstrap tables are missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='tsrfarm.sync_bootstrap_sessions'::regclass AND relrowsecurity AND relforcerowsecurity)
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='tsrfarm.sync_bootstrap_items'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION 'bootstrap tables must enforce tenant RLS';
  END IF;
  IF has_table_privilege('app_runtime','sync_bootstrap_sessions','DELETE')
     OR has_table_privilege('app_runtime','sync_bootstrap_items','DELETE')
     OR has_table_privilege('app_runtime','sync_bootstrap_items','UPDATE') THEN
    RAISE EXCEPTION 'runtime role must not rewrite or delete bootstrap snapshots';
  END IF;
  IF NOT has_column_privilege('app_runtime','sync_bootstrap_sessions','item_count','UPDATE') THEN
    RAISE EXCEPTION 'runtime role needs only the item_count update privilege';
  END IF;
END $$;
