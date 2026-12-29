\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO tsrfarm;

INSERT INTO plant_analysis_engine_build_attestations (
 id,engine_version,source_commit_sha,source_tree_sha,build_artifact_sha256,
 dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,attestation_document,
 signature_algorithm,attestation_signature,signer_key_id,builder_identity,workflow_run_uri,
 build_started_at,build_finished_at,admission_verified_by,admission_verification_method,admission_verified_at
) VALUES (
 'a2190000-0000-4000-8000-000000000001','a3-engine-admission-test',
 repeat('a',40),repeat('b',40),repeat('c',64),repeat('d',64),repeat('e',64),repeat('f',64),
 jsonb_build_object(
  'engineVersion','a3-engine-admission-test','sourceCommitSha',repeat('a',40),
  'sourceTreeSha',repeat('b',40),'buildArtifactSha256',repeat('c',64),
  'dependencyLockSha256',repeat('d',64),'runtimeContractSha256',repeat('e',64),
  'attestationSha256',repeat('f',64),
  'workflowRunUri','https://github.com/galleryabah-source/TSRFarm/actions/runs/123456789',
  'signerKeyId','admission-test-key'
 ),
 'ed25519',repeat('A',88),'admission-test-key','github-actions://test-builder',
 'https://github.com/galleryabah-source/TSRFarm/actions/runs/123456789',
 TIMESTAMPTZ '2026-12-29 01:00:00+00',TIMESTAMPTZ '2026-12-29 01:01:00+00',
 'test-admission-controller','github_actions_oidc_ed25519',TIMESTAMPTZ '2026-12-29 01:02:00+00'
);


INSERT INTO plant_analysis_engine_build_attestations (
 id,engine_version,source_commit_sha,source_tree_sha,build_artifact_sha256,
 dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,attestation_document,
 signature_algorithm,attestation_signature,signer_key_id,builder_identity,workflow_run_uri,
 build_started_at,build_finished_at,admission_verified_by,admission_verification_method,admission_verified_at
)
SELECT
 'a2190000-0000-4000-8000-000000000002',engine_version||'-2',repeat('8',40),source_tree_sha,
 repeat('9',64),dependency_lock_sha256,runtime_contract_sha256,repeat('7',64),
 jsonb_set(jsonb_set(jsonb_set(jsonb_set(attestation_document,
  '{engineVersion}',to_jsonb(engine_version||'-2')),
  '{sourceCommitSha}',to_jsonb(repeat('8',40))),
  '{buildArtifactSha256}',to_jsonb(repeat('9',64))),
  '{attestationSha256}',to_jsonb(repeat('7',64))),
 signature_algorithm,attestation_signature,signer_key_id,builder_identity,workflow_run_uri,
 build_started_at,build_finished_at,admission_verified_by,admission_verification_method,admission_verified_at
FROM plant_analysis_engine_build_attestations
WHERE id='a2190000-0000-4000-8000-000000000001';

INSERT INTO plant_analysis_engine_build_attestations (
 id,engine_version,source_commit_sha,source_tree_sha,build_artifact_sha256,
 dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,attestation_document,
 signature_algorithm,attestation_signature,signer_key_id,builder_identity,workflow_run_uri,
 build_started_at,build_finished_at,admission_verified_by,admission_verification_method,admission_verified_at
)
SELECT
 'a2190000-0000-4000-8000-000000000003',engine_version||'-3',repeat('9',40),source_tree_sha,
 repeat('8',64),dependency_lock_sha256,runtime_contract_sha256,repeat('6',64),
 jsonb_set(jsonb_set(jsonb_set(jsonb_set(attestation_document,
  '{engineVersion}',to_jsonb(engine_version||'-3')),
  '{sourceCommitSha}',to_jsonb(repeat('9',40))),
  '{buildArtifactSha256}',to_jsonb(repeat('8',64))),
  '{attestationSha256}',to_jsonb(repeat('6',64))),
 signature_algorithm,attestation_signature,signer_key_id,builder_identity,workflow_run_uri,
 build_started_at,build_finished_at,admission_verified_by,admission_verification_method,admission_verified_at
FROM plant_analysis_engine_build_attestations
WHERE id='a2190000-0000-4000-8000-000000000001';

