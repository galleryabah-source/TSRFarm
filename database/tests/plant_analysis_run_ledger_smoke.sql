-- Behavioral checks for migration 0055; run as migration owner on disposable DB.
-- Keep this smoke in API, Database and disposable-staging migration sequences.
-- Run records pin snapshot, A2, rule-manifest and result hashes.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $run_ledger_catalog$
BEGIN
  IF to_regclass('tsrfarm.plant_analysis_runs') IS NULL THEN
    RAISE EXCEPTION 'Plant-analysis run ledger table is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='plant_analysis_runs'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'Analysis run ledger must enforce forced RLS';
  END IF;
  IF NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_runs','SELECT')
    OR NOT has_table_privilege('app_runtime','tsrfarm.plant_analysis_runs','INSERT')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_runs','UPDATE')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_runs','DELETE')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_runs','TRUNCATE')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_runs','REFERENCES')
    OR has_table_privilege('app_runtime','tsrfarm.plant_analysis_runs','TRIGGER') THEN
    RAISE EXCEPTION 'Analysis run ledger runtime privileges are not append-only';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='plant_analysis_run_immutable' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Analysis run immutability trigger is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='plant_analysis_run_engine_build_identity_guard' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Analysis run engine-build identity guard is missing';
  END IF;
  IF has_function_privilege('app_runtime','tsrfarm.guard_plant_analysis_run_engine_build_identity()','EXECUTE') THEN
    RAISE EXCEPTION 'Runtime must not execute the internal engine-build trigger function directly';
  END IF;
END;
$run_ledger_catalog$;

INSERT INTO tenants (id,name,slug) VALUES
 ('f1100000-0000-4000-8000-000000000001','Analysis Run Tenant A','analysis-run-a'),
 ('f1200000-0000-4000-8000-000000000001','Analysis Run Tenant B','analysis-run-b');
INSERT INTO app_users (id,auth_subject,email) VALUES
 ('f2100000-0000-4000-8000-000000000001','analysis-run-user-a','analysis-run-a@example.invalid'),
 ('f2200000-0000-4000-8000-000000000001','analysis-run-user-b','analysis-run-b@example.invalid');
INSERT INTO tenant_memberships (id,tenant_id,user_id,role,status) VALUES
 ('f3100000-0000-4000-8000-000000000001','f1100000-0000-4000-8000-000000000001','f2100000-0000-4000-8000-000000000001','owner','active'),
 ('f3200000-0000-4000-8000-000000000001','f1200000-0000-4000-8000-000000000001','f2200000-0000-4000-8000-000000000001','owner','active');
INSERT INTO farms (id,tenant_id,name)
VALUES ('f4100000-0000-4000-8000-000000000001','f1100000-0000-4000-8000-000000000001','Analysis Run Farm');
INSERT INTO plots (id,tenant_id,farm_id,name)
VALUES ('f5100000-0000-4000-8000-000000000001','f1100000-0000-4000-8000-000000000001','f4100000-0000-4000-8000-000000000001','Analysis Run Plot');
INSERT INTO crops (id,code,name)
VALUES ('f6100000-0000-4000-8000-000000000001','analysis-run-crop','Analysis Run Crop');
INSERT INTO planting_cycles (id,tenant_id,plot_id,crop_id,name,status,planted_on)
VALUES ('f7100000-0000-4000-8000-000000000001','f1100000-0000-4000-8000-000000000001','f5100000-0000-4000-8000-000000000001','f6100000-0000-4000-8000-000000000001','Analysis Run Cycle','active',DATE '2026-01-01');

INSERT INTO plant_analysis_evidence_snapshots (
 tenant_id,planting_cycle_id,as_of_date,client_mutation_id,content_sha256,
 snapshot_document,observation_count,metric_count,plant_health_case_count,
 evidence_count,historical_stage_count,captured_by_membership_id,schema_version,assembler_version
) VALUES (
 'f1100000-0000-4000-8000-000000000001','f7100000-0000-4000-8000-000000000001',
 DATE '2026-12-28','f8100000-0000-4000-8000-000000000001',repeat('a',64),
 jsonb_build_object('schemaVersion','plant-analysis-evidence-snapshot-v1',
  'assemblerVersion','a1-differential-input-v1',
  'tenantId','f1100000-0000-4000-8000-000000000001',
  'cycleId','f7100000-0000-4000-8000-000000000001','asOfDate','2026-12-28'),
 0,0,0,0,0,'f3100000-0000-4000-8000-000000000001',
 'plant-analysis-evidence-snapshot-v1','a1-differential-input-v1'
);

