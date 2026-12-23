-- TSRFARM harvest inventory and sales posting.
-- Migration: 0038_harvest_stock_and_sales_ledger
-- A harvest can be received into stock once; each sale atomically consumes stock,
-- appends a stock movement and posts revenue to the planting-cycle ledger.

BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE harvest_stock_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  harvest_record_id uuid NOT NULL,
  lot_code text CHECK (lot_code IS NULL OR length(trim(lot_code)) BETWEEN 1 AND 80),
  quantity_unit text NOT NULL CHECK (length(quantity_unit) BETWEEN 1 AND 32),
  quantity_received numeric(18,6) NOT NULL CHECK (quantity_received > 0),
  quantity_available numeric(18,6) NOT NULL CHECK (quantity_available >= 0 AND quantity_available <= quantity_received),
  received_at timestamptz NOT NULL DEFAULT now(),
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','depleted','blocked')),
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,planting_cycle_id,id),
  UNIQUE (tenant_id,harvest_record_id),
  UNIQUE (tenant_id,client_mutation_id),
  UNIQUE (tenant_id,lot_code),
  FOREIGN KEY (tenant_id,planting_cycle_id,harvest_record_id)
    REFERENCES harvest_records(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK ((quantity_available = 0 AND status = 'depleted')
      OR (quantity_available > 0 AND status IN ('available','blocked')))
);

CREATE TABLE harvest_stock_sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  stock_lot_id uuid NOT NULL,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  unit_price numeric(18,4) NOT NULL CHECK (unit_price > 0),
  total_amount numeric(18,2) NOT NULL CHECK (total_amount > 0),
  currency char(3) NOT NULL DEFAULT 'IDR' CHECK (currency ~ '^[A-Z]{3}$'),
  buyer_name text CHECK (buyer_name IS NULL OR length(trim(buyer_name)) BETWEEN 1 AND 180),
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  sold_at timestamptz NOT NULL,
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  recorded_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id,stock_lot_id)
    REFERENCES harvest_stock_lots(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,recorded_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE harvest_stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  stock_lot_id uuid NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('receipt','sale')),
  quantity_delta numeric(18,6) NOT NULL CHECK (quantity_delta <> 0),
  source_harvest_record_id uuid,
  source_sale_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,planting_cycle_id,stock_lot_id)
    REFERENCES harvest_stock_lots(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,source_harvest_record_id)
    REFERENCES harvest_records(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,source_sale_id)
    REFERENCES harvest_stock_sales(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    (movement_type='receipt' AND quantity_delta > 0
      AND source_harvest_record_id IS NOT NULL AND source_sale_id IS NULL)
    OR
    (movement_type='sale' AND quantity_delta < 0
      AND source_harvest_record_id IS NULL AND source_sale_id IS NOT NULL)
  ),
  UNIQUE (tenant_id,source_harvest_record_id),
  UNIQUE (tenant_id,source_sale_id)
);

ALTER TABLE harvest_stock_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE harvest_stock_lots FORCE ROW LEVEL SECURITY;
CREATE POLICY harvest_stock_lots_tenant_scope ON harvest_stock_lots
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE harvest_stock_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE harvest_stock_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY harvest_stock_sales_tenant_scope ON harvest_stock_sales
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE harvest_stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE harvest_stock_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY harvest_stock_movements_tenant_scope ON harvest_stock_movements
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_harvest_stock_lots_cycle_status
  ON harvest_stock_lots(tenant_id,planting_cycle_id,status,received_at DESC);
CREATE INDEX idx_harvest_stock_sales_lot_date
  ON harvest_stock_sales(tenant_id,stock_lot_id,sold_at DESC);
CREATE INDEX idx_harvest_stock_movements_lot_date
  ON harvest_stock_movements(tenant_id,stock_lot_id,occurred_at DESC);

GRANT SELECT, INSERT ON harvest_stock_lots TO app_runtime;
GRANT UPDATE (quantity_available,status,updated_at) ON harvest_stock_lots TO app_runtime;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON harvest_stock_lots FROM app_runtime;
GRANT SELECT, INSERT ON harvest_stock_sales, harvest_stock_movements TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON harvest_stock_sales, harvest_stock_movements FROM app_runtime;

COMMIT;
