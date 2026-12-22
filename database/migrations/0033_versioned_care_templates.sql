-- TSRFARM Phase 2: reusable, crop-aware and versioned care schedules.
-- A published template is immutable. Applying it to a cycle is idempotent per item.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE care_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  crop_id uuid NOT NULL REFERENCES crops(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 3 AND 160),
  description text CHECK (description IS NULL OR length(description) <= 2000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,id,crop_id),
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE care_template_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  template_id uuid NOT NULL,
  crop_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','retired')),
  effective_from date,
  published_at timestamptz,
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,id,crop_id),
  UNIQUE (tenant_id,template_id,version_no),
  FOREIGN KEY (tenant_id,template_id,crop_id)
    REFERENCES care_templates(tenant_id,id,crop_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK ((status='published' AND published_at IS NOT NULL) OR status<>'published')
);

CREATE TABLE care_template_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  template_version_id uuid NOT NULL,
  crop_id uuid NOT NULL,
  sequence_no integer NOT NULL CHECK (sequence_no BETWEEN 1 AND 100),
  offset_days integer NOT NULL CHECK (offset_days BETWEEN 0 AND 3650),
  task_type text NOT NULL CHECK (task_type IN (
    'watering','fertilizing','pruning','weeding','scouting','pest_control',
    'disease_control','soil_preparation','transplanting','harvest','other'
  )),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 180),
  description text CHECK (description IS NULL OR length(description) <= 2000),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  growth_stage_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,template_version_id,id),
  UNIQUE (tenant_id,template_version_id,sequence_no),
  FOREIGN KEY (tenant_id,template_version_id,crop_id)
    REFERENCES care_template_versions(tenant_id,id,crop_id) ON DELETE RESTRICT,
  FOREIGN KEY (growth_stage_id,crop_id)
    REFERENCES growth_stages(id,crop_id) ON DELETE RESTRICT
);

ALTER TABLE care_tasks
  ADD COLUMN source_template_version_id uuid,
  ADD COLUMN source_template_item_id uuid,
  ADD CONSTRAINT care_tasks_template_source_pair
    CHECK ((source_template_version_id IS NULL) = (source_template_item_id IS NULL)),
  ADD CONSTRAINT care_tasks_template_item_fk
    FOREIGN KEY (tenant_id,source_template_version_id,source_template_item_id)
    REFERENCES care_template_items(tenant_id,template_version_id,id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX uq_care_tasks_cycle_template_item
  ON care_tasks(tenant_id,planting_cycle_id,source_template_item_id)
  WHERE source_template_item_id IS NOT NULL;

CREATE INDEX idx_care_templates_crop_status
  ON care_templates(tenant_id,crop_id,status,created_at DESC);
CREATE INDEX idx_care_template_versions_published
  ON care_template_versions(tenant_id,template_id,version_no DESC)
  WHERE status='published';
CREATE INDEX idx_care_template_items_schedule
  ON care_template_items(tenant_id,template_version_id,offset_days,sequence_no);

ALTER TABLE care_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY care_templates_tenant_scope ON care_templates
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE care_template_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_template_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY care_template_versions_tenant_scope ON care_template_versions
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE care_template_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_template_items FORCE ROW LEVEL SECURITY;
CREATE POLICY care_template_items_tenant_scope ON care_template_items
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

GRANT SELECT,INSERT,UPDATE ON care_templates TO app_runtime;
GRANT SELECT,INSERT ON care_template_versions,care_template_items TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON care_template_versions,care_template_items FROM app_runtime;
REVOKE DELETE,TRUNCATE,REFERENCES,TRIGGER ON care_templates FROM app_runtime;

GRANT SELECT ON care_template_versions,care_template_items TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON care_tasks FROM app_runtime;
GRANT UPDATE (source_template_version_id,source_template_item_id) ON care_tasks TO app_runtime;

COMMIT;
