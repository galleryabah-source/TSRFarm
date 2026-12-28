-- TSRFARM migration 0061: bind each follow-up evaluation to exact observation-time evidence provenance.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE plant_analysis_advisory_followup_evaluations
  ADD COLUMN baseline_observed_at timestamptz,
  ADD COLUMN followup_observed_at timestamptz,
  ADD COLUMN evidence_schema_version text NOT NULL DEFAULT 'a7-legacy-v1'
    CHECK (evidence_schema_version IN ('a7-legacy-v1','a9-evidence-provenance-v1')),
  ADD COLUMN evidence_hash char(64)
    CHECK (evidence_hash IS NULL OR evidence_hash ~ '^[0-9a-f]{64}$');

-- Backfill exact canonical observation timestamps for existing immutable evaluations.
UPDATE plant_analysis_advisory_followup_evaluations e
SET baseline_observed_at=b.observed_at,
    followup_observed_at=f.observed_at
FROM observations b, observations f
WHERE b.tenant_id=e.tenant_id AND b.planting_cycle_id=e.planting_cycle_id
  AND b.id=e.baseline_observation_id
  AND f.tenant_id=e.tenant_id AND f.planting_cycle_id=e.planting_cycle_id
  AND f.id=e.followup_observation_id;

ALTER TABLE plant_analysis_advisory_followup_evaluations
  ALTER COLUMN baseline_observed_at SET NOT NULL,
  ALTER COLUMN followup_observed_at SET NOT NULL;

CREATE FUNCTION guard_plant_analysis_advisory_followup_evidence_provenance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  baseline_time timestamptz;
  followup_time timestamptz;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'A9 evaluation evidence provenance is append-only'
      USING ERRCODE='55000';
  END IF;

  SELECT observed_at INTO baseline_time
  FROM observations
  WHERE tenant_id=NEW.tenant_id AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.baseline_observation_id;

  SELECT observed_at INTO followup_time
  FROM observations
  WHERE tenant_id=NEW.tenant_id AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.followup_observation_id;

  IF baseline_time IS NULL OR followup_time IS NULL
     OR NEW.baseline_observed_at IS DISTINCT FROM baseline_time
     OR NEW.followup_observed_at IS DISTINCT FROM followup_time THEN
    RAISE EXCEPTION 'A9 evidence timestamps must match canonical baseline and follow-up observations'
      USING ERRCODE='23514';
  END IF;

  IF NEW.evidence_schema_version='a9-evidence-provenance-v1'
     AND (NEW.evidence_hash IS NULL OR NEW.evidence_hash !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'A9 evidence provenance requires a valid SHA-256 fingerprint'
      USING ERRCODE='23514';
  END IF;

  IF NEW.evidence_schema_version='a7-legacy-v1' AND NEW.evidence_hash IS NOT NULL THEN
    RAISE EXCEPTION 'Legacy evaluation provenance cannot claim an A9 evidence hash'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_followup_evidence_provenance_guard
  BEFORE INSERT ON plant_analysis_advisory_followup_evaluations
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_followup_evidence_provenance();

REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_followup_evidence_provenance() FROM PUBLIC;

COMMIT;
