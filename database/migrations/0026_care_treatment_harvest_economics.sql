-- TSRFARM core agricultural operations.
-- Migration: 0026_care_treatment_harvest_economics
-- Tenant-owned operational records extend the planting-cycle lifecycle.
-- All records are tenant-scoped; AI and IoT are not dependencies.

BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE observations
  ADD CONSTRAINT observations_tenant_cycle_id_unique
  UNIQUE (tenant_id,planting_cycle_id,id);

CREATE TABLE care_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  task_type text NOT NULL CHECK (task_type IN (
    'watering','fertilizing','pruning','weeding','scouting','pest_control',
    'disease_control','soil_preparation','transplanting','harvest','other'
  )),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 180),
  description text CHECK (description IS NULL OR length(description) <= 4000),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','assigned','in_progress','completed','cancelled')),
  scheduled_for timestamptz,
  due_at timestamptz,
  assigned_membership_id uuid,
  source_observation_id uuid,
  completion_summary text CHECK (completion_summary IS NULL OR length(completion_summary) <= 4000),
  completed_at timestamptz,
  completed_by_membership_id uuid,
  client_mutation_id uuid,
  request_hash char(64) CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,planting_cycle_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,assigned_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,completed_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,source_observation_id)
    REFERENCES observations(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  CHECK ((status='completed' AND completed_at IS NOT NULL AND completed_by_membership_id IS NOT NULL)
      OR (status<>'completed' AND completed_at IS NULL AND completed_by_membership_id IS NULL)),
  CHECK (due_at IS NULL OR scheduled_for IS NULL OR due_at >= scheduled_for)
);

CREATE TABLE treatment_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  care_task_id uuid,
  treatment_class text NOT NULL CHECK (treatment_class IN (
    'nutrient','irrigation','biological','mechanical','chemical','cultural','other'
  )),
  material_name text NOT NULL CHECK (length(trim(material_name)) BETWEEN 1 AND 180),
  active_ingredient text,
  dose_value numeric(18,6) CHECK (dose_value IS NULL OR dose_value > 0),
  dose_unit text CHECK (dose_unit IS NULL OR length(dose_unit) BETWEEN 1 AND 40),
  application_method text,
  applied_at timestamptz NOT NULL,
  applied_by_membership_id uuid NOT NULL,
  safety_interval_hours integer CHECK (safety_interval_hours IS NULL OR safety_interval_hours BETWEEN 0 AND 8760),
  reentry_interval_hours integer CHECK (reentry_interval_hours IS NULL OR reentry_interval_hours BETWEEN 0 AND 8760),
  withholding_until timestamptz,
  notes text CHECK (notes IS NULL OR length(notes) <= 4000),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(evidence::text) <= 16384),
  client_mutation_id uuid,
  request_hash char(64) CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,care_task_id)
    REFERENCES care_tasks(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,applied_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (withholding_until IS NULL OR withholding_until >= applied_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,care_task_id)
    REFERENCES care_tasks(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,applied_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (withholding_until IS NULL OR withholding_until >= applied_at)
);

CREATE TABLE harvest_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  harvested_at timestamptz NOT NULL,
  quantity_gross numeric(18,6) NOT NULL CHECK (quantity_gross > 0),
  quantity_net numeric(18,6) CHECK (quantity_net IS NULL OR (quantity_net >= 0 AND quantity_net <= quantity_gross)),
  rejected_quantity numeric(18,6) CHECK (rejected_quantity IS NULL OR (rejected_quantity >= 0 AND rejected_quantity <= quantity_gross)),
  quantity_unit text NOT NULL CHECK (length(quantity_unit) BETWEEN 1 AND 32),
  grade text,
  quality_notes text CHECK (quality_notes IS NULL OR length(quality_notes) <= 4000),
  destination text,
  recorded_by_membership_id uuid NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(evidence::text) <= 16384),
  client_mutation_id uuid,
  request_hash char(64) CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,recorded_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,recorded_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE farm_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('cost','revenue')),
  category text NOT NULL CHECK (length(trim(category)) BETWEEN 2 AND 80),
  description text CHECK (description IS NULL OR length(description) <= 1000),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency char(3) NOT NULL DEFAULT 'IDR' CHECK (currency ~ '^[A-Z]{3}$'),
  occurred_at timestamptz NOT NULL,
  care_task_id uuid,
  treatment_record_id uuid,
  harvest_record_id uuid,
  recorded_by_membership_id uuid NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(evidence::text) <= 16384),
  client_mutation_id uuid,
  request_hash char(64) CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,care_task_id)
    REFERENCES care_tasks(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,treatment_record_id)
    REFERENCES treatment_records(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,harvest_record_id)
    REFERENCES harvest_records(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,recorded_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (num_nonnulls(care_task_id,treatment_record_id,harvest_record_id) <= 1)),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,care_task_id)
    REFERENCES care_tasks(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,treatment_record_id)
    REFERENCES treatment_records(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,harvest_record_id)
    REFERENCES harvest_records(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,recorded_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (num_nonnulls(care_task_id,treatment_record_id,harvest_record_id) <= 1)
);

ALTER TABLE care_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY care_tasks_tenant_scope ON care_tasks
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE treatment_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE treatment_records FORCE ROW LEVEL SECURITY;
CREATE POLICY treatment_records_tenant_scope ON treatment_records
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE harvest_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE harvest_records FORCE ROW LEVEL SECURITY;
CREATE POLICY harvest_records_tenant_scope ON harvest_records
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE farm_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE farm_ledger_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY farm_ledger_entries_tenant_scope ON farm_ledger_entries
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_care_tasks_cycle_status_due
  ON care_tasks(tenant_id,planting_cycle_id,status,due_at,scheduled_for);
CREATE INDEX idx_care_tasks_assignee_status
  ON care_tasks(tenant_id,assigned_membership_id,status,due_at)
  WHERE assigned_membership_id IS NOT NULL;
CREATE INDEX idx_treatments_cycle_applied
  ON treatment_records(tenant_id,planting_cycle_id,applied_at DESC);
CREATE INDEX idx_harvests_cycle_date
  ON harvest_records(tenant_id,planting_cycle_id,harvested_at DESC);
CREATE INDEX idx_farm_ledger_cycle_date
  ON farm_ledger_entries(tenant_id,planting_cycle_id,occurred_at DESC);

-- Mutable task state is allowed through controlled API transitions.
GRANT SELECT, INSERT, UPDATE ON care_tasks TO app_runtime;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON care_tasks FROM app_runtime;
-- Treatment, harvest and economic facts are append-only.
GRANT SELECT, INSERT ON treatment_records, harvest_records, farm_ledger_entries TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON treatment_records, harvest_records, farm_ledger_entries FROM app_runtime;

COMMIT;