SET LOCAL ROLE tsrfarm_release_admission;
INSERT INTO plant_analysis_engine_build_admission_events (
 attestation_id,oidc_issuer,oidc_jti,repository_id,workflow_run_id,
 workflow_run_attempt,source_commit_sha,artifact_sha256,admitted_by,admission_policy_sha256
) VALUES (
 'a2190000-0000-4000-8000-000000000001',
 'https://token.actions.githubusercontent.com','synthetic-oidc-jti-001','1489413865',
 123456789,1,repeat('a',40),repeat('c',64),'test-admission-controller',repeat('1',64)
);

DO $replay_guards$
BEGIN
  BEGIN
    INSERT INTO plant_analysis_engine_build_admission_events (
      attestation_id,oidc_issuer,oidc_jti,repository_id,workflow_run_id,
      workflow_run_attempt,source_commit_sha,artifact_sha256,admitted_by,admission_policy_sha256
    ) VALUES (
      'a2190000-0000-4000-8000-000000000002',
      'https://token.actions.githubusercontent.com','synthetic-oidc-jti-001','1489413865',
      123456790,1,repeat('a',40),repeat('c',64),'test-admission-controller',repeat('1',64)
    );
    RAISE EXCEPTION 'duplicate OIDC jti unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO plant_analysis_engine_build_admission_events (
      attestation_id,oidc_issuer,oidc_jti,repository_id,workflow_run_id,
      workflow_run_attempt,source_commit_sha,artifact_sha256,admitted_by,admission_policy_sha256
    ) VALUES (
      'a2190000-0000-4000-8000-000000000003',
      'https://token.actions.githubusercontent.com','synthetic-oidc-jti-002','1489413865',
      123456789,1,repeat('a',40),repeat('c',64),'test-admission-controller',repeat('1',64)
    );
    RAISE EXCEPTION 'duplicate workflow run attempt unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO plant_analysis_engine_build_attestation_revocations(
      attestation_id,revoked_by,reason_code,rationale,revocation_document,revocation_sha256
    ) VALUES (
      'a2190000-0000-4000-8000-000000000001','admission-service','superseded',
      'Admission principal must not receive revocation authority.',
      '{}'::jsonb,repeat('2',64)
    );
    RAISE EXCEPTION 'admission principal unexpectedly received revocation authority';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE plant_analysis_engine_build_admission_events
      SET admitted_by='tampered'
      WHERE oidc_jti='synthetic-oidc-jti-001';
    RAISE EXCEPTION 'admission event update unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$replay_guards$;
RESET ROLE;

RESET ROLE;

DO $admission_event_immutability$
BEGIN
  BEGIN
    UPDATE plant_analysis_engine_build_admission_events
      SET admitted_by='tampered'
      WHERE oidc_jti='synthetic-oidc-jti-001';
    RAISE EXCEPTION 'admission event update unexpectedly succeeded for owner';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  BEGIN
    DELETE FROM plant_analysis_engine_build_admission_events
      WHERE oidc_jti='synthetic-oidc-jti-001';
    RAISE EXCEPTION 'admission event delete unexpectedly succeeded for owner';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
END
$admission_event_immutability$;

SET LOCAL ROLE app_runtime;
DO $runtime_isolation$
BEGIN
  BEGIN
    PERFORM 1 FROM plant_analysis_engine_build_admission_events;
    RAISE EXCEPTION 'runtime unexpectedly read private admission ledger';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO plant_analysis_engine_build_admission_events (
      attestation_id,oidc_issuer,oidc_jti,repository_id,workflow_run_id,
      workflow_run_attempt,source_commit_sha,artifact_sha256,admitted_by,admission_policy_sha256
    ) VALUES (
      'a2190000-0000-4000-8000-000000000001',
      'https://token.actions.githubusercontent.com','runtime-jti','1489413865',
      123456791,1,repeat('a',40),repeat('c',64),'app-runtime',repeat('1',64)
    );
    RAISE EXCEPTION 'runtime unexpectedly inserted admission event';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$runtime_isolation$;
RESET ROLE;

ROLLBACK;
\echo 'Plant-analysis engine build admission replay ledger checks passed.'
