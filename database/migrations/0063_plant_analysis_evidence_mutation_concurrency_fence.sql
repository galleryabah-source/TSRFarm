-- TSRFARM migration 0063: serialize metric evidence mutation against evaluation creation.
-- The API locks observation parent rows before assembling evidence. This trigger
-- takes the same locks before metric writes, closing the read/insert race.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE OR REPLACE FUNCTION guard_observation_metrics_after_plant_analysis_evaluation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  lock_target record;
BEGIN
  IF TG_OP='INSERT' THEN
    PERFORM 1 FROM observations
    WHERE tenant_id=NEW.tenant_id AND id=NEW.observation_id
    FOR UPDATE;

    IF EXISTS (
      SELECT 1 FROM plant_analysis_advisory_followup_evaluations e
      WHERE e.tenant_id=NEW.tenant_id
        AND (e.baseline_observation_id=NEW.observation_id
          OR e.followup_observation_id=NEW.observation_id)
    ) THEN
      RAISE EXCEPTION 'Observation metric evidence is immutable after plant-analysis evaluation'
        USING ERRCODE='55000';
    END IF;
    RETURN NEW;
  ELSIF TG_OP='DELETE' THEN
    PERFORM 1 FROM observations
    WHERE tenant_id=OLD.tenant_id AND id=OLD.observation_id
    FOR UPDATE;

    IF EXISTS (
      SELECT 1 FROM plant_analysis_advisory_followup_evaluations e
      WHERE e.tenant_id=OLD.tenant_id
        AND (e.baseline_observation_id=OLD.observation_id
          OR e.followup_observation_id=OLD.observation_id)
    ) THEN
      RAISE EXCEPTION 'Observation metric evidence is immutable after plant-analysis evaluation'
        USING ERRCODE='55000';
    END IF;
    RETURN OLD;
  ELSE
    -- A metric row may be reassigned to another observation. Lock both parent
    -- rows in stable order so concurrent reassignment cannot deadlock.
    FOR lock_target IN
      SELECT candidates.tenant_id,candidates.observation_id
      FROM (VALUES
        (OLD.tenant_id,OLD.observation_id),
        (NEW.tenant_id,NEW.observation_id)
      ) AS candidates(tenant_id,observation_id)
      GROUP BY candidates.tenant_id,candidates.observation_id
      ORDER BY candidates.tenant_id,candidates.observation_id
    LOOP
      PERFORM 1 FROM observations
      WHERE tenant_id=lock_target.tenant_id AND id=lock_target.observation_id
      FOR UPDATE;
    END LOOP;

    IF EXISTS (
      SELECT 1 FROM plant_analysis_advisory_followup_evaluations e
      WHERE (e.tenant_id=OLD.tenant_id
        AND (e.baseline_observation_id=OLD.observation_id
          OR e.followup_observation_id=OLD.observation_id))
        OR (e.tenant_id=NEW.tenant_id
        AND (e.baseline_observation_id=NEW.observation_id
          OR e.followup_observation_id=NEW.observation_id))
    ) THEN
      RAISE EXCEPTION 'Observation metric evidence is immutable after plant-analysis evaluation'
        USING ERRCODE='55000';
    END IF;
    RETURN NEW;
  END IF;
END;
$$;

COMMIT;