INSERT INTO plant_analysis_engine_build_attestations (
 id,engine_version,source_commit_sha,source_tree_sha,build_artifact_sha256,
 dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,attestation_document,
 signature_algorithm,attestation_signature,signer_key_id,builder_identity,workflow_run_uri,
 build_started_at,build_finished_at,admission_verified_by,admission_verification_method,admission_verified_at
) VALUES (
 'fa100000-0000-4000-8000-000000000001','a3-engine-v1',
 repeat('a',40),repeat('b',40),repeat('c',64),repeat('d',64),repeat('e',64),repeat('f',64),
 jsonb_build_object(
  'engineVersion','a3-engine-v1','sourceCommitSha',repeat('a',40),'sourceTreeSha',repeat('b',40),
  'buildArtifactSha256',repeat('c',64),'dependencyLockSha256',repeat('d',64),
  'runtimeContractSha256',repeat('e',64),'attestationSha256',repeat('f',64),
  'workflowRunUri','https://github.com/galleryabah-source/TSRFarm/actions/runs/12345',
  'signerKeyId','test-key'
 ),
 'ed25519',repeat('A',88),'test-key','github-actions://test-fixture',
 'https://github.com/galleryabah-source/TSRFarm/actions/runs/12345',
 TIMESTAMPTZ '2026-12-29 00:00:00+00',TIMESTAMPTZ '2026-12-29 00:01:00+00',
 'test-admission-controller','github_actions_oidc_ed25519',TIMESTAMPTZ '2026-12-29 00:02:00+00'
);

INSERT INTO plant_analysis_runs (
 tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
 snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,engine_version,engine_attestation_id,build_artifact_sha256,
 source_commit_sha,source_tree_sha,dependency_lock_sha256,runtime_contract_sha256,
 attestation_sha256,signer_key_id,analysis_status,client_mutation_id,snapshot_sha256,
 input_sha256,a2_result_sha256,rule_set_manifest_sha256,result_sha256,
 a2_result_document,rule_set_manifest,result_document,created_by_membership_id
) VALUES (
 'f1100000-0000-4000-8000-000000000001','f7100000-0000-4000-8000-000000000001',
 (SELECT id FROM plant_analysis_evidence_snapshots WHERE tenant_id='f1100000-0000-4000-8000-000000000001'),
 'plant-analysis-run-v1','plant-analysis-evidence-snapshot-v1','a1-differential-input-v1','a2-applicability-v1',
 DATE '2026-12-28','a3-engine-v1',
 'fa100000-0000-4000-8000-000000000001',repeat('c',64),repeat('a',40),repeat('b',40),
 repeat('d',64),repeat('e',64),repeat('f',64),'test-key',
 'no_rules_available','f9100000-0000-4000-8000-000000000001',repeat('a',64),repeat('b',64),
 repeat('c',64),repeat('d',64),repeat('e',64),
 jsonb_build_array(jsonb_build_object('historicalStageId',NULL,'applicability',jsonb_build_object('fingerprint',repeat('f',64)))),
 '[]'::jsonb,
 jsonb_build_object(
  'schemaVersion','plant-analysis-run-v1',
  'tenantId','f1100000-0000-4000-8000-000000000001',
  'cycleId','f7100000-0000-4000-8000-000000000001',
  'snapshotId',(SELECT id::text FROM plant_analysis_evidence_snapshots WHERE tenant_id='f1100000-0000-4000-8000-000000000001'),
  'snapshotSha256',repeat('a',64),
  'snapshotSchemaVersion','plant-analysis-evidence-snapshot-v1',
  'snapshotAssemblerVersion','a1-differential-input-v1',
  'a2ContractVersion','a2-applicability-v1','asOfDate','2026-12-28',
  'engineVersion','a3-engine-v1',
  'engineBuild',jsonb_build_object(
   'engineAttestationId','fa100000-0000-4000-8000-000000000001',
   'buildArtifactSha256',repeat('c',64),'sourceCommitSha',repeat('a',40),
   'sourceTreeSha',repeat('b',40),'dependencyLockSha256',repeat('d',64),
   'runtimeContractSha256',repeat('e',64),'attestationSha256',repeat('f',64),'signerKeyId','test-key'
  ),
  'analysisStatus','no_rules_available',
  'inputSha256',repeat('b',64),'a2ResultSha256',repeat('c',64),
  'ruleSetManifestSha256',repeat('d',64),'resultSha256',repeat('e',64)
 ),
 'f3100000-0000-4000-8000-000000000001'
);

