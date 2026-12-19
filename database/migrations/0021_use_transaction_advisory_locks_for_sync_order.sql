-- TSRFARM
-- Migration: 0021_use_transaction_advisory_locks_for_sync_order
-- Keep per-tenant sync cursor order without upgrading the tenant row lock.
-- Tenant authorization retains FOR SHARE; sync writers serialize separately.

BEGIN;

CREATE OR REPLACE FUNCTION tsrfarm.record_sync_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_tenant_id uuid;
  v_entity_id uuid;
  v_entity_type text;
  v_change_type text;
  v_payload jsonb;
BEGIN
  v_tenant_id := NEW.tenant_id;

  -- A transaction-scoped 64-bit hash of the tenant UUID provides a stable
  -- per-tenant mutex. Hash collisions can only serialize unrelated tenants;
  -- they cannot mix tenant data or weaken RLS. The lock is released at commit
  -- or rollback and does not require UPDATE privilege on the tenants row.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_tenant_id::text, 0)
  );

  v_entity_id := NEW.id;
  v_entity_type := TG_ARGV[0];
  v_change_type := CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'updated' END;
  v_payload := to_jsonb(NEW);

  INSERT INTO tsrfarm.sync_changes (tenant_id, entity_type, entity_id, change_type, payload)
  VALUES (v_tenant_id, v_entity_type, v_entity_id, v_change_type, v_payload);

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.record_observation_metric_sync_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
BEGIN
  -- Use the same per-tenant transaction mutex as all other change-feed writes.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(NEW.tenant_id::text, 0)
  );

  INSERT INTO tsrfarm.sync_changes (tenant_id, entity_type, entity_id, change_type, payload)
  VALUES (NEW.tenant_id, 'observation_metric', NEW.id, 'created', to_jsonb(NEW));

  RETURN NEW;
END;
$function$;

ALTER FUNCTION tsrfarm.record_sync_change() OWNER TO postgres;
ALTER FUNCTION tsrfarm.record_observation_metric_sync_change() OWNER TO postgres;

COMMIT;
