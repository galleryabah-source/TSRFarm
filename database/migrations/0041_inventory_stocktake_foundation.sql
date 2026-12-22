-- Physical stocktakes are immutable evidence. A database trigger serializes
-- each count against lot movements and appends the exact variance movement.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE inventory_stocktakes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  inventory_lot_id uuid NOT NULL,
  counted_quantity numeric(18,6) NOT NULL CHECK (counted_quantity >= 0),
  expected_quantity numeric(18,6) NOT NULL CHECK (expected_quantity >= 0),
  variance_quantity numeric(18,6) NOT NULL,
  quantity_unit text NOT NULL CHECK (length(quantity_unit) BETWEEN 1 AND 32),
  counted_at timestamptz NOT NULL,
  notes text NOT NULL CHECK (length(trim(notes)) BETWEEN 5 AND 1000),
  adjustment_movement_id uuid,
  recorded_by_membership_id uuid NOT NULL,
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id,inventory_lot_id)
    REFERENCES inventory_lots(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,recorded_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,adjustment_movement_id)
    REFERENCES inventory_movements(tenant_id,id) ON DELETE RESTRICT,
  CHECK (variance_quantity = counted_quantity - expected_quantity),
  CHECK (
    (variance_quantity=0 AND adjustment_movement_id IS NULL)
    OR (variance_quantity<>0 AND adjustment_movement_id IS NOT NULL)
  )
);

CREATE INDEX inventory_stocktakes_lot_timeline
  ON inventory_stocktakes(tenant_id,inventory_lot_id,counted_at DESC,created_at DESC);

CREATE FUNCTION apply_inventory_stocktake()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $stocktake$
DECLARE
  v_lot inventory_lots%ROWTYPE;
  v_expected numeric(18,6);
  v_variance numeric(18,6);
  v_movement_id uuid;
BEGIN
  SELECT * INTO v_lot
  FROM inventory_lots
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.inventory_lot_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='23503', MESSAGE='Stocktake lot does not exist in this tenant and cycle';
  END IF;

  SELECT COALESCE(sum(
    CASE WHEN movement_type IN ('receipt','adjustment_in') THEN quantity ELSE -quantity END
  ),0)::numeric(18,6)
  INTO v_expected
  FROM inventory_movements
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND inventory_lot_id=NEW.inventory_lot_id;

  IF v_expected<0 THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Stocktake cannot start from a negative book balance';
  END IF;

  v_variance := NEW.counted_quantity - v_expected;
  NEW.expected_quantity := v_expected;
  NEW.variance_quantity := v_variance;
  NEW.quantity_unit := v_lot.quantity_unit;

  IF v_variance<>0 THEN
    INSERT INTO inventory_movements(
      tenant_id,planting_cycle_id,inventory_lot_id,movement_type,quantity,quantity_unit,
      occurred_at,reference_type,notes,recorded_by_membership_id,client_mutation_id,request_hash
    ) VALUES (
      NEW.tenant_id,NEW.planting_cycle_id,NEW.inventory_lot_id,
      CASE WHEN v_variance>0 THEN 'adjustment_in' ELSE 'adjustment_out' END,
      abs(v_variance),v_lot.quantity_unit,NEW.counted_at,'manual_adjustment',
      'Stock opname: '||NEW.notes,NEW.recorded_by_membership_id,gen_random_uuid(),NEW.request_hash
    ) RETURNING id INTO v_movement_id;
    NEW.adjustment_movement_id := v_movement_id;
  ELSE
    NEW.adjustment_movement_id := NULL;
  END IF;

  RETURN NEW;
END;
$stocktake$;

REVOKE ALL ON FUNCTION apply_inventory_stocktake() FROM PUBLIC;
GRANT SELECT, INSERT ON inventory_stocktakes TO inventory_control_owner;
GRANT INSERT ON inventory_movements TO inventory_control_owner;
GRANT CREATE ON SCHEMA tsrfarm TO inventory_control_owner;
ALTER FUNCTION apply_inventory_stocktake() OWNER TO inventory_control_owner;
REVOKE CREATE ON SCHEMA tsrfarm FROM inventory_control_owner;
CREATE TRIGGER inventory_stocktake_apply
BEFORE INSERT ON inventory_stocktakes
FOR EACH ROW EXECUTE FUNCTION apply_inventory_stocktake();

ALTER TABLE inventory_stocktakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_stocktakes FORCE ROW LEVEL SECURITY;
CREATE POLICY inventory_stocktakes_tenant_scope ON inventory_stocktakes
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

GRANT SELECT, INSERT ON inventory_stocktakes TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON inventory_stocktakes FROM app_runtime;

COMMIT;