DO $run_engine_build_identity$
BEGIN
  BEGIN
    INSERT INTO plant_analysis_runs (
      tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
      snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,
      engine_version,analysis_status,client_mutation_id,snapshot_sha256,input_sha256,
      a2_result_sha256,rule_set_manifest_sha256,result_sha256,a2_result_document,
      rule_set_manifest,result_document,created_by_membership_id
    ) SELECT tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
      snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,
      engine_version,analysis_status,'fa300000-0000-4000-8000-000000000001',
      snapshot_sha256,input_sha256,a2_result_sha256,rule_set_manifest_sha256,result_sha256,
      a2_result_document,rule_set_manifest,result_document,created_by_membership_id
      FROM plant_analysis_runs
      WHERE tenant_id='f1100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'new analysis run without build identity unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO plant_analysis_runs (
      tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
      snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,
      engine_version,engine_attestation_id,build_artifact_sha256,source_commit_sha,
      source_tree_sha,dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,
      signer_key_id,analysis_status,client_mutation_id,snapshot_sha256,input_sha256,
      a2_result_sha256,rule_set_manifest_sha256,result_sha256,a2_result_document,
      rule_set_manifest,result_document,created_by_membership_id
    ) SELECT tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
      snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,
      engine_version,engine_attestation_id,repeat('9',64),source_commit_sha,
      source_tree_sha,dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,
      signer_key_id,analysis_status,'fa400000-0000-4000-8000-000000000001',
      snapshot_sha256,input_sha256,a2_result_sha256,rule_set_manifest_sha256,result_sha256,
      a2_result_document,rule_set_manifest,
      jsonb_set(result_document,'{engineBuild,buildArtifactSha256}',to_jsonb(repeat('9',64))),
      created_by_membership_id
      FROM plant_analysis_runs
      WHERE tenant_id='f1100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'analysis run with mismatched build digest unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$run_engine_build_identity$;

