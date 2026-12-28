-- TSRFARM migration 0054: immutable plant-analysis evidence snapshot registry.
-- Stores the bounded, server-assembled A1 differential input. No diagnosis is run here.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE plant_analysis_evidence_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  snapshot_kind text NOT NULL DEFAULT 'differential_input'
    CHECK (snapshot_kind='differential_input'),
  schema_version text NOT NULL
    CHECK (schema_version='plant-analysis-evidence-snapshot-v1'),
  assembler_version text NOT NULL
    CHECK (assembler_version='a1-differential-input-v1'),
  as_of_date date NOT NULL,
  client_mutation_id uuid NOT NULL,
  content_sha256 char(64) NOT NULL
    CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  snapshot_document jsonb NOT NULL
    CHECK (jsonb_typeof(snapshot_document)='object'
      AND octet_length(snapshot_document::text) <= 1048576),
  observation_count integer NOT NULL CHECK (observation_count BETWEEN 0 AND 250),
  metric_count integer NOT NULL CHECK (metric_count BETWEEN 0 AND 2000),
  plant_health_case_count integer NOT NULL CHECK (plant_health_case_count BETWEEN 0 AND 100),
  evidence_count integer NOT NULL CHECK (evidence_count BETWEEN 0 AND 2200),
  historical_stage_count integer NOT NULL CHECK (historical_stage_count BETWEEN 0 AND 50),
  captured_by_membership_id uuid NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,planting_cycle_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,captured_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_analysis_snapshots_cycle_time
  ON plant_analysis_evidence_snapshots(tenant_id,planting_cycle_id,captured_at DESC,id DESC);

ALTER TABLE plant_analysis_evidence_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_evidence_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_evidence_snapshots_tenant_scope
  ON plant_analysis_evidence_snapshots
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_evidence_snapshot_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'plant-analysis evidence snapshots are immutable'
      USING ERRCODE='55000';
  END IF;
  IF NEW.snapshot_document->>'schemaVersion' IS DISTINCT FROM NEW.schema_version
     OR NEW.snapshot_document->>'assemblerVersion' IS DISTINCT FROM NEW.assembler_version
     OR NEW.snapshot_document->>'tenantId' IS DISTINCT FROM NEW.tenant_id::text
     OR NEW.snapshot_document->>'cycleId' IS DISTINCT FROM NEW.planting_cycle_id::text
     OR NEW.snapshot_document->>'asOfDate' IS DISTINCT FROM NEW.as_of_date::text THEN
    RAISE EXCEPTION 'snapshot document identity does not match its registry columns'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_evidence_snapshot_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_evidence_snapshots
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_evidence_snapshot_immutability();

REVOKE ALL ON FUNCTION guard_plant_analysis_evidence_snapshot_immutability() FROM PUBLIC;

GRANT SELECT,INSERT ON plant_analysis_evidence_snapshots TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER
  ON plant_analysis_evidence_snapshots FROM app_runtime;
REVOKE ALL ON plant_analysis_evidence_snapshots
  FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
