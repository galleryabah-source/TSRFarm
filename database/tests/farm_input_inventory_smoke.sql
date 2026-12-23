-- Farm input inventory schema, RLS and append-only contract.
\set ON_ERROR_STOP on
BEGIN;

DO $farm_input_inventory_contract$
DECLARE
  items record;
  movements record;
BEGIN
  SELECT c.relrowsecurity,c.relforcerowsecurity INTO items
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='tsrfarm' AND c.relname='farm_input_items';
  IF items IS NULL OR NOT items.relrowsecurity OR NOT items.relforcerowsecurity THEN
    RAISE EXCEPTION 'farm_input_items must enable and force RLS';
  END IF;

  SELECT c.relrowsecurity,c.relforcerowsecurity INTO movements
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='tsrfarm' AND c.relname='farm_input_movements';
  IF movements IS NULL OR NOT movements.relrowsecurity OR NOT movements.relforcerowsecurity THEN
    RAISE EXCEPTION 'farm_input_movements must enable and force RLS';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.farm_input_items','SELECT')
    OR NOT has_table_privilege('app_runtime','tsrfarm.farm_input_items','INSERT')
    OR NOT has_table_privilege('app_runtime','tsrfarm.farm_input_items','UPDATE') THEN
    RAISE EXCEPTION 'Runtime item catalog privileges are incomplete';
  END IF;
  IF has_table_privilege('app_runtime','tsrfarm.farm_input_items','DELETE') THEN
    RAISE EXCEPTION 'Runtime must not delete farm input items';
  END IF;
  IF NOT has_table_privilege('app_runtime','tsrfarm.farm_input_movements','SELECT')
    OR NOT has_table_privilege('app_runtime','tsrfarm.farm_input_movements','INSERT') THEN
    RAISE EXCEPTION 'Runtime movement privileges are incomplete';
  END IF;
  IF has_table_privilege('app_runtime','tsrfarm.farm_input_movements','UPDATE')
    OR has_table_privilege('app_runtime','tsrfarm.farm_input_movements','DELETE') THEN
    RAISE EXCEPTION 'Farm input movements must remain append-only for runtime';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='tsrfarm.farm_input_movements'::regclass
      AND conname='farm_input_movements_tenant_id_client_mutation_id_key'
  ) THEN RAISE EXCEPTION 'Tenant idempotency constraint is missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='tsrfarm' AND tablename='farm_input_movements'
      AND indexname='idx_farm_input_movements_item_date'
  ) THEN RAISE EXCEPTION 'Inventory movement lookup index is missing'; END IF;
END;
$farm_input_inventory_contract$;

ROLLBACK;
