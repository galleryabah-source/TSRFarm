-- TSRFARM migration 0058: immutable A7 advisory follow-up evidence and human evaluation ledger.
-- This records observed change only; it does not assert intervention causality or treatment efficacy.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE plant_analysis_advisories
  ADD CONSTRAINT plant_analysis_advisories_tenant_cycle_id_unique
  UNIQUE (tenant_id,planting_cycle_id,id);

ALTER TABLE plant_analysis_advisories
  ADD CONSTRAINT plant_analysis_advisories_tenant_cycle_run_unique
  UNIQUE (tenant_id,planting_cycle_id,id,analysis_run_id);

ALTER TABLE observations
  ADD COLUMN source_plant_analysis_advisory_id uuid;

ALTER TABLE observations
  ADD CONSTRAINT observations_source_advisory_same_cycle_fk
  FOREIGN KEY (tenant_id,planting_cycle_id,source_plant_analysis_advisory_id)
  REFERENCES plant_analysis_advisories(tenant_id,planting_cycle_id,id)
  ON DELETE RESTRICT;

ALTER TABLE observations
  ADD CONSTRAINT observations_advisory_followup_reference_unique
  UNIQUE (tenant_id,planting_cycle_id,source_plant_analysis_advisory_id,id);

CREATE INDEX idx_observations_source_advisory
  ON observations(tenant_id,planting_cycle_id,source_plant_analysis_advisory_id,observed_at DESC,id DESC)
  WHERE source_plant_analysis_advisory_id IS NOT NULL;

CREATE FUNCTION guard_observation_advisory_followup_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  advisory_created_at timestamptz;
BEGIN
  IF TG_OP='UPDATE' AND OLD.source_plant_analysis_advisory_id IS NOT NULL
     AND (NEW.source_plant_analysis_advisory_id IS DISTINCT FROM OLD.source_plant_analysis_advisory_id
       OR NEW.observed_at IS DISTINCT FROM OLD.observed_at) THEN
    RAISE EXCEPTION 'linked advisory follow-up provenance and observed_at are immutable'
      USING ERRCODE='55000';
  END IF;

  IF NEW.source_plant_analysis_advisory_id IS NOT NULL THEN
    SELECT created_at INTO advisory_created_at
    FROM plant_analysis_advisories
    WHERE tenant_id=NEW.tenant_id
      AND planting_cycle_id=NEW.planting_cycle_id
      AND id=NEW.source_plant_analysis_advisory_id;
    IF advisory_created_at IS NULL THEN
      RAISE EXCEPTION 'follow-up observation requires a same-tenant, same-cycle advisory'
        USING ERRCODE='23503';
    END IF;
    IF NEW.observed_at<=advisory_created_at THEN
      RAISE EXCEPTION 'follow-up observation must occur after advisory creation'
        USING ERRCODE='23514';
    END IF;
    IF NEW.observed_at>clock_timestamp()+interval '5 minutes' THEN
      RAISE EXCEPTION 'follow-up observation cannot be future-dated'
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER observations_advisory_followup_link_guard
  BEFORE INSERT OR UPDATE ON observations
  FOR EACH ROW EXECUTE FUNCTION guard_observation_advisory_followup_link();

