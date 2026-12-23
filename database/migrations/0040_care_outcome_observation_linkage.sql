-- Link a follow-up field observation to the completed care task it evaluates.
-- The composite foreign key preserves tenant and planting-cycle ownership.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE observations
  ADD COLUMN source_care_task_id uuid;

ALTER TABLE observations
  ADD CONSTRAINT observations_source_care_task_same_cycle_fk
  FOREIGN KEY (tenant_id,planting_cycle_id,source_care_task_id)
  REFERENCES care_tasks(tenant_id,planting_cycle_id,id)
  ON DELETE RESTRICT;

CREATE INDEX idx_observations_source_care_task
  ON observations(tenant_id,source_care_task_id)
  WHERE source_care_task_id IS NOT NULL;

COMMIT;
