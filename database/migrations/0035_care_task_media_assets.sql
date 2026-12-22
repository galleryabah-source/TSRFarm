-- Private field evidence metadata linked to an individual care task.
-- Binary objects are stored separately in a private object-storage bucket.
-- The API must issue upload permissions only after validating task ownership,
-- active membership, content type and size; metadata is inserted after the
-- server verifies the uploaded object.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE care_task_media_assets (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  care_task_id uuid NOT NULL,
  storage_bucket text NOT NULL DEFAULT 'tsrfarm-private-evidence' CHECK (storage_bucket = 'tsrfarm-private-evidence'),
  storage_path text NOT NULL CHECK (length(storage_path) BETWEEN 1 AND 700),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','image/avif')),
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  caption text CHECK (caption IS NULL OR length(caption) <= 240),
  uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,storage_bucket,storage_path),
  FOREIGN KEY (tenant_id,planting_cycle_id,care_task_id)
    REFERENCES care_tasks(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (storage_path LIKE (
    'tenants/' || tenant_id::text || '/cycles/' || planting_cycle_id::text ||
    '/care-tasks/' || care_task_id::text || '/' || id::text || '.%'
  ))
);

ALTER TABLE care_task_media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_task_media_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY care_task_media_assets_tenant_scope ON care_task_media_assets
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_care_task_media_task_created
  ON care_task_media_assets(tenant_id,care_task_id,created_at,id);
CREATE INDEX idx_care_task_media_cycle_created
  ON care_task_media_assets(tenant_id,planting_cycle_id,created_at DESC);

GRANT SELECT, INSERT ON care_task_media_assets TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON care_task_media_assets FROM app_runtime;

COMMIT;
