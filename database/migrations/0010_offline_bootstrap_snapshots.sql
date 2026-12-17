-- TSRFarm: durable first-device snapshot sessions and commit-consistent watermark.
BEGIN;

SET LOCAL search_path TO tsrfarm, pg_catalog;
ALTER TABLE sync_changes DROP CONSTRAINT IF EXISTS sync_changes_entity_type_check;
ALTER TABLE sync_changes ADD CONSTRAINT sync_changes_entity_type_check
 CHECK (entity_type IN ('farm','plot','planting_cycle','planting_cycle_event','observation','observation_metric'));
CREATE TRIGGER trg_sync_farms AFTER INSERT OR UPDATE ON farms
 FOR EACH ROW EXECUTE FUNCTION record_sync_change('farm');
CREATE TRIGGER trg_sync_plots AFTER INSERT OR UPDATE ON plots
 FOR EACH ROW EXECUTE FUNCTION record_sync_change('plot');
CREATE TABLE sync_bootstrap_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 created_by uuid REFERENCES app_users(id) ON DELETE SET NULL,
 cursor_watermark bigint NOT NULL CHECK (cursor_watermark >= 0),
 item_count integer NOT NULL DEFAULT 0 CHECK (item_count >= 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
 CHECK (expires_at > created_at)
);
CREATE INDEX idx_sync_bootstrap_sessions_tenant_expiry ON sync_bootstrap_sessions(tenant_id,expires_at);
ALTER TABLE sync_bootstrap_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_bootstrap_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_bootstrap_sessions_tenant_scope ON sync_bootstrap_sessions
 USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);
CREATE TABLE sync_bootstrap_items (
 item_cursor bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 session_id uuid NOT NULL REFERENCES sync_bootstrap_sessions(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 entity_type text NOT NULL CHECK (entity_type IN ('farm','plot','planting_cycle','planting_cycle_event','observation','observation_metric')),
 entity_id uuid NOT NULL,
 payload jsonb NOT NULL
);
CREATE INDEX idx_sync_bootstrap_items_session_cursor ON sync_bootstrap_items(tenant_id,session_id,item_cursor);
ALTER TABLE sync_bootstrap_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_bootstrap_items FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_bootstrap_items_tenant_scope ON sync_bootstrap_items
 USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON sync_bootstrap_sessions,sync_bootstrap_items FROM app_runtime;
GRANT SELECT,INSERT ON sync_bootstrap_sessions,sync_bootstrap_items TO app_runtime;
GRANT UPDATE(item_count) ON sync_bootstrap_sessions TO app_runtime;
GRANT USAGE,SELECT ON SEQUENCE sync_bootstrap_items_item_cursor_seq TO app_runtime;
COMMIT;