DO $run_ledger_immutability$
BEGIN
  BEGIN
    UPDATE plant_analysis_runs SET analysis_status='conflicted'
    WHERE client_mutation_id='f9100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'Analysis run update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  BEGIN
    DELETE FROM plant_analysis_runs
    WHERE client_mutation_id='f9100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'Analysis run delete unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  BEGIN
    INSERT INTO plant_analysis_runs (
      tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
      snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,engine_version,
      analysis_status,client_mutation_id,snapshot_sha256,input_sha256,a2_result_sha256,
      rule_set_manifest_sha256,result_sha256,a2_result_document,rule_set_manifest,
      result_document,created_by_membership_id
    ) SELECT tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
      snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,engine_version,
      analysis_status,'fa300000-0000-4000-8000-000000000001',snapshot_sha256,input_sha256,
      a2_result_sha256,rule_set_manifest_sha256,result_sha256,a2_result_document,
      rule_set_manifest,result_document,created_by_membership_id
      FROM plant_analysis_runs
      WHERE tenant_id='f1100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'Run without admitted engine identity unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO plant_analysis_runs (
      tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
      snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,engine_version,engine_attestation_id,build_artifact_sha256,
 source_commit_sha,source_tree_sha,dependency_lock_sha256,runtime_contract_sha256,
 attestation_sha256,signer_key_id,analysis_status,client_mutation_id,snapshot_sha256,
      input_sha256,a2_result_sha256,rule_set_manifest_sha256,result_sha256,
      a2_result_document,rule_set_manifest,result_document,created_by_membership_id
    ) SELECT tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
      snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,engine_version,engine_attestation_id,build_artifact_sha256,
 source_commit_sha,source_tree_sha,dependency_lock_sha256,runtime_contract_sha256,
 attestation_sha256,signer_key_id,analysis_status,client_mutation_id,snapshot_sha256,
      input_sha256,a2_result_sha256,rule_set_manifest_sha256,result_sha256,
      a2_result_document,rule_set_manifest,result_document,created_by_membership_id
      FROM plant_analysis_runs
      WHERE tenant_id='f1100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'Duplicate analysis run idempotency key unexpectedly succeeded';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO plant_analysis_runs (
      tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
      snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,engine_version,
      engine_attestation_id,build_artifact_sha256,source_commit_sha,source_tree_sha,
      dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,signer_key_id,
      analysis_status,client_mutation_id,snapshot_sha256,input_sha256,a2_result_sha256,
      rule_set_manifest_sha256,result_sha256,a2_result_document,rule_set_manifest,
      result_document,created_by_membership_id
    ) SELECT 'f1200000-0000-4000-8000-000000000001',planting_cycle_id,evidence_snapshot_id,
      run_contract_version,snapshot_schema_version,snapshot_assembler_version,a2_contract_version,
      as_of_date,engine_version,engine_attestation_id,build_artifact_sha256,source_commit_sha,
      source_tree_sha,dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,signer_key_id,
      analysis_status,'fa200000-0000-4000-8000-000000000001',snapshot_sha256,input_sha256,
      a2_result_sha256,rule_set_manifest_sha256,result_sha256,a2_result_document,
      rule_set_manifest,result_document,'f3200000-0000-4000-8000-000000000001'
      FROM plant_analysis_runs
      WHERE tenant_id='f1100000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'Cross-tenant snapshot binding unexpectedly succeeded';
  EXCEPTION WHEN check_violation OR foreign_key_violation THEN NULL;
  END;
END;
$run_ledger_immutability$;

SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','f1100000-0000-4000-8000-000000000001',true);
DO $run_tenant_a$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM plant_analysis_runs;
  IF n<>1 THEN RAISE EXCEPTION 'Tenant A run visibility mismatch: %',n; END IF;
  INSERT INTO plant_analysis_runs (
    tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
    snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,engine_version,
    engine_attestation_id,build_artifact_sha256,source_commit_sha,source_tree_sha,
    dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,signer_key_id,
    analysis_status,client_mutation_id,snapshot_sha256,input_sha256,a2_result_sha256,
    rule_set_manifest_sha256,result_sha256,a2_result_document,rule_set_manifest,
    result_document,created_by_membership_id
  ) SELECT tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
    snapshot_schema_version,snapshot_assembler_version,a2_contract_version,as_of_date,engine_version,
    engine_attestation_id,build_artifact_sha256,source_commit_sha,source_tree_sha,
    dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,signer_key_id,
    analysis_status,'fb100000-0000-4000-8000-000000000001',snapshot_sha256,input_sha256,
    a2_result_sha256,rule_set_manifest_sha256,result_sha256,a2_result_document,
    rule_set_manifest,result_document,created_by_membership_id
    FROM plant_analysis_runs WHERE tenant_id='f1100000-0000-4000-8000-000000000001'
    LIMIT 1;
END;
$run_tenant_a$;
SELECT set_config('app.tenant_id','f1200000-0000-4000-8000-000000000001',true);
DO $run_tenant_b$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM plant_analysis_runs;
  IF n<>0 THEN RAISE EXCEPTION 'Tenant B must not see tenant A analysis runs'; END IF;
END;
$run_tenant_b$;
RESET ROLE;
ROLLBACK;

\echo 'Plant-analysis immutable run ledger checks passed.'
