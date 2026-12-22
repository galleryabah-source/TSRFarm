-- TSRFARM inventory foundation: immutable harvest receipts and stock movements.
-- Stock is derived from append-only movements; sales and payment flows build on this ledger.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $inventory_role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='inventory_control_owner') THEN
    CREATE ROLE inventory_control_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END
$inventory_role$;
ALTER ROLE inventory_control_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
GRANT USAGE ON SCHEMA tsrfarm TO inventory_control_owner;

CREATE TABLE inventory_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  harvest_record_id uuid NOT NULL,
  received_quantity numeric(18,6) NOT NULL CHECK (received_quantity > 0),
  quantity_unit text NOT NULL CHECK (length(quantity_unit) BETWEEN 1 AND 32),
  received_at timestamptz NOT NULL,
  created_by_membership_id uuid NOT NULL,
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,planting_cycle_id,id),
  UNIQUE (tenant_id,harvest_record_id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id,harvest_record_id)
    REFERENCES harvest_records(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE inventory_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  inventory_lot_id uuid NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('receipt','adjustment_in','sale','adjustment_out','waste')),
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  quantity_unit text NOT NULL CHECK (length(quantity_unit) BETWEEN 1 AND 32),
  occurred_at timestamptz NOT NULL,
  reference_type text CHECK (reference_type IS NULL OR reference_type IN ('harvest','sale','manual_adjustment','waste')),
  reference_id uuid,
  notes text CHECK (notes IS NULL OR length(notes) <= 1000),
  recorded_by_membership_id uuid NOT NULL,
  client_mutation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id,inventory_lot_id)
    REFERENCES inventory_lots(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,recorded_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    movement_type NOT IN ('adjustment_in','adjustment_out','waste')
    OR (notes IS NOT NULL AND length(trim(notes)) BETWEEN 5 AND 1000)
  ),
  CHECK (
    (movement_type='receipt' AND reference_type='harvest' AND reference_id IS NOT NULL)
    OR (movement_type='sale' AND reference_type='sale' AND reference_id IS NOT NULL)
    OR (movement_type='adjustment_in' AND reference_type='manual_adjustment')
    OR (movement_type='adjustment_out' AND reference_type='manual_adjustment')
    OR (movement_type='waste' AND reference_type='waste')
  )
);

CREATE UNIQUE INDEX inventory_one_receipt_per_lot
  ON inventory_movements(tenant_id,inventory_lot_id)
  WHERE movement_type='receipt';

CREATE INDEX inventory_movements_lot_timeline
  ON inventory_movements(tenant_id,inventory_lot_id,occurred_at,id);

CREATE FUNCTION validate_inventory_lot_harvest_source()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm
AS $lot_guard$
DECLARE
  v_harvest harvest_records%ROWTYPE;
BEGIN
  SELECT * INTO v_harvest
  FROM harvest_records
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.harvest_record_id;

  IF NOT FOUND OR v_harvest.quantity_net IS NULL OR v_harvest.quantity_net<=0 THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Inventory lot requires a harvest with positive recorded net quantity';
  END IF;
  IF NEW.received_quantity IS DISTINCT FROM v_harvest.quantity_net
     OR NEW.quantity_unit IS DISTINCT FROM v_harvest.quantity_unit
     OR NEW.received_at IS DISTINCT FROM v_harvest.harvested_at THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Inventory lot must exactly match its canonical harvest quantity, unit and timestamp';
  END IF;
  RETURN NEW;
END;
$lot_guard$;

REVOKE ALL ON FUNCTION validate_inventory_lot_harvest_source() FROM PUBLIC;
CREATE TRIGGER inventory_lot_harvest_source_guard
BEFORE INSERT ON inventory_lots
FOR EACH ROW EXECUTE FUNCTION validate_inventory_lot_harvest_source();

CREATE FUNCTION enforce_inventory_movement_balance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  v_lot inventory_lots%ROWTYPE;
  v_balance numeric(18,6);
BEGIN
  SELECT * INTO v_lot
  FROM inventory_lots
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.inventory_lot_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='23503', MESSAGE='Inventory lot does not exist in this tenant and cycle';
  END IF;

  IF NEW.quantity_unit IS DISTINCT FROM v_lot.quantity_unit THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Inventory movement unit must match its lot';
  END IF;

  IF NEW.movement_type='receipt' THEN
    IF NEW.quantity IS DISTINCT FROM v_lot.received_quantity THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Receipt quantity must equal the immutable received quantity';
    END IF;
    RETURN NEW;
  END IF;

  SELECT COALESCE(sum(
    CASE WHEN movement_type IN ('receipt','adjustment_in') THEN quantity ELSE -quantity END
  ),0)
  INTO v_balance
  FROM inventory_movements
  WHERE tenant_id=NEW.tenant_id AND inventory_lot_id=NEW.inventory_lot_id;

  IF NEW.movement_type IN ('sale','adjustment_out','waste') AND NEW.quantity>v_balance THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Inventory movement would make available stock negative';
  END IF;

  RETURN NEW;
END;
$$;

GRANT SELECT, UPDATE ON inventory_lots TO inventory_control_owner;
GRANT SELECT ON inventory_movements TO inventory_control_owner;
ALTER FUNCTION enforce_inventory_movement_balance() OWNER TO inventory_control_owner;
REVOKE ALL ON FUNCTION enforce_inventory_movement_balance() FROM PUBLIC;
CREATE TRIGGER inventory_movement_balance_guard
BEFORE INSERT ON inventory_movements
FOR EACH ROW EXECUTE FUNCTION enforce_inventory_movement_balance();

ALTER TABLE inventory_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_lots FORCE ROW LEVEL SECURITY;
CREATE POLICY inventory_lots_tenant_scope ON inventory_lots
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY inventory_movements_tenant_scope ON inventory_movements
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

GRANT SELECT, INSERT ON inventory_lots, inventory_movements TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON inventory_lots, inventory_movements FROM app_runtime;

COMMIT;
