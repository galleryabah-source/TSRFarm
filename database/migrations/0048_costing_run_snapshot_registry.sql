-- TSRFarm migration 0048: immutable costing-run snapshot registry.
-- Captures exact run identity, source provenance and denominator evidence only.
-- No allocation, HPP calculation, result publication or ledger mutation is enabled.

BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE production_costing_policies
  ADD CONSTRAINT production_costing_policies_tenant_id_currency_key
  UNIQUE (tenant_id,id,currency);

ALTER TABLE production_costing_policy_rules
  ADD CONSTRAINT production_costing_policy_rules_tenant_policy_id_key
  UNIQUE (tenant_id,policy_id,id);

CREATE TABLE costing_run_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  calculation_version text NOT NULL
    CHECK (length(trim(calculation_version)) BETWEEN 1 AND 120),
  source_manifest_digest char(64) NOT NULL
    CHECK (source_manifest_digest ~ '^[0-9a-f]{64}$'),
  request_fingerprint char(64) NOT NULL
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  idempotency_key text NOT NULL
    CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
  snapshot_state text NOT NULL DEFAULT 'captured'
    CHECK (snapshot_state IN ('captured','blocked')),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,id,policy_id),
  UNIQUE (tenant_id,idempotency_key),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,policy_id,currency)
    REFERENCES production_costing_policies(tenant_id,id,currency) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (period_end > period_start)
);

CREATE TABLE costing_run_source_manifest (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  source_family text NOT NULL CHECK (source_family IN (
    'farm_ledger_entries','care_tasks','treatment_records','harvest_records',
    'farm_input_movements','harvest_stock_sales','observations'
  )),
  source_record_id uuid NOT NULL,
  source_role text NOT NULL CHECK (source_role IN (
    'financial_source','operational_lineage','output','denominator'
  )),
  source_revision text
    CHECK (source_revision IS NULL OR length(source_revision) <= 160),
  source_recorded_at timestamptz,
  inclusion_status text NOT NULL CHECK (inclusion_status IN ('included','excluded')),
  exclusion_reason_code text
    CHECK (exclusion_reason_code IS NULL OR
      length(trim(exclusion_reason_code)) BETWEEN 1 AND 100),
  snapshot_payload jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(snapshot_payload)='object'
      AND octet_length(snapshot_payload::text) <= 32768),
  captured_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,run_id,source_family,source_record_id),
  FOREIGN KEY (tenant_id,run_id)
    REFERENCES costing_run_snapshots(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    (inclusion_status='included' AND exclusion_reason_code IS NULL)
    OR
    (inclusion_status='excluded' AND exclusion_reason_code IS NOT NULL)
  )
);

CREATE TABLE costing_run_denominator_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  policy_rule_id uuid NOT NULL,
  denominator_source text NOT NULL CHECK (denominator_source IN (
    'plot_area_snapshot','recorded_labor_entries',
    'recorded_machine_usage','accepted_harvest_quantity'
  )),
  denominator_value numeric(30,10) NOT NULL,
  denominator_unit text NOT NULL
    CHECK (length(trim(denominator_unit)) BETWEEN 1 AND 32),
  source_record_ids uuid[] NOT NULL DEFAULT '{}',
  source_revision text
    CHECK (source_revision IS NULL OR length(source_revision) <= 160),
  validation_status text NOT NULL CHECK (validation_status IN ('valid','blocked')),
  blocker_code text
    CHECK (blocker_code IS NULL OR length(trim(blocker_code)) BETWEEN 1 AND 100),
  captured_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,run_id,policy_rule_id),
  FOREIGN KEY (tenant_id,run_id,policy_id)
    REFERENCES costing_run_snapshots(tenant_id,id,policy_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,policy_id,policy_rule_id)
    REFERENCES production_costing_policy_rules(tenant_id,policy_id,id) ON DELETE RESTRICT,
  CHECK (
    (validation_status='valid' AND denominator_value > 0 AND blocker_code IS NULL
      AND cardinality(source_record_ids) > 0)
    OR
    (validation_status='blocked' AND blocker_code IS NOT NULL)
  ),
  CHECK (cardinality(source_record_ids) <= 500)
);

