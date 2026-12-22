-- TSRFARM sales and receivables foundation.
-- A confirmed sale consumes inventory and posts exactly one ledger revenue row.
-- Payments settle receivables; they never create additional revenue.

BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE sales_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  customer_name text CHECK (customer_name IS NULL OR length(trim(customer_name)) BETWEEN 1 AND 180),
  currency char(3) NOT NULL DEFAULT 'IDR' CHECK (currency ~ '^[A-Z]{3}$'),
  sold_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','cancelled')),
  recorded_by_membership_id uuid NOT NULL,
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,planting_cycle_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,recorded_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE sales_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  sales_order_id uuid NOT NULL,
  inventory_lot_id uuid NOT NULL,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  quantity_unit text NOT NULL CHECK (length(quantity_unit) BETWEEN 1 AND 32),
  unit_price numeric(18,2) NOT NULL CHECK (unit_price > 0),
  line_total numeric(18,2) GENERATED ALWAYS AS (round(quantity * unit_price, 2)) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,sales_order_id,inventory_lot_id),
  UNIQUE (tenant_id,id,planting_cycle_id,sales_order_id,inventory_lot_id,quantity,quantity_unit),
  FOREIGN KEY (tenant_id,planting_cycle_id,sales_order_id)
    REFERENCES sales_orders(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,inventory_lot_id)
    REFERENCES inventory_lots(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT
);

CREATE INDEX sales_orders_cycle_date ON sales_orders(tenant_id,planting_cycle_id,sold_at DESC);
CREATE INDEX sales_order_items_order ON sales_order_items(tenant_id,sales_order_id);

-- A line can only be appended in the same transaction that creates its order.
-- This prevents a committed order from being extended without re-running the
-- stock and revenue finalization flow.
CREATE FUNCTION enforce_sales_line_same_transaction()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $sales_line_guard$
DECLARE
  v_order_created_at timestamptz;
BEGIN
  SELECT created_at INTO v_order_created_at
  FROM sales_orders
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.sales_order_id;

  IF v_order_created_at IS NULL OR v_order_created_at <> transaction_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='23514',
      MESSAGE='Sales order lines must be inserted atomically with the new order';
  END IF;
  RETURN NEW;
END;
$sales_line_guard$;
REVOKE ALL ON FUNCTION enforce_sales_line_same_transaction() FROM PUBLIC;
CREATE TRIGGER sales_line_same_transaction_guard
BEFORE INSERT ON sales_order_items
FOR EACH ROW EXECUTE FUNCTION enforce_sales_line_same_transaction();

-- Deferred finalization makes it impossible to commit a confirmed order
-- without its exact stock movements and exactly one matching ledger revenue.
CREATE FUNCTION validate_sales_order_completion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $sales_completion$
DECLARE
  v_line_count bigint;
  v_missing_movement_count bigint;
  v_order_total numeric(18,2);
  v_ledger_count bigint;
  v_ledger_total numeric(18,2);
BEGIN
  IF NEW.status <> 'confirmed' THEN
    RETURN NULL;
  END IF;

  SELECT count(*),COALESCE(sum(line_total),0)::numeric(18,2)
  INTO v_line_count,v_order_total
  FROM sales_order_items
  WHERE tenant_id=NEW.tenant_id AND planting_cycle_id=NEW.planting_cycle_id
    AND sales_order_id=NEW.id;

  IF v_line_count=0 THEN
    RAISE EXCEPTION USING ERRCODE='23514',
      MESSAGE='A confirmed sales order must contain at least one sales line';
  END IF;

  SELECT count(*) INTO v_missing_movement_count
  FROM sales_order_items i
  LEFT JOIN inventory_movements m
    ON m.tenant_id=i.tenant_id
   AND m.planting_cycle_id=i.planting_cycle_id
   AND m.sales_order_id=i.sales_order_id
   AND m.sales_order_item_id=i.id
   AND m.movement_type='sale'
  WHERE i.tenant_id=NEW.tenant_id
    AND i.planting_cycle_id=NEW.planting_cycle_id
    AND i.sales_order_id=NEW.id
    AND m.id IS NULL;

  IF v_missing_movement_count>0 THEN
    RAISE EXCEPTION USING ERRCODE='23514',
      MESSAGE='Every sales line must have one exact inventory deduction';
  END IF;

  SELECT count(*),COALESCE(sum(amount),0)::numeric(18,2)
  INTO v_ledger_count,v_ledger_total
  FROM farm_ledger_entries
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND sales_order_id=NEW.id
    AND entry_type='revenue';

  IF v_ledger_count<>1 OR v_ledger_total<>v_order_total THEN
    RAISE EXCEPTION USING ERRCODE='23514',
      MESSAGE='A confirmed sales order must post exactly one matching ledger revenue entry';
  END IF;
  RETURN NULL;
END;
$sales_completion$;
REVOKE ALL ON FUNCTION validate_sales_order_completion() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER sales_order_completion_guard
AFTER INSERT ON sales_orders
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION validate_sales_order_completion();


