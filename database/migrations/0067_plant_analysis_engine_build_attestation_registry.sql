-- TSRFARM migration 0067: immutable, release-admitted plant-analysis engine build attestations.
-- Signature verification is performed by the trusted release admission workflow before insertion.
-- PostgreSQL stores the verified attestation and enforces immutability; it does not claim to verify Ed25519 itself.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='tsrfarm_release_operator') THEN
    CREATE ROLE tsrfarm_release_operator NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_plant_analysis_engine_build_reader') THEN
    CREATE ROLE app_plant_analysis_engine_build_reader NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END
$roles$;

CREATE TABLE plant_analysis_engine_build_attestations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  engine_version text NOT NULL CHECK (length(btrim(engine_version)) BETWEEN 1 AND 80),
  source_commit_sha char(40) NOT NULL CHECK (source_commit_sha ~ '^[0-9a-f]{40}$'),
  source_tree_sha char(40) NOT NULL CHECK (source_tree_sha ~ '^[0-9a-f]{40}$'),
  build_artifact_sha256 char(64) NOT NULL CHECK (build_artifact_sha256 ~ '^[0-9a-f]{64}$'),
  dependency_lock_sha256 char(64) NOT NULL CHECK (dependency_lock_sha256 ~ '^[0-9a-f]{64}$'),
  runtime_contract_sha256 char(64) NOT NULL CHECK (runtime_contract_sha256 ~ '^[0-9a-f]{64}$'),
  attestation_sha256 char(64) NOT NULL CHECK (attestation_sha256 ~ '^[0-9a-f]{64}$'),
  attestation_document jsonb NOT NULL CHECK (
    jsonb_typeof(attestation_document)='object'
    AND octet_length(attestation_document::text)<=65536
  ),
  signature_algorithm text NOT NULL CHECK (signature_algorithm='ed25519'),
  attestation_signature text NOT NULL CHECK (
    length(attestation_signature) BETWEEN 80 AND 256
    AND attestation_signature ~ '^[A-Za-z0-9+/]+={0,2}$'
  ),
  signer_key_id text NOT NULL CHECK (length(btrim(signer_key_id)) BETWEEN 1 AND 120),
  builder_identity text NOT NULL CHECK (length(btrim(builder_identity)) BETWEEN 1 AND 240),
  workflow_run_uri text NOT NULL CHECK (workflow_run_uri ~ '^https://github\.com/[^/]+/[^/]+/actions/runs/[0-9]+$'),
  build_started_at timestamptz NOT NULL,
  build_finished_at timestamptz NOT NULL CHECK (build_finished_at>=build_started_at),
  admission_verified_by text NOT NULL CHECK (length(btrim(admission_verified_by)) BETWEEN 1 AND 240),
  admission_verification_method text NOT NULL CHECK (admission_verification_method='github_actions_oidc_ed25519'),
  admission_verified_at timestamptz NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (engine_version,source_commit_sha,build_artifact_sha256),
  UNIQUE (id,engine_version),
  CHECK (attestation_document->>'engineVersion'=engine_version),
  CHECK (attestation_document->>'sourceCommitSha'=source_commit_sha),
  CHECK (attestation_document->>'sourceTreeSha'=source_tree_sha),
  CHECK (attestation_document->>'buildArtifactSha256'=build_artifact_sha256),
  CHECK (attestation_document->>'dependencyLockSha256'=dependency_lock_sha256),
  CHECK (attestation_document->>'runtimeContractSha256'=runtime_contract_sha256),
  CHECK (attestation_document->>'attestationSha256'=attestation_sha256),
  CHECK (attestation_document->>'workflowRunUri'=workflow_run_uri),
  CHECK (attestation_document->>'signerKeyId'=signer_key_id)
);

CREATE INDEX idx_plant_analysis_engine_build_attestations_lookup
  ON plant_analysis_engine_build_attestations(engine_version,source_commit_sha,registered_at DESC,id);

