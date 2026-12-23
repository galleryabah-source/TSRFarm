-- TSRFarm
-- Migration: 0044_production_costing_policy_registry
-- Establishes versioned tenant-owned costing policies only.
-- No HPP calculation or financial allocation is enabled by this migration.

BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE production_costing_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  policy_code text NOT NULL CHECK (length(trim(policy_code)) BETWEEN 2 AND 64),
  version integer NOT NULL CHECK (version > 0),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 3 AND 180),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','approved')),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  effective_from date NOT NULL,
  effective_to date,
  approved_by_membership_id uuid,
  approved_at timestamptz,
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,policy_code,version),
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,approved_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (
    (status='draft' AND approved_by_membership_id IS NULL AND approved_at IS NULL)
    OR
    (status='approved' AND approved_by_membership_id IS NOT NULL AND approved_at IS NOT NULL)
  )
);

CREATE TABLE production_costing_policy_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  cost_category text NOT NULL CHECK (length(trim(cost_category)) BETWEEN 2 AND 64),
  allocation_method text NOT NULL CHECK (allocation_method IN (
    'direct_source','cultivated_area','labor_time','machine_time',
    'accepted_output_quantity','joint_output'
  )),
  denominator_source text CHECK (denominator_source IN (
    'none','plot_area_snapshot','recorded_labor_entries',
    'recorded_machine_usage','accepted_harvest_quantity'
  )),
  denominator_unit text CHECK (denominator_unit IS NULL OR
    length(trim(denominator_unit)) BETWEEN 1 AND 32),
  rule_config jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(rule_config)='object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,policy_id,cost_category),
  FOREIGN KEY (tenant_id,policy_id)
    REFERENCES production_costing_policies(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    (allocation_method='direct_source' AND denominator_source='none'
      AND denominator_unit IS NULL)
    OR
    (allocation_method<>'direct_source' AND denominator_source IS NOT NULL
      AND denominator_source<>'none' AND denominator_unit IS NOT NULL)
  )
);

CREATE INDEX idx_production_costing_policies_tenant_status
  ON production_costing_policies(tenant_id,status,effective_from DESC);
CREATE INDEX idx_production_costing_policy_rules_policy
  ON production_costing_policy_rules(tenant_id,policy_id);

ALTER TABLE production_costing_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE production_costing_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY production_costing_policies_tenant_scope
  ON production_costing_policies
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE production_costing_policy_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE production_costing_policy_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY production_costing_policy_rules_tenant_scope
  ON production_costing_policy_rules
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

-- Approved policy versions and their rules are immutable. A new version is
-- required for any change to an approved accounting/allocation policy.
CREATE FUNCTION prevent_approved_costing_policy_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
BEGIN
  IF OLD.status='approved' THEN
    RAISE EXCEPTION 'approved production costing policies are immutable'
      USING ERRCODE='55000';
  END IF;
  IF NEW.status='approved' AND OLD.status<>'approved' AND NOT EXISTS (
    SELECT 1 FROM production_costing_policy_rules
    WHERE tenant_id=NEW.tenant_id AND policy_id=NEW.id
  ) THEN
    RAISE EXCEPTION 'a costing policy requires at least one rule before approval'
      USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER production_costing_policy_immutable
  BEFORE UPDATE OR DELETE ON production_costing_policies
  FOR EACH ROW EXECUTE FUNCTION prevent_approved_costing_policy_mutation();

CREATE FUNCTION prevent_approved_costing_rule_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  policy_status text;
  target_tenant uuid;
  target_policy uuid;
BEGIN
  target_tenant := CASE WHEN TG_OP='DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
  target_policy := CASE WHEN TG_OP='DELETE' THEN OLD.policy_id ELSE NEW.policy_id END;
  SELECT status INTO policy_status
  FROM production_costing_policies
  WHERE tenant_id=target_tenant AND id=target_policy;
  IF policy_status='approved' THEN
    RAISE EXCEPTION 'rules of approved production costing policies are immutable'
      USING ERRCODE='55000';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER production_costing_rule_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON production_costing_policy_rules
  FOR EACH ROW EXECUTE FUNCTION prevent_approved_costing_rule_mutation();

-- Trigger functions are invoked by PostgreSQL's trigger machinery; callers do
-- not receive direct EXECUTE permission on these internal implementation details.
REVOKE ALL ON FUNCTION prevent_approved_costing_policy_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION prevent_approved_costing_rule_mutation() FROM PUBLIC;

-- The API enforces finance permissions and approval authority. Runtime has no
-- delete capability; database RLS remains an additional tenant boundary.
GRANT SELECT, INSERT, UPDATE ON production_costing_policies TO app_runtime;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON production_costing_policies FROM app_runtime;
GRANT SELECT, INSERT, UPDATE ON production_costing_policy_rules TO app_runtime;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON production_costing_policy_rules FROM app_runtime;

COMMIT;
