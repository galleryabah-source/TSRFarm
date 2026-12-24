-- Append-only effectiveness follow-ups anchored to canonical field observations.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE treatment_records
  ADD CONSTRAINT treatment_records_tenant_cycle_case_unique
  UNIQUE (tenant_id, planting_cycle_id, id, plant_health_case_id);

CREATE TABLE plant_health_followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  plant_health_case_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  treatment_record_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('improved','unchanged','worsened','recurred')),
  severity_after text NOT NULL CHECK (severity_after IN ('low','moderate','high','critical','unknown')),
  symptom_summary text NOT NULL CHECK (length(trim(symptom_summary)) BETWEEN 3 AND 1000),
  notes text CHECK (notes IS NULL OR length(notes) <= 4000),
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  CONSTRAINT plant_health_followups_tenant_client_mutation_unique UNIQUE (tenant_id,client_mutation_id),
  CONSTRAINT plant_health_followups_tenant_case_observation_unique UNIQUE (tenant_id,plant_health_case_id,observation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id,plant_health_case_id)
    REFERENCES plant_health_cases(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,observation_id)
    REFERENCES observations(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,treatment_record_id,plant_health_case_id)
    REFERENCES treatment_records(tenant_id,planting_cycle_id,id,plant_health_case_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

ALTER TABLE plant_health_followups ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_health_followups FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_health_followups_tenant_scope ON plant_health_followups
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_plant_health_followups_case_time
  ON plant_health_followups(tenant_id,planting_cycle_id,plant_health_case_id,created_at DESC);
CREATE INDEX idx_plant_health_followups_observation
  ON plant_health_followups(tenant_id,observation_id);

GRANT SELECT, INSERT ON plant_health_followups TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON plant_health_followups FROM app_runtime;

COMMIT;