-- Exactly one immutable payment record per client command. A payment is
-- allocated to one order; partial payments are supported without re-posting revenue.
CREATE TABLE sales_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  sales_order_id uuid NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  paid_at timestamptz NOT NULL,
  payment_method text NOT NULL CHECK (payment_method IN ('cash','bank_transfer','e_wallet','other')),
  reference_number text CHECK (reference_number IS NULL OR length(reference_number) <= 180),
  notes text CHECK (notes IS NULL OR length(notes) <= 1000),
  recorded_by_membership_id uuid NOT NULL,
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id,sales_order_id)
    REFERENCES sales_orders(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,recorded_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX sales_payments_order_date ON sales_payments(tenant_id,sales_order_id,paid_at,id);

-- Serialize payments by order without granting UPDATE or ownership privileges
-- to the application runtime. The trigger is invoker-security and tenant-RLS bound.
CREATE FUNCTION enforce_sales_payment_balance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $payment_guard$
DECLARE
  v_order sales_orders%ROWTYPE;
  v_order_total numeric(18,2);
  v_paid numeric(18,2);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text || ':' || NEW.sales_order_id::text,0));
  SELECT * INTO v_order
  FROM sales_orders
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.sales_order_id;

  IF NOT FOUND OR v_order.status <> 'confirmed' THEN
    RAISE EXCEPTION USING ERRCODE='23503', MESSAGE='Payment requires a confirmed order in the same tenant and cycle';
  END IF;
  IF NEW.currency IS DISTINCT FROM v_order.currency THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Payment currency must match the sales order currency';
  END IF;

  SELECT COALESCE(sum(line_total),0)::numeric(18,2)
  INTO v_order_total
  FROM sales_order_items
  WHERE tenant_id=NEW.tenant_id AND sales_order_id=NEW.sales_order_id;

  SELECT COALESCE(sum(amount),0)::numeric(18,2)
  INTO v_paid
  FROM sales_payments
  WHERE tenant_id=NEW.tenant_id AND sales_order_id=NEW.sales_order_id;

  IF v_paid + NEW.amount > v_order_total THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Payment would exceed the outstanding receivable';
  END IF;
  RETURN NEW;
END;
$payment_guard$;

REVOKE ALL ON FUNCTION enforce_sales_payment_balance() FROM PUBLIC;
CREATE TRIGGER sales_payment_balance_guard
BEFORE INSERT ON sales_payments
FOR EACH ROW EXECUTE FUNCTION enforce_sales_payment_balance();

-- A stock deduction must point to the exact sales line, including lot, quantity
-- and unit. Composite FK makes a fabricated or mismatched sale movement impossible.
ALTER TABLE inventory_movements
  ADD COLUMN sales_order_id uuid,
  ADD COLUMN sales_order_item_id uuid,
  ADD CONSTRAINT inventory_movement_sales_reference_check CHECK (
    (movement_type='sale' AND sales_order_id IS NOT NULL AND sales_order_item_id IS NOT NULL
      AND reference_type='sale' AND reference_id=sales_order_id)
    OR (movement_type<>'sale' AND sales_order_id IS NULL AND sales_order_item_id IS NULL)
  ),
  ADD CONSTRAINT inventory_movement_sales_order_fk
    FOREIGN KEY (tenant_id,planting_cycle_id,sales_order_id)
    REFERENCES sales_orders(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT inventory_movement_sales_item_exact_fk
    FOREIGN KEY (tenant_id,sales_order_item_id,planting_cycle_id,sales_order_id,inventory_lot_id,quantity,quantity_unit)
    REFERENCES sales_order_items(tenant_id,id,planting_cycle_id,sales_order_id,inventory_lot_id,quantity,quantity_unit)
    ON DELETE RESTRICT,
  ADD CONSTRAINT inventory_movement_sales_item_unique UNIQUE (tenant_id,sales_order_item_id);

ALTER TABLE sales_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY sales_orders_tenant_scope ON sales_orders
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE sales_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY sales_order_items_tenant_scope ON sales_order_items
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE sales_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY sales_payments_tenant_scope ON sales_payments
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

-- Ledger remains the single financial source of truth. Sales orders create
-- one revenue entry; payments are not ledger revenue.
ALTER TABLE farm_ledger_entries
  ADD COLUMN sales_order_id uuid,
  ADD CONSTRAINT farm_ledger_sales_order_fk
    FOREIGN KEY (tenant_id,planting_cycle_id,sales_order_id)
    REFERENCES sales_orders(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT farm_ledger_single_source_check
    CHECK (num_nonnulls(care_task_id,treatment_record_id,harvest_record_id,sales_order_id) <= 1),
  ADD CONSTRAINT farm_ledger_sales_source_type_check
    CHECK (sales_order_id IS NULL OR entry_type='revenue');

CREATE UNIQUE INDEX farm_ledger_one_revenue_per_sales_order
  ON farm_ledger_entries(tenant_id,sales_order_id)
  WHERE sales_order_id IS NOT NULL;

GRANT SELECT, INSERT ON sales_orders, sales_order_items, sales_payments TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON sales_orders, sales_order_items, sales_payments FROM app_runtime;

COMMIT;
