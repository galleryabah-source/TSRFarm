-- TSRFARM farm input inventory and treatment-cost foundation.
-- Tenant-owned stock for seeds, fertilizer, crop protection and other consumables.
-- Balances are derived from append-only movements; AI/IoT are not dependencies.

BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE farm_input_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  sku text NOT NULL CHECK (length(trim(sku)) BETWEEN 1 AND 64),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 180),
  category text NOT NULL CHECK (category IN (
    'seed','fertilizer','soil_amendment','pesticide','biological_control',
    'growing_media','irrigation_supply','packaging','other'
  )),
  quantity_unit text NOT NULL CHECK (length(trim(quantity_unit)) BETWEEN 1 AND 32),
  default_unit_cost numeric(18,4) NOT NULL DEFAULT 0 CHECK (default_unit_cost >= 0),
  currency char(3) NOT NULL DEFAULT 'IDR' CHECK (currency ~ '^[A-Z]{3}$'),
  reorder_level numeric(18,6) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  is_active boolean NOT NULL DEFAULT true,
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,sku),
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE farm_input_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  input_item_id uuid NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('receipt','consumption','adjustment','return')),
  quantity_delta numeric(18,6) NOT NULL CHECK (quantity_delta <> 0),
  unit_cost numeric(18,4) NOT NULL CHECK (unit_cost >= 0),
  currency char(3) NOT NULL DEFAULT 'IDR' CHECK (currency ~ '^[A-Z]{3}$'),
  planting_cycle_id uuid,
  treatment_record_id uuid,
  ledger_entry_id uuid,
  occurred_at timestamptz NOT NULL,
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,input_item_id)
    REFERENCES farm_input_items(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,treatment_record_id)
    REFERENCES treatment_records(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,ledger_entry_id)
    REFERENCES farm_ledger_entries(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    (movement_type IN ('receipt','return') AND quantity_delta > 0
      AND planting_cycle_id IS NULL AND treatment_record_id IS NULL AND ledger_entry_id IS NULL)
    OR
    (movement_type='consumption' AND quantity_delta < 0
      AND planting_cycle_id IS NOT NULL AND ledger_entry_id IS NOT NULL)
    OR
    (movement_type='adjustment' AND planting_cycle_id IS NULL
      AND treatment_record_id IS NULL AND ledger_entry_id IS NULL)
  ),
  CHECK (treatment_record_id IS NULL OR planting_cycle_id IS NOT NULL)
);

ALTER TABLE farm_input_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE farm_input_items FORCE ROW LEVEL SECURITY;
CREATE POLICY farm_input_items_tenant_scope ON farm_input_items
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE farm_input_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE farm_input_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY farm_input_movements_tenant_scope ON farm_input_movements
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_farm_input_items_tenant_active
  ON farm_input_items(tenant_id,is_active,category,name);
CREATE INDEX idx_farm_input_movements_item_date
  ON farm_input_movements(tenant_id,input_item_id,occurred_at DESC);
CREATE INDEX idx_farm_input_movements_cycle_date
  ON farm_input_movements(tenant_id,planting_cycle_id,occurred_at DESC)
  WHERE planting_cycle_id IS NOT NULL;
CREATE INDEX idx_farm_input_movements_treatment
  ON farm_input_movements(tenant_id,planting_cycle_id,treatment_record_id)
  WHERE treatment_record_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON farm_input_items TO app_runtime;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON farm_input_items FROM app_runtime;
GRANT SELECT, INSERT ON farm_input_movements TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON farm_input_movements FROM app_runtime;

COMMIT;
