-- Normalize the relationship between plant-health cases and field execution.
-- Existing task and treatment records remain backward compatible when the case link is NULL.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE plant_health_cases
  ADD CONSTRAINT plant_health_cases_tenant_cycle_id_unique
  UNIQUE (tenant_id, planting_cycle_id, id);

ALTER TABLE care_tasks
  ADD COLUMN plant_health_case_id uuid,
  ADD CONSTRAINT care_tasks_plant_health_case_fk
    FOREIGN KEY (tenant_id, planting_cycle_id, plant_health_case_id)
    REFERENCES plant_health_cases(tenant_id, planting_cycle_id, id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT care_tasks_tenant_cycle_id_case_unique
    UNIQUE (tenant_id, planting_cycle_id, id, plant_health_case_id);

ALTER TABLE treatment_records
  ADD COLUMN plant_health_case_id uuid,
  ADD CONSTRAINT treatment_records_plant_health_case_fk
    FOREIGN KEY (tenant_id, planting_cycle_id, plant_health_case_id)
    REFERENCES plant_health_cases(tenant_id, planting_cycle_id, id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT treatment_records_task_case_consistency_fk
    FOREIGN KEY (tenant_id, planting_cycle_id, care_task_id, plant_health_case_id)
    REFERENCES care_tasks(tenant_id, planting_cycle_id, id, plant_health_case_id)
    ON DELETE RESTRICT;

CREATE INDEX idx_care_tasks_health_case
  ON care_tasks(tenant_id, planting_cycle_id, plant_health_case_id, due_at)
  WHERE plant_health_case_id IS NOT NULL;

CREATE INDEX idx_treatments_health_case
  ON treatment_records(tenant_id, planting_cycle_id, plant_health_case_id, applied_at DESC)
  WHERE plant_health_case_id IS NOT NULL;

COMMIT;