CREATE TABLE plant_analysis_advisory_followup_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  advisory_id uuid NOT NULL,
  analysis_run_id uuid NOT NULL,
  baseline_observation_id uuid NOT NULL,
  followup_observation_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN (
    'improved','unchanged','worsened','mixed','inconclusive'
  )),
  summary text NOT NULL CHECK (length(trim(summary)) BETWEEN 3 AND 4000),
  uncertainty_notes text CHECK (uncertainty_notes IS NULL OR length(uncertainty_notes)<=2000),
  metric_comparisons jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(metric_comparisons)='array'
    AND jsonb_array_length(metric_comparisons)<=100
    AND octet_length(metric_comparisons::text)<=32768
  ),
  evaluated_by_membership_id uuid NOT NULL,
  evaluated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,advisory_id,followup_observation_id),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id,advisory_id,analysis_run_id)
    REFERENCES plant_analysis_advisories(tenant_id,planting_cycle_id,id,analysis_run_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,baseline_observation_id)
    REFERENCES observations(tenant_id,planting_cycle_id,id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,advisory_id,followup_observation_id)
    REFERENCES observations(tenant_id,planting_cycle_id,source_plant_analysis_advisory_id,id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,evaluated_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_analysis_advisory_followup_evaluations_history
  ON plant_analysis_advisory_followup_evaluations(
    tenant_id,planting_cycle_id,advisory_id,evaluated_at DESC,id DESC
  );

ALTER TABLE plant_analysis_advisory_followup_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_advisory_followup_evaluations FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_advisory_followup_evaluations_tenant_scope
  ON plant_analysis_advisory_followup_evaluations
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_advisory_followup_evaluation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  advisory_record record;
  run_record record;
  baseline_record record;
  followup_record record;
  reviewer_record record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'A7 follow-up evaluations are append-only'
      USING ERRCODE='55000';
  END IF;

  SELECT a.created_at,a.analysis_run_id,a.status,r.evidence_snapshot_id
    INTO advisory_record
  FROM plant_analysis_advisories a
  JOIN plant_analysis_runs r
    ON r.tenant_id=a.tenant_id AND r.planting_cycle_id=a.planting_cycle_id AND r.id=a.analysis_run_id
  WHERE a.tenant_id=NEW.tenant_id AND a.planting_cycle_id=NEW.planting_cycle_id
    AND a.id=NEW.advisory_id AND a.analysis_run_id=NEW.analysis_run_id;

  IF advisory_record.analysis_run_id IS NULL THEN
    RAISE EXCEPTION 'A7 evaluation must reference the exact advisory and analysis run'
      USING ERRCODE='23503';
  END IF;

  SELECT s.snapshot_document INTO run_record
  FROM plant_analysis_evidence_snapshots s
  WHERE s.tenant_id=NEW.tenant_id
    AND s.planting_cycle_id=NEW.planting_cycle_id
    AND s.id=advisory_record.evidence_snapshot_id;

  IF run_record.snapshot_document IS NULL OR NOT (
    run_record.snapshot_document->'observations'
      @> jsonb_build_array(jsonb_build_object('id',NEW.baseline_observation_id::text))
  ) THEN
    RAISE EXCEPTION 'A7 baseline must be present in the immutable A1 evidence snapshot'
      USING ERRCODE='23514';
  END IF;

  SELECT observed_at INTO baseline_record
  FROM observations
  WHERE tenant_id=NEW.tenant_id AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.baseline_observation_id;

  SELECT observed_at,source_plant_analysis_advisory_id INTO followup_record
  FROM observations
  WHERE tenant_id=NEW.tenant_id AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.followup_observation_id;

  IF baseline_record.observed_at IS NULL OR followup_record.observed_at IS NULL
     OR followup_record.source_plant_analysis_advisory_id<>NEW.advisory_id
     OR followup_record.observed_at<=advisory_record.created_at
     OR followup_record.observed_at<=baseline_record.observed_at THEN
    RAISE EXCEPTION 'A7 follow-up must be linked to this advisory and occur after the baseline and advisory'
      USING ERRCODE='23514';
  END IF;

  SELECT role,status INTO reviewer_record
  FROM tenant_memberships
  WHERE tenant_id=NEW.tenant_id AND id=NEW.evaluated_by_membership_id;

  IF reviewer_record.role IS DISTINCT FROM 'agronomist'
     OR reviewer_record.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'A7 evaluation requires an active agronomist reviewer'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_followup_evaluation_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_advisory_followup_evaluations
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_followup_evaluation();

REVOKE ALL ON FUNCTION guard_observation_advisory_followup_link() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_followup_evaluation() FROM PUBLIC;
GRANT SELECT,INSERT ON plant_analysis_advisory_followup_evaluations TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER
  ON plant_analysis_advisory_followup_evaluations FROM app_runtime;
REVOKE ALL ON plant_analysis_advisory_followup_evaluations FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
