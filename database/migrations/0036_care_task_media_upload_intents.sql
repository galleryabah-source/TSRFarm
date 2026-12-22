-- Short-lived, single-use authorization records for private care-task evidence uploads.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE care_task_media_upload_intents (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  care_task_id uuid NOT NULL,
  storage_bucket text NOT NULL DEFAULT 'tsrfarm-private-evidence'
    CHECK (storage_bucket = 'tsrfarm-private-evidence'),
  storage_path text NOT NULL CHECK (length(storage_path) BETWEEN 1 AND 700),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','image/avif')),
  expected_size_bytes bigint NOT NULL CHECK (expected_size_bytes BETWEEN 1 AND 5242880),
  caption text CHECK (caption IS NULL OR length(caption) <= 240),
  created_by_membership_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,storage_bucket,storage_path),
  FOREIGN KEY (tenant_id,planting_cycle_id,care_task_id)
    REFERENCES care_tasks(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at),
  CHECK (storage_path LIKE (
    'tenants/' || tenant_id::text || '/cycles/' || planting_cycle_id::text ||
    '/care-tasks/' || care_task_id::text || '/' || id::text || '.%'
  ))
);

ALTER TABLE care_task_media_upload_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_task_media_upload_intents FORCE ROW LEVEL SECURITY;
CREATE POLICY care_task_media_upload_intents_tenant_scope
  ON care_task_media_upload_intents
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_care_task_media_upload_intents_expiry
  ON care_task_media_upload_intents(tenant_id,expires_at)
  WHERE consumed_at IS NULL;

GRANT SELECT, INSERT ON care_task_media_upload_intents TO app_runtime;
GRANT UPDATE (consumed_at) ON care_task_media_upload_intents TO app_runtime;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON care_task_media_upload_intents FROM app_runtime;

COMMIT;
