-- TSRFarm migration 0047: append-only evidence for formal costing decisions.
-- Evidence is attached to an exact policy version and decision-matrix revision.
-- This registry records evidence; it does not itself grant HPP activation.

BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE costing_decision_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  evidence_kind text NOT NULL
    CHECK (evidence_kind IN ('owner_decision','accounting_review')),
  decision text NOT NULL
    CHECK (decision IN ('approved','rejected')),
  matrix_revision text NOT NULL
    CHECK (length(trim(matrix_revision)) BETWEEN 1 AND 80),
  evidence_reference text NOT NULL
    CHECK (length(trim(evidence_reference)) BETWEEN 3 AND 500),
  decision_note text NOT NULL
    CHECK (length(trim(decision_note)) BETWEEN 3 AND 2000),
  approver_membership_id uuid NOT NULL,
  registered_by_membership_id uuid NOT NULL,
  decided_at timestamptz NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,policy_id)
    REFERENCES production_costing_policies(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,approver_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,registered_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX idx_costing_decision_evidence_policy
  ON costing_decision_evidence(tenant_id,policy_id,evidence_kind,decided_at DESC);

ALTER TABLE costing_decision_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE costing_decision_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY costing_decision_evidence_tenant_scope
  ON costing_decision_evidence
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION reject_costing_decision_evidence_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'costing decision evidence is append-only; register a superseding decision'
    USING ERRCODE='55000';
END;
$$;

CREATE TRIGGER costing_decision_evidence_append_only
  BEFORE UPDATE OR DELETE ON costing_decision_evidence
  FOR EACH ROW EXECUTE FUNCTION reject_costing_decision_evidence_mutation();

REVOKE ALL ON FUNCTION reject_costing_decision_evidence_mutation() FROM PUBLIC;
GRANT SELECT, INSERT ON costing_decision_evidence TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON costing_decision_evidence FROM app_runtime;

COMMIT;
