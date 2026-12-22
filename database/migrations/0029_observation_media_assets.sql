-- TSRFARM field evidence media metadata.
-- Migration: 0029_observation_media_assets
-- Binary objects live in private Supabase Storage; this table is the canonical
-- tenant-scoped index and lifecycle link for uploaded observation evidence.

BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE observation_media_assets (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  storage_bucket text NOT NULL CHECK (length(trim(storage_bucket)) BETWEEN 1 AND 100),
  storage_path text NOT NULL CHECK (length(storage_path) BETWEEN 1 AND 700),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','image/avif')),
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  caption text CHECK (caption IS NULL OR length(caption) <= 240),
  uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id,planting_cycle_id,observation_id)
    REFERENCES observations(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,storage_bucket,storage_path),
  CHECK (storage_path LIKE ('tenants/' || tenant_id::text || '/cycles/' || planting_cycle_id::text || '/observations/%'))
);

ALTER TABLE observation_media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE observation_media_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY observation_media_assets_tenant_scope ON observation_media_assets
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_observation_media_cycle_created
  ON observation_media_assets(tenant_id,planting_cycle_id,created_at DESC);
CREATE INDEX idx_observation_media_observation
  ON observation_media_assets(tenant_id,observation_id,created_at,id);

GRANT SELECT, INSERT ON observation_media_assets TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON observation_media_assets FROM app_runtime;

COMMIT;
