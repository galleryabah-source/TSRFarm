\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO tsrfarm;

-- Synthetic fixture: signature shape is checked here; cryptographic admission
-- is deliberately the responsibility of the trusted release workflow.
INSERT INTO plant_analysis_engine_build_attestations (
 id,engine_version,source_commit_sha,source_tree_sha,build_artifact_sha256,
 dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,attestation_document,
 signature_algorithm,attestation_signature,signer_key_id,builder_identity,workflow_run_uri,
 build_started_at,build_finished_at,admission_verified_by,admission_verification_method,admission_verified_at
) VALUES (
 'a2100000-0000-4000-8000-000000000001','a3-engine-test',
 repeat('a',40),repeat('b',40),repeat('c',64),repeat('d',64),repeat('e',64),repeat('f',64),
 jsonb_build_object(
  'engineVersion','a3-engine-test','sourceCommitSha',repeat('a',40),'sourceTreeSha',repeat('b',40),
  'buildArtifactSha256',repeat('c',64),'dependencyLockSha256',repeat('d',64),
  'runtimeContractSha256',repeat('e',64),'attestationSha256',repeat('f',64),
  'workflowRunUri','https://github.com/galleryabah-source/TSRFarm/actions/runs/123456',
  'signerKeyId','test-key'
 ),
 'ed25519',repeat('A',88),'test-key','github-actions://test-workflow',
 'https://github.com/galleryabah-source/TSRFarm/actions/runs/123456',
 TIMESTAMPTZ '2026-12-29 00:00:00+00',TIMESTAMPTZ '2026-12-29 00:01:00+00',
 'test-admission-controller','github_actions_oidc_ed25519',TIMESTAMPTZ '2026-12-29 00:02:00+00'
);

DO $attestation_immutability$
BEGIN
  BEGIN
    UPDATE plant_analysis_engine_build_attestations SET engine_version='tampered'
    WHERE id='a2100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'attestation update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  BEGIN
    DELETE FROM plant_analysis_engine_build_attestations
    WHERE id='a2100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'attestation delete unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
END
$attestation_immutability$;

SET LOCAL ROLE app_runtime;
DO $runtime_visibility$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM published_plant_analysis_engine_build_attestations
  WHERE id='a2100000-0000-4000-8000-000000000001';
  IF n<>1 THEN RAISE EXCEPTION 'runtime must see admitted, non-revoked build'; END IF;
  BEGIN
    PERFORM 1 FROM plant_analysis_engine_build_attestations;
    RAISE EXCEPTION 'runtime unexpectedly read private attestation table';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO plant_analysis_engine_build_attestation_revocations(
      attestation_id,revoked_by,reason_code,rationale,revocation_document,revocation_sha256
    ) VALUES (
      'a2100000-0000-4000-8000-000000000001','runtime','superseded',
      'runtime must not revoke build attestations',
      '{}'::jsonb,repeat('1',64)
    );
    RAISE EXCEPTION 'runtime unexpectedly inserted revocation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$runtime_visibility$;
RESET ROLE;

SET LOCAL ROLE tsrfarm_release_operator;
INSERT INTO plant_analysis_engine_build_attestation_revocations(
 attestation_id,revoked_by,reason_code,rationale,revocation_document,revocation_sha256
) VALUES (
 'a2100000-0000-4000-8000-000000000001','test-release-operator','superseded',
 'Synthetic fixture revocation to verify published projection behavior.',
 jsonb_build_object('attestationId','a2100000-0000-4000-8000-000000000001',
  'revokedBy','test-release-operator','reasonCode','superseded','revocationSha256',repeat('1',64)),
 repeat('1',64)
);
RESET ROLE;

SET LOCAL ROLE app_runtime;
DO $revoked_visibility$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM published_plant_analysis_engine_build_attestations
  WHERE id='a2100000-0000-4000-8000-000000000001';
  IF n<>0 THEN RAISE EXCEPTION 'revoked build must disappear from runtime projection'; END IF;
END
$revoked_visibility$;
RESET ROLE;

ROLLBACK;
\echo 'Plant-analysis engine build attestation registry checks passed.'
