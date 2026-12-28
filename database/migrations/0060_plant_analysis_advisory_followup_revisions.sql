-- TSRFARM migration 0060: immutable, append-only A7 evaluation revisions.
-- Corrections preserve the prior review and explicitly supersede its revision.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE plant_analysis_advisory_followup_evaluations
  ADD COLUMN revision_no integer NOT NULL DEFAULT 1 CHECK (revision_no>0),
  ADD COLUMN supersedes_evaluation_id uuid,
  ADD COLUMN revision_reason text
    CHECK (revision_reason IS NULL OR length(trim(revision_reason)) BETWEEN 10 AND 1000);

DO $drop_single_evaluation_unique$
DECLARE constraint_name text;
BEGIN
  SELECT c.conname INTO constraint_name
  FROM pg_constraint c
  WHERE c.conrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
    AND c.contype='u'
    AND (
      SELECT array_agg(a.attname::text ORDER BY a.attname::text)
      FROM unnest(c.conkey) key(attnum)
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=key.attnum
    )=ARRAY['advisory_id','followup_observation_id','tenant_id']::text[];
  IF constraint_name IS NULL THEN
    RAISE EXCEPTION 'A7 one-evaluation unique constraint not found; refusing unsafe revision migration';
  END IF;
  EXECUTE format('ALTER TABLE tsrfarm.plant_analysis_advisory_followup_evaluations DROP CONSTRAINT %I',constraint_name);
END;
$drop_single_evaluation_unique$;

ALTER TABLE plant_analysis_advisory_followup_evaluations
  ADD CONSTRAINT plant_analysis_advisory_followup_evaluations_revision_unique
  UNIQUE (tenant_id,advisory_id,followup_observation_id,revision_no);

ALTER TABLE plant_analysis_advisory_followup_evaluations
  ADD CONSTRAINT plant_analysis_advisory_followup_evaluations_revision_identity_unique
  UNIQUE (tenant_id,id,advisory_id,followup_observation_id);

ALTER TABLE plant_analysis_advisory_followup_evaluations
  ADD CONSTRAINT plant_analysis_advisory_followup_evaluations_supersedes_fk
  FOREIGN KEY (tenant_id,supersedes_evaluation_id,advisory_id,followup_observation_id)
  REFERENCES plant_analysis_advisory_followup_evaluations(tenant_id,id,advisory_id,followup_observation_id)
  ON DELETE RESTRICT;

CREATE INDEX idx_plant_analysis_advisory_followup_latest_revision
  ON plant_analysis_advisory_followup_evaluations(
    tenant_id,advisory_id,followup_observation_id,revision_no DESC,evaluated_at DESC,id DESC
  );

CREATE FUNCTION guard_plant_analysis_advisory_followup_evaluation_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  latest_record record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'A7 evaluation revisions are append-only'
      USING ERRCODE='55000';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    NEW.tenant_id::text||':'||NEW.advisory_id::text||':'||NEW.followup_observation_id::text,0
  ));

  SELECT id,revision_no INTO latest_record
  FROM plant_analysis_advisory_followup_evaluations
  WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
    AND followup_observation_id=NEW.followup_observation_id
  ORDER BY revision_no DESC
  LIMIT 1;

  IF latest_record.id IS NULL THEN
    IF NEW.revision_no<>1 OR NEW.supersedes_evaluation_id IS NOT NULL
       OR NEW.revision_reason IS NOT NULL THEN
      RAISE EXCEPTION 'Initial A7 evaluation must be revision 1 without a superseded revision'
        USING ERRCODE='23514';
    END IF;
  ELSE
    IF NEW.revision_no<>latest_record.revision_no+1
       OR NEW.supersedes_evaluation_id IS DISTINCT FROM latest_record.id
       OR NEW.revision_reason IS NULL THEN
      RAISE EXCEPTION 'A7 correction must supersede the latest revision with a reason and consecutive revision number'
        USING ERRCODE='23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_followup_evaluation_revision_guard
  BEFORE INSERT ON plant_analysis_advisory_followup_evaluations
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_followup_evaluation_revision();

REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_followup_evaluation_revision() FROM PUBLIC;

COMMIT;
