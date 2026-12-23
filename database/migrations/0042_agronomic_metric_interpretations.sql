-- Versioned, evidence-governed interpretation metadata for crop metrics.
-- Unreviewed metrics remain observation-only; no agronomic direction is inferred.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE crop_metric_interpretations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crop_id uuid NOT NULL REFERENCES crops(id) ON DELETE RESTRICT,
  crop_metric_id uuid NOT NULL,
  variety_id uuid,
  growth_stage_id uuid,
  interpretation_mode text NOT NULL DEFAULT 'observe_only'
    CHECK (interpretation_mode IN (
      'higher_is_better','lower_is_better','target_range','stable_band','observe_only'
    )),
  target_min numeric(20,6),
  target_max numeric(20,6),
  source_reference text,
  applicability_notes text,
  review_status text NOT NULL DEFAULT 'unreviewed'
    CHECK (review_status IN ('unreviewed','approved','rejected','superseded')),
  reviewed_by text,
  reviewed_at timestamptz,
  valid_from date,
  valid_until date,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE NULLS NOT DISTINCT (crop_metric_id,variety_id,growth_stage_id,valid_from),
  FOREIGN KEY (crop_metric_id,crop_id)
    REFERENCES crop_metrics(id,crop_id) ON DELETE RESTRICT,
  FOREIGN KEY (variety_id,crop_id)
    REFERENCES crop_varieties(id,crop_id) ON DELETE RESTRICT,
  FOREIGN KEY (growth_stage_id,crop_id)
    REFERENCES growth_stages(id,crop_id) ON DELETE RESTRICT,
  CHECK (target_min IS NULL OR target_max IS NULL OR target_min <= target_max),
  CHECK (
    (interpretation_mode IN ('target_range','stable_band')
      AND target_min IS NOT NULL AND target_max IS NOT NULL)
    OR interpretation_mode NOT IN ('target_range','stable_band')
  ),
  CHECK (
    (review_status='approved'
      AND source_reference IS NOT NULL AND length(trim(source_reference))>=8
      AND reviewed_by IS NOT NULL AND length(trim(reviewed_by))>=2
      AND reviewed_at IS NOT NULL)
    OR review_status<>'approved'
  ),
  CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until>=valid_from),
  CHECK (interpretation_mode='observe_only' OR review_status='approved')
);

CREATE INDEX idx_crop_metric_interpretations_lookup
  ON crop_metric_interpretations(crop_id,crop_metric_id,review_status,valid_from,valid_until);

-- The catalog is platform-curated. Tenant API runtime can consume it but cannot
-- create or alter agronomic interpretations.
GRANT SELECT ON crop_metric_interpretations TO app_runtime;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON crop_metric_interpretations FROM app_runtime;

COMMIT;
