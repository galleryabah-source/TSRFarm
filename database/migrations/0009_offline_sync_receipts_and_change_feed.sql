-- TSRFarm
-- Migration: 0009_offline_sync_receipts_and_change_feed
-- Durable operation receipts and tenant-scoped pull feed for offline clients.

BEGIN;

SET LOCAL search_path TO tsrfarm, pg_catalog;

CREATE TABLE sync_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  operation_type text NOT NULL CHECK (operation_type IN ('observation.create')),
  payload_hash char(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('accepted', 'rejected')),
  result jsonb NOT NULL,
  actor_user_id uuid REFERENCES app_users(id) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, device_id, operation_id)
);

ALTER TABLE sync_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_operations_tenant_scope ON sync_operations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE INDEX idx_sync_operations_tenant_device_received
  ON sync_operations(tenant_id, device_id, received_at DESC);

CREATE TABLE sync_changes (
  change_cursor bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (
    entity_type IN ('planting_cycle', 'planting_cycle_event', 'observation', 'observation_metric')
  ),
  entity_id uuid NOT NULL,
  change_type text NOT NULL CHECK (change_type IN ('created', 'updated')),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sync_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_changes_tenant_scope ON sync_changes
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE INDEX idx_sync_changes_tenant_cursor
  ON sync_changes(tenant_id, change_cursor);

CREATE OR REPLACE FUNCTION record_sync_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  v_tenant_id uuid;
  v_entity_id uuid;
  v_entity_type text;
  v_change_type text;
  v_payload jsonb;
BEGIN
  v_tenant_id := NEW.tenant_id;
  -- Serialize change-feed writes per tenant so cursor order follows commit order.
  PERFORM 1 FROM tsrfarm.tenants WHERE id = v_tenant_id FOR UPDATE;
  v_entity_id := NEW.id;
  v_entity_type := TG_ARGV[0];
  v_change_type := CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'updated' END;
  v_payload := to_jsonb(NEW);

  INSERT INTO tsrfarm.sync_changes (tenant_id, entity_type, entity_id, change_type, payload)
  VALUES (v_tenant_id, v_entity_type, v_entity_id, v_change_type, v_payload);

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_sync_planting_cycles
AFTER INSERT OR UPDATE ON planting_cycles
FOR EACH ROW EXECUTE FUNCTION record_sync_change('planting_cycle');

CREATE TRIGGER trg_sync_planting_cycle_events
AFTER INSERT ON planting_cycle_events
FOR EACH ROW EXECUTE FUNCTION record_sync_change('planting_cycle_event');

CREATE TRIGGER trg_sync_observations
AFTER INSERT ON observations
FOR EACH ROW EXECUTE FUNCTION record_sync_change('observation');

CREATE OR REPLACE FUNCTION record_observation_metric_sync_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
BEGIN
  -- Match the parent observation feed ordering under concurrent transactions.
  PERFORM 1 FROM tsrfarm.tenants WHERE id = NEW.tenant_id FOR UPDATE;
  INSERT INTO tsrfarm.sync_changes (tenant_id, entity_type, entity_id, change_type, payload)
  VALUES (NEW.tenant_id, 'observation_metric', NEW.id, 'created', to_jsonb(NEW));
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_sync_observation_metrics
AFTER INSERT ON observation_metrics
FOR EACH ROW EXECUTE FUNCTION record_observation_metric_sync_change();

REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON sync_operations, sync_changes FROM app_runtime;
GRANT SELECT, INSERT ON sync_operations TO app_runtime;
GRANT SELECT, INSERT ON sync_changes TO app_runtime;
GRANT USAGE, SELECT ON SEQUENCE sync_changes_change_cursor_seq TO app_runtime;

COMMIT;
