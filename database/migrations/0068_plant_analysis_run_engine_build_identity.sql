-- TSRFARM migration 0068: bind every new analysis run to an admitted immutable engine artifact.
-- Historical rows remain readable with NULL artifact identity; no provenance is fabricated.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE plant_analysis_runs
  ADD COLUMN engine_attestation_id uuid
    REFERENCES plant_analysis_engine_build_attestations(id) ON DELETE RESTRICT,
  ADD COLUMN build_artifact_sha256 char(64),
  ADD COLUMN source_commit_sha char(40),
  ADD COLUMN source_tree_sha char(40),
  ADD COLUMN dependency_lock_sha256 char(64),
  ADD COLUMN runtime_contract_sha256 char(64),
  ADD COLUMN attestation_sha256 char(64),
  ADD COLUMN signer_key_id text;

ALTER TABLE plant_analysis_runs
  ADD CONSTRAINT plant_analysis_runs_build_identity_format_check CHECK (
    (build_artifact_sha256 IS NULL OR build_artifact_sha256 ~ '^[0-9a-f]{64}$')
    AND (source_commit_sha IS NULL OR source_commit_sha ~ '^[0-9a-f]{40}$')
    AND (source_tree_sha IS NULL OR source_tree_sha ~ '^[0-9a-f]{40}$')
    AND (dependency_lock_sha256 IS NULL OR dependency_lock_sha256 ~ '^[0-9a-f]{64}$')
    AND (runtime_contract_sha256 IS NULL OR runtime_contract_sha256 ~ '^[0-9a-f]{64}$')
    AND (attestation_sha256 IS NULL OR attestation_sha256 ~ '^[0-9a-f]{64}$')
    AND (signer_key_id IS NULL OR length(btrim(signer_key_id)) BETWEEN 1 AND 120)
  );

CREATE INDEX idx_plant_analysis_runs_engine_attestation
  ON plant_analysis_runs(engine_attestation_id,created_at DESC)
  WHERE engine_attestation_id IS NOT NULL;

CREATE FUNCTION guard_plant_analysis_run_engine_build_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path=pg_catalog,tsrfarm,pg_temp
AS $$
DECLARE
  admitted record;
  engine_build jsonb;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RETURN NEW;
  END IF;

  IF NEW.engine_attestation_id IS NULL
     OR NEW.build_artifact_sha256 IS NULL
     OR NEW.source_commit_sha IS NULL
     OR NEW.source_tree_sha IS NULL
     OR NEW.dependency_lock_sha256 IS NULL
     OR NEW.runtime_contract_sha256 IS NULL
     OR NEW.attestation_sha256 IS NULL
     OR NEW.signer_key_id IS NULL THEN
    RAISE EXCEPTION 'new plant-analysis runs require an admitted engine build identity'
      USING ERRCODE='23514';
  END IF;

  SELECT id,engine_version,source_commit_sha,source_tree_sha,
    build_artifact_sha256,dependency_lock_sha256,runtime_contract_sha256,
    attestation_sha256,signer_key_id
  INTO admitted
  FROM published_plant_analysis_engine_build_attestations
  WHERE id=NEW.engine_attestation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'plant-analysis engine attestation is not published or has been revoked'
      USING ERRCODE='23514';
  END IF;

  IF NEW.engine_version IS DISTINCT FROM admitted.engine_version
     OR NEW.source_commit_sha IS DISTINCT FROM admitted.source_commit_sha
     OR NEW.source_tree_sha IS DISTINCT FROM admitted.source_tree_sha
     OR NEW.build_artifact_sha256 IS DISTINCT FROM admitted.build_artifact_sha256
     OR NEW.dependency_lock_sha256 IS DISTINCT FROM admitted.dependency_lock_sha256
     OR NEW.runtime_contract_sha256 IS DISTINCT FROM admitted.runtime_contract_sha256
     OR NEW.attestation_sha256 IS DISTINCT FROM admitted.attestation_sha256
     OR NEW.signer_key_id IS DISTINCT FROM admitted.signer_key_id THEN
    RAISE EXCEPTION 'plant-analysis run engine identity differs from admitted attestation'
      USING ERRCODE='23514';
  END IF;

  engine_build := NEW.result_document->'engineBuild';
  IF jsonb_typeof(engine_build) IS DISTINCT FROM 'object'
     OR engine_build->>'engineAttestationId' IS DISTINCT FROM NEW.engine_attestation_id::text
     OR engine_build->>'buildArtifactSha256' IS DISTINCT FROM NEW.build_artifact_sha256
     OR engine_build->>'sourceCommitSha' IS DISTINCT FROM NEW.source_commit_sha
     OR engine_build->>'sourceTreeSha' IS DISTINCT FROM NEW.source_tree_sha
     OR engine_build->>'dependencyLockSha256' IS DISTINCT FROM NEW.dependency_lock_sha256
     OR engine_build->>'runtimeContractSha256' IS DISTINCT FROM NEW.runtime_contract_sha256
     OR engine_build->>'attestationSha256' IS DISTINCT FROM NEW.attestation_sha256
     OR engine_build->>'signerKeyId' IS DISTINCT FROM NEW.signer_key_id THEN
    RAISE EXCEPTION 'analysis result document engine identity differs from run ledger columns'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_run_engine_build_identity_guard
  BEFORE INSERT ON plant_analysis_runs
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_run_engine_build_identity();

REVOKE ALL ON FUNCTION guard_plant_analysis_run_engine_build_identity() FROM PUBLIC;

COMMIT;
