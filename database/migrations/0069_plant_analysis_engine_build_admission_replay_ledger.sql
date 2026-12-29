-- TSRFARM migration 0069: durable replay protection for signed engine build admission.
-- This ledger records only admission events after an independent service verifies OIDC,
-- OCI artifact metadata and Ed25519 signature. PostgreSQL enforces uniqueness/immutability.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='tsrfarm_release_admission') THEN
    CREATE ROLE tsrfarm_release_admission NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END
$roles$;

CREATE TABLE plant_analysis_engine_build_admission_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attestation_id uuid NOT NULL UNIQUE
    REFERENCES plant_analysis_engine_build_attestations(id) ON DELETE RESTRICT,
  oidc_issuer text NOT NULL CHECK (oidc_issuer='https://token.actions.githubusercontent.com'),
  oidc_jti text NOT NULL UNIQUE CHECK (length(btrim(oidc_jti)) BETWEEN 1 AND 256),
  repository_id text NOT NULL CHECK (repository_id ~ '^[0-9]+$'),
  workflow_run_id bigint NOT NULL CHECK (workflow_run_id>0),
  workflow_run_attempt integer NOT NULL CHECK (workflow_run_attempt>0),
  source_commit_sha char(40) NOT NULL CHECK (source_commit_sha ~ '^[0-9a-f]{40}$'),
  artifact_sha256 char(64) NOT NULL CHECK (artifact_sha256 ~ '^[0-9a-f]{64}$'),
  admitted_by text NOT NULL CHECK (length(btrim(admitted_by)) BETWEEN 1 AND 240),
  admission_policy_sha256 char(64) NOT NULL CHECK (admission_policy_sha256 ~ '^[0-9a-f]{64}$'),
  admitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (repository_id,workflow_run_id,workflow_run_attempt),
  CHECK (workflow_run_id::text <> ''),
  CHECK (source_commit_sha <> repeat('0',40)),
  CHECK (attestation_id IS NOT NULL)
);

CREATE INDEX idx_plant_analysis_build_admission_artifact
  ON plant_analysis_engine_build_admission_events(artifact_sha256,admitted_at DESC);

CREATE FUNCTION guard_plant_analysis_build_admission_event_immutable()
RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,tsrfarm,pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'engine build admission events are append-only'
    USING ERRCODE='55000';
END;
$$;

CREATE TRIGGER plant_analysis_engine_build_admission_event_immutable
  BEFORE UPDATE OR DELETE ON plant_analysis_engine_build_admission_events
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_build_admission_event_immutable();

REVOKE ALL ON plant_analysis_engine_build_admission_events FROM PUBLIC,anon,authenticated,service_role,app_runtime;
REVOKE ALL ON FUNCTION guard_plant_analysis_build_admission_event_immutable() FROM PUBLIC;

-- The admission principal is a NOLOGIN group role. A deployment-specific,
-- independently authenticated workload principal may be granted membership
-- after its identity and database authentication mechanism are approved.
GRANT USAGE ON SCHEMA tsrfarm TO tsrfarm_release_admission;
GRANT SELECT,INSERT ON plant_analysis_engine_build_attestations,
  plant_analysis_engine_build_attestation_revocations,
  plant_analysis_engine_build_admission_events TO tsrfarm_release_admission;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON
  plant_analysis_engine_build_attestations,
  plant_analysis_engine_build_attestation_revocations,
  plant_analysis_engine_build_admission_events FROM tsrfarm_release_admission;

COMMIT;
