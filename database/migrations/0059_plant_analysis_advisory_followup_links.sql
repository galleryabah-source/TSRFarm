-- TSRFARM migration 0059: idempotent A7 advisory-to-observation follow-up links.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE plant_analysis_advisory_followup_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  advisory_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  context_note text CHECK (context_note IS NULL OR length(context_note)<=1000),
  linked_by_membership_id uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  UNIQUE (tenant_id,advisory_id,observation_id),
  UNIQUE (tenant_id,planting_cycle_id,advisory_id,id),
  FOREIGN KEY (tenant_id,planting_cycle_id,advisory_id)
    REFERENCES plant_analysis_advisories(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,planting_cycle_id,advisory_id,observation_id)
    REFERENCES observations(tenant_id,planting_cycle_id,source_plant_analysis_advisory_id,id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,linked_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_analysis_advisory_followup_links_history
  ON plant_analysis_advisory_followup_links(tenant_id,advisory_id,linked_at DESC,id DESC);

ALTER TABLE plant_analysis_advisory_followup_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_advisory_followup_links FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_advisory_followup_links_tenant_scope
  ON plant_analysis_advisory_followup_links
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_advisory_followup_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  actor_record record;
  advisory_record record;
  observation_record record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'A7 follow-up links are append-only'
      USING ERRCODE='55000';
  END IF;

  SELECT role,status INTO actor_record
  FROM tenant_memberships
  WHERE tenant_id=NEW.tenant_id AND id=NEW.linked_by_membership_id;
  IF actor_record.status IS DISTINCT FROM 'active'
     OR actor_record.role NOT IN ('owner','admin','farm_manager','agronomist') THEN
    RAISE EXCEPTION 'A7 follow-up link requires an active authorized tenant member'
      USING ERRCODE='23514';
  END IF;

  SELECT created_at INTO advisory_record
  FROM plant_analysis_advisories
  WHERE tenant_id=NEW.tenant_id AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.advisory_id;

  SELECT observed_at,source_plant_analysis_advisory_id INTO observation_record
  FROM observations
  WHERE tenant_id=NEW.tenant_id AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.observation_id;

  IF advisory_record.created_at IS NULL OR observation_record.observed_at IS NULL
     OR observation_record.source_plant_analysis_advisory_id<>NEW.advisory_id
     OR observation_record.observed_at<=advisory_record.created_at THEN
    RAISE EXCEPTION 'A7 follow-up link must bind a post-advisory observation in the same tenant and cycle'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_followup_link_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_advisory_followup_links
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_followup_link();

ALTER TABLE plant_analysis_advisory_followup_evaluations
  ADD COLUMN followup_link_id uuid;

ALTER TABLE plant_analysis_advisory_followup_evaluations
  ADD CONSTRAINT plant_analysis_advisory_followup_evaluation_link_fk
  FOREIGN KEY (tenant_id,planting_cycle_id,advisory_id,followup_link_id)
  REFERENCES plant_analysis_advisory_followup_links(tenant_id,planting_cycle_id,advisory_id,id)
  ON DELETE RESTRICT;

CREATE FUNCTION guard_plant_analysis_advisory_followup_evaluation_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  link_record record;
BEGIN
  IF NEW.followup_link_id IS NULL THEN
    RAISE EXCEPTION 'A7 evaluation requires a canonical follow-up link'
      USING ERRCODE='23514';
  END IF;

  SELECT observation_id INTO link_record
  FROM plant_analysis_advisory_followup_links
  WHERE tenant_id=NEW.tenant_id AND planting_cycle_id=NEW.planting_cycle_id
    AND advisory_id=NEW.advisory_id AND id=NEW.followup_link_id;

  IF link_record.observation_id IS DISTINCT FROM NEW.followup_observation_id THEN
    RAISE EXCEPTION 'A7 evaluation follow-up link must match its canonical observation'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_followup_evaluation_link_guard
  BEFORE INSERT ON plant_analysis_advisory_followup_evaluations
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_followup_evaluation_link();

REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_followup_link() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_followup_evaluation_link() FROM PUBLIC;
GRANT UPDATE (source_plant_analysis_advisory_id) ON observations TO app_runtime;
GRANT SELECT,INSERT ON plant_analysis_advisory_followup_links TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER
  ON plant_analysis_advisory_followup_links FROM app_runtime;
REVOKE ALL ON plant_analysis_advisory_followup_links FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
