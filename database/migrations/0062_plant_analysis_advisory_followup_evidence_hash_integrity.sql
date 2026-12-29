-- TSRFARM migration 0062: database-verifiable A9 evidence fingerprints.
-- The database recomputes the evidence comparison payload and SHA-256 digest;
-- runtime callers cannot persist a caller-invented fingerprint.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA tsrfarm;

CREATE FUNCTION plant_analysis_timestamp_utc_text(p_value timestamptz)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
  SELECT to_char(p_value AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
$$;

CREATE FUNCTION plant_analysis_followup_metric_comparisons(
  p_tenant_id uuid,
  p_baseline_observation_id uuid,
  p_followup_observation_id uuid,
  p_baseline_observed_at text,
  p_followup_observed_at text
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
  WITH metric_ids AS (
    SELECT crop_metric_id FROM observation_metrics
    WHERE tenant_id=p_tenant_id AND observation_id=p_baseline_observation_id
    UNION
    SELECT crop_metric_id FROM observation_metrics
    WHERE tenant_id=p_tenant_id AND observation_id=p_followup_observation_id
  ),
  comparisons AS (
    SELECT cm.id AS metric_id,cm.code AS metric_code,
      jsonb_build_object(
        'metricId',cm.id,
        'metricCode',cm.code,
        'metricName',cm.name,
        'canonicalUnit',cm.canonical_unit,
        'baselineMetricRecordId',bm.id,
        'followupMetricRecordId',fm.id,
        'baselineValue',bm.numeric_value::text,
        'followupValue',fm.numeric_value::text,
        'comparisonStatus',CASE
          WHEN bm.id IS NULL THEN 'missing_baseline'
          WHEN fm.id IS NULL THEN 'missing_followup'
          WHEN COALESCE(bm.unit,cm.canonical_unit) IS DISTINCT FROM COALESCE(fm.unit,cm.canonical_unit)
            THEN 'unit_mismatch'
          WHEN cm.canonical_unit IS NOT NULL AND (
            COALESCE(bm.unit,cm.canonical_unit)<>cm.canonical_unit
            OR COALESCE(fm.unit,cm.canonical_unit)<>cm.canonical_unit
          ) THEN 'non_canonical_unit'
          WHEN bm.numeric_value IS NULL OR fm.numeric_value IS NULL THEN 'non_numeric'
          ELSE 'comparable'
        END,
        'delta',CASE WHEN bm.id IS NOT NULL AND fm.id IS NOT NULL
          AND COALESCE(bm.unit,cm.canonical_unit)=COALESCE(fm.unit,cm.canonical_unit)
          AND (cm.canonical_unit IS NULL OR (
            COALESCE(bm.unit,cm.canonical_unit)=cm.canonical_unit
            AND COALESCE(fm.unit,cm.canonical_unit)=cm.canonical_unit
          ))
          AND bm.numeric_value IS NOT NULL AND fm.numeric_value IS NOT NULL
          THEN (fm.numeric_value-bm.numeric_value)::text ELSE NULL END,
        'change',CASE WHEN bm.id IS NULL OR fm.id IS NULL
          OR COALESCE(bm.unit,cm.canonical_unit) IS DISTINCT FROM COALESCE(fm.unit,cm.canonical_unit)
          OR (cm.canonical_unit IS NOT NULL AND (
            COALESCE(bm.unit,cm.canonical_unit)<>cm.canonical_unit
            OR COALESCE(fm.unit,cm.canonical_unit)<>cm.canonical_unit
          ))
          OR bm.numeric_value IS NULL OR fm.numeric_value IS NULL THEN 'unknown'
          WHEN fm.numeric_value>bm.numeric_value THEN 'increased'
          WHEN fm.numeric_value<bm.numeric_value THEN 'decreased'
          ELSE 'unchanged'
        END,
        'unit',COALESCE(bm.unit,fm.unit,cm.canonical_unit),
        'baselineObservedAt',p_baseline_observed_at,
        'followupObservedAt',p_followup_observed_at,
        'interpretation','observe_only'
      ) AS document
    FROM metric_ids ids
    JOIN crop_metrics cm ON cm.id=ids.crop_metric_id
    LEFT JOIN observation_metrics bm
      ON bm.tenant_id=p_tenant_id AND bm.observation_id=p_baseline_observation_id
      AND bm.crop_metric_id=cm.id
    LEFT JOIN observation_metrics fm
      ON fm.tenant_id=p_tenant_id AND fm.observation_id=p_followup_observation_id
      AND fm.crop_metric_id=cm.id
  )
  SELECT COALESCE(jsonb_agg(document ORDER BY metric_code,metric_id),'[]'::jsonb)
  FROM comparisons
$$;

CREATE FUNCTION plant_analysis_followup_evidence_sha256(
  p_schema_version text,
  p_baseline_observation_id uuid,
  p_baseline_observed_at text,
  p_followup_observation_id uuid,
  p_followup_observed_at text,
  p_metric_comparisons jsonb
)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  crypto_schema name;
  payload jsonb;
  result text;
BEGIN
  SELECT n.nspname INTO crypto_schema
  FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
  WHERE e.extname='pgcrypto';
  IF crypto_schema IS NULL THEN
    RAISE EXCEPTION 'pgcrypto extension is required for A9 evidence integrity'
      USING ERRCODE='55000';
  END IF;

  payload:=jsonb_build_object(
    'schemaVersion',p_schema_version,
    'baselineObservationId',p_baseline_observation_id::text,
    'baselineObservedAt',p_baseline_observed_at,
    'followupObservationId',p_followup_observation_id::text,
    'followupObservedAt',p_followup_observed_at,
    'metricComparisons',p_metric_comparisons
  );
  EXECUTE format('SELECT encode(%I.digest($1, %L), %L)',crypto_schema,'sha256','hex')
    INTO result USING convert_to(payload::text,'UTF8');
  RETURN result;
END;
$$;

CREATE FUNCTION guard_plant_analysis_advisory_followup_evidence_hash()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  canonical_baseline_time text;
  canonical_followup_time text;
  expected_metrics jsonb;
  expected_hash text;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'A9 evidence records are append-only'
      USING ERRCODE='55000';
  END IF;

  IF NEW.evidence_schema_version<>'a9-evidence-provenance-v1' THEN
    RAISE EXCEPTION 'New follow-up evaluations must use the canonical A9 evidence schema'
      USING ERRCODE='23514';
  END IF;

  canonical_baseline_time:=plant_analysis_timestamp_utc_text(NEW.baseline_observed_at);
  canonical_followup_time:=plant_analysis_timestamp_utc_text(NEW.followup_observed_at);

  expected_metrics:=plant_analysis_followup_metric_comparisons(
    NEW.tenant_id,NEW.baseline_observation_id,NEW.followup_observation_id,
    canonical_baseline_time,canonical_followup_time
  );
  IF NEW.metric_comparisons IS DISTINCT FROM expected_metrics THEN
    RAISE EXCEPTION 'A9 metric comparisons do not match canonical observation metric records'
      USING ERRCODE='23514';
  END IF;

  expected_hash:=plant_analysis_followup_evidence_sha256(
    NEW.evidence_schema_version,NEW.baseline_observation_id,canonical_baseline_time,
    NEW.followup_observation_id,canonical_followup_time,expected_metrics
  );
  IF btrim(NEW.evidence_hash) IS DISTINCT FROM expected_hash THEN
    RAISE EXCEPTION 'A9 evidence hash does not match the canonical evidence payload'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_followup_evidence_hash_guard
  BEFORE INSERT ON plant_analysis_advisory_followup_evaluations
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_followup_evidence_hash();

-- Once an evaluation references an observation, its metric evidence is frozen.
CREATE FUNCTION guard_observation_metrics_after_plant_analysis_evaluation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  source_tenant uuid;
  source_observation uuid;
BEGIN
  IF TG_OP='DELETE' THEN
    source_tenant:=OLD.tenant_id;
    source_observation:=OLD.observation_id;
  ELSE
    source_tenant:=NEW.tenant_id;
    source_observation:=NEW.observation_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM plant_analysis_advisory_followup_evaluations e
    WHERE e.tenant_id=source_tenant
      AND (e.baseline_observation_id=source_observation
        OR e.followup_observation_id=source_observation)
  ) THEN
    RAISE EXCEPTION 'Observation metric evidence is immutable after plant-analysis evaluation'
      USING ERRCODE='55000';
  END IF;

  IF TG_OP='UPDATE' AND EXISTS (
    SELECT 1 FROM plant_analysis_advisory_followup_evaluations e
    WHERE e.tenant_id=OLD.tenant_id
      AND (e.baseline_observation_id=OLD.observation_id
        OR e.followup_observation_id=OLD.observation_id)
  ) THEN
    RAISE EXCEPTION 'Observation metric evidence is immutable after plant-analysis evaluation'
      USING ERRCODE='55000';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER observation_metrics_plant_analysis_evidence_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON observation_metrics
  FOR EACH ROW EXECUTE FUNCTION guard_observation_metrics_after_plant_analysis_evaluation();

CREATE FUNCTION guard_observation_time_after_plant_analysis_evaluation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
BEGIN
  IF NEW.observed_at IS DISTINCT FROM OLD.observed_at AND EXISTS (
    SELECT 1 FROM plant_analysis_advisory_followup_evaluations e
    WHERE e.tenant_id=OLD.tenant_id
      AND (e.baseline_observation_id=OLD.id OR e.followup_observation_id=OLD.id)
  ) THEN
    RAISE EXCEPTION 'Observation timestamps are immutable after plant-analysis evaluation'
      USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER observations_plant_analysis_evidence_time_immutable
  BEFORE UPDATE OF observed_at ON observations
  FOR EACH ROW EXECUTE FUNCTION guard_observation_time_after_plant_analysis_evaluation();

REVOKE ALL ON FUNCTION plant_analysis_timestamp_utc_text(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION plant_analysis_followup_metric_comparisons(uuid,uuid,uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION plant_analysis_followup_evidence_sha256(text,uuid,text,uuid,text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_followup_evidence_hash() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_observation_metrics_after_plant_analysis_evaluation() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_observation_time_after_plant_analysis_evaluation() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION plant_analysis_timestamp_utc_text(timestamptz) TO app_runtime;
GRANT EXECUTE ON FUNCTION plant_analysis_followup_metric_comparisons(uuid,uuid,uuid,text,text) TO app_runtime;
GRANT EXECUTE ON FUNCTION plant_analysis_followup_evidence_sha256(text,uuid,text,uuid,text,jsonb) TO app_runtime;

COMMIT;
