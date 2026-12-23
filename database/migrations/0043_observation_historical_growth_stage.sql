-- TSRFarm
-- Migration: 0043_observation_historical_growth_stage
-- Persist the stage actually observed; never infer historical stage from today's cycle state.

BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE planting_cycles
  ADD CONSTRAINT planting_cycles_tenant_cycle_crop_unique
  UNIQUE (tenant_id, id, crop_id);

ALTER TABLE observations
  ADD COLUMN crop_id uuid,
  ADD COLUMN growth_stage_id uuid;

-- Backfill crop identity only. Historical stage is intentionally left NULL:
-- current_stage_id is mutable and cannot establish a past observation's stage.
UPDATE observations o
SET crop_id = pc.crop_id
FROM planting_cycles pc
WHERE pc.tenant_id = o.tenant_id
  AND pc.id = o.planting_cycle_id
  AND o.crop_id IS NULL;

ALTER TABLE observations
  ALTER COLUMN crop_id SET NOT NULL;

ALTER TABLE observations
  ADD CONSTRAINT observations_tenant_cycle_crop_fk
  FOREIGN KEY (tenant_id, planting_cycle_id, crop_id)
  REFERENCES planting_cycles (tenant_id, id, crop_id)
  ON DELETE RESTRICT;

ALTER TABLE observations
  ADD CONSTRAINT observations_stage_requires_crop_ck
  CHECK (growth_stage_id IS NULL OR crop_id IS NOT NULL);

ALTER TABLE observations
  ADD CONSTRAINT observations_growth_stage_crop_fk
  FOREIGN KEY (growth_stage_id, crop_id)
  REFERENCES growth_stages (id, crop_id)
  ON DELETE RESTRICT;

CREATE INDEX idx_observations_tenant_cycle_time_id
  ON observations (tenant_id, planting_cycle_id, observed_at DESC, id DESC);

COMMIT;