CREATE TABLE plant_analysis_engine_build_attestation_revocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attestation_id uuid NOT NULL UNIQUE
    REFERENCES plant_analysis_engine_build_attestations(id) ON DELETE RESTRICT,
  revoked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_by text NOT NULL CHECK (length(btrim(revoked_by)) BETWEEN 1 AND 240),
  reason_code text NOT NULL CHECK (reason_code IN (
    'signature_compromised','artifact_compromised','build_provenance_invalid',
    'dependency_vulnerability','superseded','administrative_withdrawal'
  )),
  rationale text NOT NULL CHECK (length(btrim(rationale)) BETWEEN 20 AND 2000),
  revocation_document jsonb NOT NULL CHECK (
    jsonb_typeof(revocation_document)='object'
    AND octet_length(revocation_document::text)<=16384
  ),
  revocation_sha256 char(64) NOT NULL CHECK (revocation_sha256 ~ '^[0-9a-f]{64}$'),
  UNIQUE (id,attestation_id),
  CHECK (revocation_document->>'attestationId'=attestation_id::text),
  CHECK (revocation_document->>'revokedBy'=revoked_by),
  CHECK (revocation_document->>'reasonCode'=reason_code),
  CHECK (revocation_document->>'revocationSha256'=revocation_sha256)
);

CREATE FUNCTION guard_plant_analysis_build_attestation_immutable()
RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,tsrfarm,pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'engine build attestations and revocations are append-only'
    USING ERRCODE='55000';
END;
$$;

CREATE TRIGGER plant_analysis_engine_build_attestation_immutable
  BEFORE UPDATE OR DELETE ON plant_analysis_engine_build_attestations
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_build_attestation_immutable();

CREATE TRIGGER plant_analysis_engine_build_attestation_revocation_immutable
  BEFORE UPDATE OR DELETE ON plant_analysis_engine_build_attestation_revocations
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_build_attestation_immutable();

CREATE VIEW published_plant_analysis_engine_build_attestations
WITH (security_barrier=true,security_invoker=false)
AS
SELECT a.id,a.engine_version,a.source_commit_sha,a.source_tree_sha,
  a.build_artifact_sha256,a.dependency_lock_sha256,a.runtime_contract_sha256,
  a.attestation_sha256,a.attestation_document,a.signature_algorithm,
  a.attestation_signature,a.signer_key_id,a.builder_identity,a.workflow_run_uri,
  a.build_started_at,a.build_finished_at,a.admission_verified_by,
  a.admission_verification_method,a.admission_verified_at,a.registered_at
FROM plant_analysis_engine_build_attestations a
WHERE NOT EXISTS (
  SELECT 1 FROM plant_analysis_engine_build_attestation_revocations r
  WHERE r.attestation_id=a.id
);

REVOKE ALL ON plant_analysis_engine_build_attestations,
  plant_analysis_engine_build_attestation_revocations FROM PUBLIC,anon,authenticated,service_role,app_runtime;
REVOKE ALL ON published_plant_analysis_engine_build_attestations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON published_plant_analysis_engine_build_attestations TO app_runtime;
GRANT SELECT,INSERT ON plant_analysis_engine_build_attestations,
  plant_analysis_engine_build_attestation_revocations TO tsrfarm_release_operator;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON
  plant_analysis_engine_build_attestations,
  plant_analysis_engine_build_attestation_revocations FROM tsrfarm_release_operator;
GRANT USAGE ON SCHEMA tsrfarm TO tsrfarm_release_operator;
GRANT USAGE ON SCHEMA tsrfarm TO app_plant_analysis_engine_build_reader;
GRANT SELECT ON plant_analysis_engine_build_attestations,
  plant_analysis_engine_build_attestation_revocations TO app_plant_analysis_engine_build_reader;
ALTER VIEW published_plant_analysis_engine_build_attestations
  OWNER TO app_plant_analysis_engine_build_reader;
REVOKE ALL ON FUNCTION guard_plant_analysis_build_attestation_immutable() FROM PUBLIC;

COMMIT;
