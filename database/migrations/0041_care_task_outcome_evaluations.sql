-- Persist agronomist-reviewed care outcomes against canonical before/after evidence.
BEGIN;
SET LOCAL search_path TO tsrfarm;

-- Composite keys ensure the selected baseline is the task's declared source
-- observation and the follow-up observation is linked to that exact task.
ALTER TABLE care_tasks
  ADD CONSTRAINT care_tasks_outcome_baseline_unique
  UNIQUE (tenant_id,planting_cycle_id,id,source_observation_id);

ALTER TABLE observations
  ADD CONSTRAINT observations_care_task_followup_unique
  UNIQUE (tenant_id,planting_cycle_id,source_care_task_id,id);

CREATE TABLE care_task_outcome_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  care_task_id uuid NOT NULL,
  baseline_observation_id uuid NOT NULL,
  followup_observation_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN (
    'favorable','no_material_change','unfavorable','mixed','inconclusive'
  )),
  summary text NOT NULL CHECK (length(trim(summary)) BETWEEN 3 AND 4000),
  uncertainty_notes text CHECK (uncertainty_notes IS NULL OR length(uncertainty_notes) <= 2000),
  metric_comparisons jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(metric_comparisons)='array'
    AND jsonb_array_length(metric_comparisons) <= 100
    AND octet_length(metric_comparisons::text) <= 32768
  ),
  evaluated_by_membership_id uuid NOT NULL,
  evaluated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,care_task_id,followup_observation_id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id,care_task_id,baseline_observation_id)
    REFERENCES care_tasks(tenant_id,planting_cycle_id,id,source_observation_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,care_task_id,followup_observation_id)
    REFERENCES observations(tenant_id,planting_cycle_id,source_care_task_id,id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,evaluated_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

ALTER TABLE care_task_outcome_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_task_outcome_evaluations FORCE ROW LEVEL SECURITY;
CREATE POLICY care_task_outcome_evaluations_tenant_scope
  ON care_task_outcome_evaluations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_care_task_outcomes_task_time
  ON care_task_outcome_evaluations(tenant_id,care_task_id,evaluated_at DESC);

GRANT SELECT, INSERT ON care_task_outcome_evaluations TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON care_task_outcome_evaluations FROM app_runtime;

COMMIT;
