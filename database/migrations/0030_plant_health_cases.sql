-- TSRFARM Plant Health Case foundation.
-- Durable evidence-linked cases and versioned assessments; AI output is never canonical truth.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE plant_health_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  source_observation_id uuid,
  case_status text NOT NULL DEFAULT 'open'
    CHECK (case_status IN ('open','triaged','awaiting_evidence','monitoring','resolved','dismissed')),
  severity text NOT NULL CHECK (severity IN ('low','moderate','high','critical','unknown')),
  affected_plant_part text NOT NULL DEFAULT 'unknown'
    CHECK (affected_plant_part IN ('leaf','stem','root','fruit','flower','whole_plant','soil','unknown')),
  symptom_summary text NOT NULL CHECK (length(trim(symptom_summary)) BETWEEN 3 AND 1000),
  symptom_details text CHECK (symptom_details IS NULL OR length(symptom_details) <= 8000),
  first_observed_at timestamptz NOT NULL,
  created_by_membership_id uuid NOT NULL,
  assigned_to_membership_id uuid,
  resolved_at timestamptz,
  resolved_by_membership_id uuid,
  resolution_summary text CHECK (resolution_summary IS NULL OR length(resolution_summary) <= 4000),
  client_mutation_id uuid,
  request_hash char(64) CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,source_observation_id)
    REFERENCES observations(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,assigned_to_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,resolved_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    (case_status='resolved' AND resolved_at IS NOT NULL AND resolved_by_membership_id IS NOT NULL)
    OR (case_status<>'resolved' AND resolved_at IS NULL AND resolved_by_membership_id IS NULL)
  )
);

CREATE TABLE plant_health_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  case_id uuid NOT NULL,
  assessment_kind text NOT NULL CHECK (assessment_kind IN ('differential','confirmed','inconclusive')),
  diagnosis_method text NOT NULL CHECK (diagnosis_method IN ('manual','ai_assisted','expert_review','laboratory')),
  candidate_causes jsonb NOT NULL CHECK (
    jsonb_typeof(candidate_causes)='array'
    AND jsonb_array_length(candidate_causes) BETWEEN 1 AND 20
    AND octet_length(candidate_causes::text) <= 12000
  ),
  evidence_summary text NOT NULL CHECK (length(trim(evidence_summary)) BETWEEN 3 AND 4000),
  confidence numeric(5,4) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
  uncertainty_notes text CHECK (uncertainty_notes IS NULL OR length(uncertainty_notes) <= 2000),
  reviewed_by_membership_id uuid,
  reviewed_at timestamptz,
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,case_id)
    REFERENCES plant_health_cases(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,reviewed_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK ((reviewed_at IS NULL AND reviewed_by_membership_id IS NULL)
      OR (reviewed_at IS NOT NULL AND reviewed_by_membership_id IS NOT NULL)),
  CHECK (diagnosis_method <> 'expert_review' OR reviewed_at IS NOT NULL)
);

ALTER TABLE plant_health_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_health_cases FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_health_cases_tenant_scope ON plant_health_cases
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE plant_health_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_health_assessments FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_health_assessments_tenant_scope ON plant_health_assessments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_plant_health_cases_cycle_status
  ON plant_health_cases(tenant_id,planting_cycle_id,case_status,first_observed_at DESC);
CREATE INDEX idx_plant_health_assessments_case
  ON plant_health_assessments(tenant_id,case_id,created_at DESC);

GRANT SELECT, INSERT, UPDATE ON plant_health_cases TO app_runtime;
GRANT SELECT, INSERT ON plant_health_assessments TO app_runtime;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON plant_health_cases FROM app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON plant_health_assessments FROM app_runtime;

COMMIT;
