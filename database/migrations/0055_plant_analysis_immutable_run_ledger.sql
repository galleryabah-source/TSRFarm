-- TSRFARM migration 0055: immutable analysis run ledger bound to A1 snapshot hashes.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE plant_analysis_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  evidence_snapshot_id uuid NOT NULL,
  run_contract_version text NOT NULL
    CHECK (run_contract_version='plant-analysis-run-v1'),
  snapshot_schema_version text NOT NULL
    CHECK (snapshot_schema_version='plant-analysis-evidence-snapshot-v1'),
  snapshot_assembler_version text NOT NULL
    CHECK (snapshot_assembler_version='a1-differential-input-v1'),
  a2_contract_version text NOT NULL
    CHECK (a2_contract_version='a2-applicability-v1'),
  as_of_date date NOT NULL,
  engine_version text NOT NULL CHECK (length(btrim(engine_version)) BETWEEN 1 AND 80),
  analysis_status text NOT NULL CHECK (analysis_status IN (
    'differential_available','insufficient_evidence','conflicted','not_applicable','no_rules_available'
  )),
  client_mutation_id uuid NOT NULL,
  snapshot_sha256 char(64) NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  input_sha256 char(64) NOT NULL CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
  a2_result_sha256 char(64) NOT NULL CHECK (a2_result_sha256 ~ '^[0-9a-f]{64}$'),
  rule_set_manifest_sha256 char(64) NOT NULL CHECK (rule_set_manifest_sha256 ~ '^[0-9a-f]{64}$'),
  result_sha256 char(64) NOT NULL CHECK (result_sha256 ~ '^[0-9a-f]{64}$'),
  a2_result_document jsonb NOT NULL
    CHECK (jsonb_typeof(a2_result_document)='array'
      AND octet_length(a2_result_document::text)<=2097152),
  rule_set_manifest jsonb NOT NULL
    CHECK (jsonb_typeof(rule_set_manifest)='array'
      AND octet_length(rule_set_manifest::text)<=524288),
  result_document jsonb NOT NULL
    CHECK (jsonb_typeof(result_document)='object'
      AND octet_length(result_document::text)<=4194304),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,planting_cycle_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,evidence_snapshot_id)
    REFERENCES plant_analysis_evidence_snapshots(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_analysis_runs_cycle_time
  ON plant_analysis_runs(tenant_id,planting_cycle_id,created_at DESC,id DESC);
CREATE INDEX idx_plant_analysis_runs_snapshot
  ON plant_analysis_runs(tenant_id,evidence_snapshot_id,created_at DESC);

ALTER TABLE plant_analysis_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_runs_tenant_scope
  ON plant_analysis_runs
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_run_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  registered_snapshot_sha char(64);
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'plant-analysis runs are immutable'
      USING ERRCODE='55000';
  END IF;
  SELECT content_sha256 INTO registered_snapshot_sha
  FROM plant_analysis_evidence_snapshots
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.evidence_snapshot_id;
  IF registered_snapshot_sha IS NULL OR registered_snapshot_sha<>NEW.snapshot_sha256 THEN
    RAISE EXCEPTION 'analysis run snapshot hash does not match its immutable evidence snapshot'
      USING ERRCODE='23514';
  END IF;
  IF NEW.result_document->>'schemaVersion' IS DISTINCT FROM NEW.run_contract_version
     OR NEW.result_document->>'tenantId' IS DISTINCT FROM NEW.tenant_id::text
     OR NEW.result_document->>'cycleId' IS DISTINCT FROM NEW.planting_cycle_id::text
     OR NEW.result_document->>'snapshotId' IS DISTINCT FROM NEW.evidence_snapshot_id::text
     OR NEW.result_document->>'snapshotSha256' IS DISTINCT FROM NEW.snapshot_sha256
     OR NEW.result_document->>'snapshotSchemaVersion' IS DISTINCT FROM NEW.snapshot_schema_version
     OR NEW.result_document->>'snapshotAssemblerVersion' IS DISTINCT FROM NEW.snapshot_assembler_version
     OR NEW.result_document->>'a2ContractVersion' IS DISTINCT FROM NEW.a2_contract_version
     OR NEW.result_document->>'asOfDate' IS DISTINCT FROM NEW.as_of_date::text
     OR NEW.result_document->>'engineVersion' IS DISTINCT FROM NEW.engine_version
     OR NEW.result_document->>'analysisStatus' IS DISTINCT FROM NEW.analysis_status
     OR NEW.result_document->>'inputSha256' IS DISTINCT FROM NEW.input_sha256
     OR NEW.result_document->>'a2ResultSha256' IS DISTINCT FROM NEW.a2_result_sha256
     OR NEW.result_document->>'ruleSetManifestSha256' IS DISTINCT FROM NEW.rule_set_manifest_sha256
     OR NEW.result_document->>'resultSha256' IS DISTINCT FROM NEW.result_sha256 THEN
    RAISE EXCEPTION 'analysis run result identity does not match its ledger columns'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_run_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_runs
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_run_immutability();

REVOKE ALL ON FUNCTION guard_plant_analysis_run_immutability() FROM PUBLIC;
GRANT SELECT,INSERT ON plant_analysis_runs TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON plant_analysis_runs FROM app_runtime;
REVOKE ALL ON plant_analysis_runs FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