CREATE INDEX idx_costing_run_snapshots_cycle_period
  ON costing_run_snapshots(tenant_id,planting_cycle_id,period_start,period_end);
CREATE INDEX idx_costing_run_manifest_run
  ON costing_run_source_manifest(tenant_id,run_id,source_family);
CREATE INDEX idx_costing_run_denominators_run
  ON costing_run_denominator_snapshots(tenant_id,run_id);

ALTER TABLE costing_run_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE costing_run_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY costing_run_snapshots_tenant_scope
  ON costing_run_snapshots
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE costing_run_source_manifest ENABLE ROW LEVEL SECURITY;
ALTER TABLE costing_run_source_manifest FORCE ROW LEVEL SECURITY;
CREATE POLICY costing_run_source_manifest_tenant_scope
  ON costing_run_source_manifest
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE costing_run_denominator_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE costing_run_denominator_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY costing_run_denominator_snapshots_tenant_scope
  ON costing_run_denominator_snapshots
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

-- Run snapshots can only reference an approved exact policy version. The
-- source-manifest adapter still performs source-family existence and lineage
-- validation before it supplies a snapshot; this migration does not infer it.
CREATE FUNCTION guard_costing_run_snapshot_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  policy_row record;
  rule_row record;
  distinct_source_count integer;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'costing run snapshot evidence is immutable'
      USING ERRCODE='55000';
  END IF;

  IF TG_TABLE_NAME='costing_run_snapshots' THEN
    SELECT status,currency,effective_from
      INTO policy_row
    FROM production_costing_policies
    WHERE tenant_id=NEW.tenant_id AND id=NEW.policy_id
    FOR SHARE;

    IF NOT FOUND OR policy_row.status <> 'approved'
      OR policy_row.currency <> NEW.currency
      OR NEW.period_start < policy_row.effective_from THEN
      RAISE EXCEPTION 'costing run requires an effective approved policy version'
        USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME='costing_run_denominator_snapshots' THEN
    SELECT denominator_source,denominator_unit
      INTO rule_row
    FROM production_costing_policy_rules
    WHERE tenant_id=NEW.tenant_id
      AND policy_id=NEW.policy_id
      AND id=NEW.policy_rule_id
    FOR SHARE;

    IF NOT FOUND
      OR rule_row.denominator_source <> NEW.denominator_source
      OR rule_row.denominator_unit <> NEW.denominator_unit THEN
      RAISE EXCEPTION 'denominator snapshot must match its exact approved policy rule source and unit'
        USING ERRCODE='23514';
    END IF;

    SELECT count(DISTINCT source_id)::integer
      INTO distinct_source_count
    FROM unnest(NEW.source_record_ids) AS ids(source_id);

    IF cardinality(NEW.source_record_ids) <> distinct_source_count THEN
      RAISE EXCEPTION 'denominator source record IDs must be unique'
        USING ERRCODE='23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER costing_run_snapshot_guard
  BEFORE INSERT OR UPDATE OR DELETE ON costing_run_snapshots
  FOR EACH ROW EXECUTE FUNCTION guard_costing_run_snapshot_immutability();
CREATE TRIGGER costing_run_manifest_guard
  BEFORE INSERT OR UPDATE OR DELETE ON costing_run_source_manifest
  FOR EACH ROW EXECUTE FUNCTION guard_costing_run_snapshot_immutability();
CREATE TRIGGER costing_run_denominator_guard
  BEFORE INSERT OR UPDATE OR DELETE ON costing_run_denominator_snapshots
  FOR EACH ROW EXECUTE FUNCTION guard_costing_run_snapshot_immutability();

REVOKE ALL ON FUNCTION guard_costing_run_snapshot_immutability() FROM PUBLIC;

-- Runtime can capture and read evidence but cannot rewrite or erase it.
-- Future state transitions/publication require a separately reviewed,
-- narrowly-scoped capability and migration.
GRANT SELECT, INSERT ON costing_run_snapshots TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON costing_run_snapshots FROM app_runtime;
GRANT SELECT, INSERT ON costing_run_source_manifest TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON costing_run_source_manifest FROM app_runtime;
GRANT SELECT, INSERT ON costing_run_denominator_snapshots TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON costing_run_denominator_snapshots FROM app_runtime;

COMMIT;
