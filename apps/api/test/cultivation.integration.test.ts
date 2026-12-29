import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";

const databaseUrl = process.env.DATABASE_URL_RUNTIME;

test("cultivation lifecycle enforces crop ownership, transitions, observations and idempotent retries", {
  skip: !databaseUrl
}, async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  Object.assign(jwk, { kid: "tsrfarm-cultivation-ci", alg: "ES256", use: "sig" });
  const jwksServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => jwksServer.listen(0, "127.0.0.1", resolve));
  const address = jwksServer.address();
  assert.ok(address && typeof address === "object");
  const issuer = "https://issuer-one.example.test";
  const jwksUrl = `http://127.0.0.1:${address.port}/.well-known/jwks.json`;
  const previous = { issuer: process.env.AUTH_ISSUER, audience: process.env.AUTH_AUDIENCE, jwks: process.env.AUTH_JWKS_URL, mediaBucket: process.env.TSRFARM_MEDIA_BUCKET };
  process.env.AUTH_ISSUER = issuer;
  process.env.AUTH_AUDIENCE = "tsrfarm-api";
  process.env.AUTH_JWKS_URL = jwksUrl;
  process.env.TSRFARM_MEDIA_BUCKET = "tsrfarm-field-evidence";
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-owner")
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const viewerToken = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-viewer")
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const roleTokens = {
    owner: token,
    admin: await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
      .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-admin").setIssuedAt().setExpirationTime("5m").sign(privateKey),
    farm_manager: await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
      .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-farm-manager").setIssuedAt().setExpirationTime("5m").sign(privateKey),
    agronomist: await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
      .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-agronomist").setIssuedAt().setExpirationTime("5m").sign(privateKey),
    field_worker: await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
      .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-field-worker").setIssuedAt().setExpirationTime("5m").sign(privateKey),
    viewer: viewerToken
  } as const;
  const betaOwnerToken = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|beta-owner")
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const plotId = "10000000-0000-4000-8000-000000000033";
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const adminDatabaseUrl=process.env.DATABASE_URL;
  const adminPool=adminDatabaseUrl?new Pool({connectionString:adminDatabaseUrl,max:1}):null;
  assert.ok(adminPool, "Admin database connection is required for immutable build-attestation integration fixture");
  await adminPool.query(`
    INSERT INTO tsrfarm.plant_analysis_engine_build_attestations (
      id,engine_version,source_commit_sha,source_tree_sha,build_artifact_sha256,
      dependency_lock_sha256,runtime_contract_sha256,attestation_sha256,attestation_document,
      signature_algorithm,attestation_signature,signer_key_id,builder_identity,workflow_run_uri,
      build_started_at,build_finished_at,admission_verified_by,admission_verification_method,admission_verified_at
    ) VALUES (
      '00000000-0000-4000-8000-000000000000','a3-engine-v1',
      repeat('0',40),repeat('0',40),repeat('0',64),repeat('0',64),repeat('0',64),repeat('0',64),
      jsonb_build_object(
        'engineVersion','a3-engine-v1','sourceCommitSha',repeat('0',40),
        'sourceTreeSha',repeat('0',40),'buildArtifactSha256',repeat('0',64),
        'dependencyLockSha256',repeat('0',64),'runtimeContractSha256',repeat('0',64),
        'attestationSha256',repeat('0',64),
        'workflowRunUri','https://github.com/galleryabah-source/TSRFarm/actions/runs/12345',
        'signerKeyId','test-only'
      ),
      'ed25519',repeat('A',88),'test-only','github-actions://test-fixture',
      'https://github.com/galleryabah-source/TSRFarm/actions/runs/12345',
      TIMESTAMPTZ '2026-12-29 00:00:00+00',TIMESTAMPTZ '2026-12-29 00:01:00+00',
      'test-fixture','github_actions_oidc_ed25519',TIMESTAMPTZ '2026-12-29 00:02:00+00'
    )
    ON CONFLICT (id) DO NOTHING
  `);
  const tenantQuery = async (sql: string, values: unknown[] = []) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      const result = await client.query(sql, values);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
  const testAdmissionGate = {
    status: () => ({ status: "verified" as const, attestationId: "00000000-0000-4000-8000-000000000000", buildArtifactSha256: "0".repeat(64), signerKeyId: "test-only" }),
    checkForNewRun: async () => ({
      allowed: true as const,
      attestationId: "00000000-0000-4000-8000-000000000000",
      buildArtifactSha256: "0".repeat(64),
      sourceCommitSha: "0".repeat(40),
      sourceTreeSha: "0".repeat(40),
      dependencyLockSha256: "0".repeat(64),
      runtimeContractSha256: "0".repeat(64),
      attestationSha256: "0".repeat(64),
      signerKeyId: "test-only"
    })
  };
  const app = buildApp(pool, testAdmissionGate);
  let outcomeEvaluationApp: ReturnType<typeof buildApp> | undefined;
  const headers = { authorization: `Bearer ${token}` };
  try {
    const created = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`, headers,
      payload: { cropId: (await pool.query("SELECT id FROM crops WHERE code='rice'")).rows[0].id, name: "CI Rice Cycle", plantedOn: "2026-12-01" }
    });
    assert.equal(created.statusCode, 201);
    const cycleId = created.json().data.id as string;

    // Create a real Beta-tenant cycle, then probe every cycle-scoped route
    // through Alpha credentials. Tenant membership alone must not expose
    // another tenant's cycle, even when the caller guesses its UUID.
    const betaTenantId = "20000000-0000-4000-8000-000000000002";
    const betaPlotId = "20000000-0000-4000-8000-000000000033";
    const cropId = (await pool.query("SELECT id FROM crops WHERE code='rice'")).rows[0].id as string;
    const betaCycleResponse = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/plots/${betaPlotId}/planting-cycles`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: { cropId, name: "CI Beta Private Cycle", plantedOn: "2026-12-02" }
    });
    assert.equal(betaCycleResponse.statusCode, 201);
    const betaCycleId = betaCycleResponse.json().data.id as string;

    const crossTenantEvidenceSnapshot = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/evidence-snapshot`,
      headers
    });
    assert.equal(crossTenantEvidenceSnapshot.statusCode, 404,
      "Alpha credentials must not read Beta plant-analysis evidence snapshot");

    const crossTenantKnowledgeMatches = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/knowledge-matches?asOfDate=2026-12-28`,
      headers
    });
    assert.equal(crossTenantKnowledgeMatches.statusCode, 404,
      "Alpha credentials must not read Beta plant-analysis knowledge matches");

    const crossTenantDifferential = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/differential?asOfDate=2026-12-28`,
      headers
    });
    assert.equal(crossTenantDifferential.statusCode, 404,
      "Alpha credentials must not read Beta plant-analysis differential evidence");

    const noRuleDifferential = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/differential?asOfDate=2026-12-28`,
      headers
    });
    assert.equal(noRuleDifferential.statusCode, 200);
    assert.equal(noRuleDifferential.json().data.contractVersion, "a3-readonly-v1");
    assert.equal(noRuleDifferential.json().data.provenance.evidenceSnapshot.persistence,
      "request_time_fingerprint_not_persisted");
    assert.equal(noRuleDifferential.json().data.analysisStatus, "no_rules_available");
    assert.match(noRuleDifferential.json().data.provenance.evidenceSnapshot.fingerprint, /^[0-9a-f]{64}$/);
    assert.match(noRuleDifferential.json().data.provenance.evaluationFingerprint, /^[0-9a-f]{64}$/);

    const snapshotRegistryApp = buildApp(pool, testAdmissionGate);
    try {
    const capturedSnapshot = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots`,
      headers,
      payload: {
        clientMutationId: "e5000000-0000-4000-8000-000000000001",
        asOfDate: "2026-12-28"
      }
    });
    assert.equal(capturedSnapshot.statusCode, 201);
    assert.equal(capturedSnapshot.json().data.replayed, false);
    assert.equal(capturedSnapshot.json().data.schemaVersion, "plant-analysis-evidence-snapshot-v1");
    assert.equal(capturedSnapshot.json().data.assemblerVersion, "a1-differential-input-v1");
    assert.match(capturedSnapshot.json().data.contentSha256, /^[0-9a-f]{64}$/);
    const snapshotId = capturedSnapshot.json().data.id as string;

    const snapshotDetail = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots/${snapshotId}`,
      headers
    });
    assert.equal(snapshotDetail.statusCode, 200);
    assert.equal(snapshotDetail.json().data.contentSha256, capturedSnapshot.json().data.contentSha256);
    assert.equal(snapshotDetail.json().data.document.cycleId, cycleId);
    assert.equal(snapshotDetail.json().data.document.asOfDate, "2026-12-28");

    const snapshotReplay = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots`,
      headers,
      payload: {
        clientMutationId: "e5000000-0000-4000-8000-000000000001",
        asOfDate: "2026-12-28"
      }
    });
    assert.equal(snapshotReplay.statusCode, 200);
    assert.equal(snapshotReplay.json().data.replayed, true);
    assert.equal(snapshotReplay.json().data.id, snapshotId);

    const snapshotIdempotencyConflict = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots`,
      headers,
      payload: {
        clientMutationId: "e5000000-0000-4000-8000-000000000001",
        asOfDate: "2026-12-27"
      }
    });
    assert.equal(snapshotIdempotencyConflict.statusCode, 409);

    const crossTenantSnapshotDetail = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/evidence-snapshots/${snapshotId}`,
      headers
    });
    assert.equal(crossTenantSnapshotDetail.statusCode, 404);

    const blockedAdmissionApp = buildApp(pool, {
      status: () => ({ status: "blocked", reasonCode: "ATTESTATION_NOT_FOUND" }),
      checkForNewRun: async () => ({ allowed: false, reasonCode: "ENGINE_BUILD_NOT_ATTESTED" })
    });
    const blockedRun = await blockedAdmissionApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots/${snapshotId}/runs`,
      headers,
      payload: { clientMutationId: "f5000000-0000-4000-8000-000000000002" }
    });
    assert.equal(blockedRun.statusCode, 503);
    assert.equal(blockedRun.json().error.code, "ENGINE_BUILD_NOT_ATTESTED");
    const blockedRunCount = await adminPool.query(
      "SELECT count(*)::int AS count FROM tsrfarm.plant_analysis_runs WHERE client_mutation_id=$1",
      ["f5000000-0000-4000-8000-000000000002"]
    );
    assert.equal(blockedRunCount.rows[0].count, 0, "failed engine admission must not persist an analysis run");
    await blockedAdmissionApp.close();

    const analysisRun = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots/${snapshotId}/runs`,
      headers,
      payload: { clientMutationId: "f5000000-0000-4000-8000-000000000001" }
    });
    assert.equal(analysisRun.statusCode, 201);
    assert.equal(analysisRun.json().data.replayed, false);
    assert.equal(analysisRun.json().data.analysisStatus, "no_rules_available");
    assert.equal(analysisRun.json().data.snapshotId, snapshotId);
    assert.equal(analysisRun.json().data.snapshotSha256, capturedSnapshot.json().data.contentSha256);
    assert.match(analysisRun.json().data.inputSha256, /^[0-9a-f]{64}$/);
    assert.match(analysisRun.json().data.a2ResultSha256, /^[0-9a-f]{64}$/);
    assert.match(analysisRun.json().data.resultSha256, /^[0-9a-f]{64}$/);
    assert.equal(analysisRun.json().data.result.evidenceValidation.contractVersion,"a5-evidence-validation-v1");
    assert.equal(analysisRun.json().data.result.evidenceValidation.valid,true);
    assert.equal(analysisRun.json().data.result.evidenceValidation.issues.length,0);
    const analysisRunId = analysisRun.json().data.id as string;

    const analysisRunDetail = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots/${snapshotId}/runs/${analysisRunId}`,
      headers
    });
    assert.equal(analysisRunDetail.statusCode, 200);
    assert.equal(analysisRunDetail.json().data.reviewEligibility.canReview, false);
    assert.equal(analysisRunDetail.json().data.reviewEligibility.reason, "AGRONOMIST_ROLE_REQUIRED");
    const agronomistRunDetail = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots/${snapshotId}/runs/${analysisRunId}`,
      headers: { authorization: `Bearer ${roleTokens.agronomist}` }
    });
    assert.equal(agronomistRunDetail.statusCode, 200);
    assert.equal(agronomistRunDetail.json().data.reviewEligibility.canReview, true);
    assert.equal(analysisRunDetail.json().data.result.resultSha256, analysisRun.json().data.result.resultSha256);
    assert.equal(analysisRunDetail.json().data.result.snapshotSha256, capturedSnapshot.json().data.contentSha256);

    const reviewPayload = {
      clientMutationId: "f6000000-0000-4000-8000-000000000001",
      decision: "more_evidence_required",
      rationale: "Bukti yang tersedia belum cukup untuk menyimpulkan kondisi tanaman. Diperlukan observasi tambahan dan verifikasi lapangan.",
      candidateCodes: [],
      evidenceIds: []
    };
    const agronomistReview = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/reviews`,
      headers: { authorization: `Bearer ${roleTokens.agronomist}` },
      payload: reviewPayload
    });
    assert.equal(agronomistReview.statusCode, 201);
    assert.equal(agronomistReview.json().data.decision, "more_evidence_required");
    assert.equal(agronomistReview.json().data.replayed, false);
    assert.match(agronomistReview.json().data.reviewSha256, /^[0-9a-f]{64}$/);

    const agronomistReviewReplay = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/reviews`,
      headers: { authorization: `Bearer ${roleTokens.agronomist}` },
      payload: reviewPayload
    });
    assert.equal(agronomistReviewReplay.statusCode, 200);
    assert.equal(agronomistReviewReplay.json().data.replayed, true);
    assert.equal(agronomistReviewReplay.json().data.id, agronomistReview.json().data.id);

    const ownerCannotReview = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/reviews`,
      headers,
      payload: { ...reviewPayload, clientMutationId: "f6000000-0000-4000-8000-000000000002" }
    });
    assert.equal(ownerCannotReview.statusCode, 403);

    const viewerCannotReview = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/reviews`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: { ...reviewPayload, clientMutationId: "f6000000-0000-4000-8000-000000000003" }
    });
    assert.equal(viewerCannotReview.statusCode, 403);

    const reviewHistory = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/reviews`,
      headers
    });
    assert.equal(reviewHistory.statusCode, 200);
    assert.equal(reviewHistory.json().data.length, 1);
    assert.equal(reviewHistory.json().data[0].reviewSha256, agronomistReview.json().data.reviewSha256);

    const reproducibilityManifestPath=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/reproducibility-manifest`;
    const reproducibilityManifest=await snapshotRegistryApp.inject({
      method:"GET",url:reproducibilityManifestPath,headers
    });
    assert.equal(reproducibilityManifest.statusCode,200);
    assert.equal(reproducibilityManifest.json().data.manifestVersion,"a20-plant-analysis-reproducibility-v1");
    assert.equal(reproducibilityManifest.json().data.integrity.status,"verified");
    assert.ok(reproducibilityManifest.json().data.integrity.checks.every(
      (check:{status:string})=>check.status==="pass"
    ));
    assert.equal(reproducibilityManifest.json().data.sourceArtifacts.humanReviews.length,1);
    assert.equal(reproducibilityManifest.json().data.sourceArtifacts.humanReviews[0].reviewSha256,
      agronomistReview.json().data.reviewSha256);
    assert.equal(reproducibilityManifest.json().data.completeness.complete,true);
    assert.equal(reproducibilityManifest.json().data.replayability.status,"build_identity_bound_replay_pending_artifact_retention");
    assert.equal(reproducibilityManifest.json().data.replayability.sourceCommitSha,"0".repeat(40));
    assert.equal(reproducibilityManifest.json().data.replayability.buildArtifactSha256,"0".repeat(64));
    assert.equal(reproducibilityManifest.json().data.sourceArtifacts.analysisRun.engineBuild.signerKeyId,"test-only");
    assert.match(reproducibilityManifest.json().data.manifestSha256,/^[0-9a-f]{64}$/);
    assert.equal(reproducibilityManifest.headers["cache-control"]?.includes("no-store"),true);
    const reproducibilityManifestReplay=await snapshotRegistryApp.inject({
      method:"GET",url:reproducibilityManifestPath,headers
    });
    assert.equal(reproducibilityManifestReplay.statusCode,200);
    assert.equal(reproducibilityManifestReplay.json().data.manifestSha256,
      reproducibilityManifest.json().data.manifestSha256);
    const reproducibilityManifestWrongCycle=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/runs/${analysisRunId}/reproducibility-manifest`,
      headers
    });
    assert.equal(reproducibilityManifestWrongCycle.statusCode,404);

    const advisoryPayload={
      clientMutationId:"f7000000-0000-4000-8000-000000000001",
      reviewId:agronomistReview.json().data.id,
      action:"request_expert_or_lab_review",
      candidateCodes:[],
      evidenceIds:[]
    };
    const deniedAdvisory=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{...advisoryPayload,clientMutationId:"f7000000-0000-4000-8000-000000000003",action:"explain_evidence"}
    });
    assert.equal(deniedAdvisory.statusCode,422);
    assert.equal(deniedAdvisory.json().error.code,"ADVISORY_POLICY_DENIED");

    const agronomistAdvisory=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:advisoryPayload
    });
    assert.equal(agronomistAdvisory.statusCode,201);
    assert.equal(agronomistAdvisory.json().data.riskClass,"R1");
    assert.equal(agronomistAdvisory.json().data.action,"request_expert_or_lab_review");
    assert.equal(agronomistAdvisory.json().data.status,"awaiting_acknowledgement");
    assert.match(agronomistAdvisory.json().data.advisorySha256,/^[0-9a-f]{64}$/);

    const freeTextInstructionIgnored=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{...advisoryPayload,instruction:"Gunakan pestisida dosis tertentu"}
    });
    assert.equal(freeTextInstructionIgnored.statusCode,200);
    assert.equal(freeTextInstructionIgnored.json().data.replayed,true);

    const advisoryReplay=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:advisoryPayload
    });
    assert.equal(advisoryReplay.statusCode,200);
    assert.equal(advisoryReplay.json().data.replayed,true);
    assert.equal(advisoryReplay.json().data.id,agronomistAdvisory.json().data.id);

    const ownerAcknowledgement=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories/${agronomistAdvisory.json().data.id}/acknowledge`,
      headers,
      payload:{clientMutationId:"f8000000-0000-4000-8000-000000000001"}
    });
    assert.equal(ownerAcknowledgement.statusCode,201);
    const acknowledgementReplay=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories/${agronomistAdvisory.json().data.id}/acknowledge`,
      headers,
      payload:{clientMutationId:"f8000000-0000-4000-8000-000000000001"}
    });
    assert.equal(acknowledgementReplay.statusCode,200);
    assert.equal(acknowledgementReplay.json().data.replayed,true);

    const advisoryHistory=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories`,
      headers
    });
    assert.equal(advisoryHistory.statusCode,200);
    assert.equal(advisoryHistory.json().data.length,1);
    assert.equal(advisoryHistory.json().data[0].status,"acknowledged");
    assert.equal(advisoryHistory.json().data[0].reviewSha256,agronomistReview.json().data.reviewSha256);
    assert.equal(advisoryHistory.json().data[0].events.length,2);

    const ownerCompletion=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories/${agronomistAdvisory.json().data.id}/complete`,
      headers,
      payload:{clientMutationId:"f9000000-0000-4000-8000-000000000001",rationale:"Permintaan pemeriksaan ahli telah diteruskan dan dicatat untuk tindak lanjut."}
    });
    assert.equal(ownerCompletion.statusCode,201);
    const completionReplay=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories/${agronomistAdvisory.json().data.id}/complete`,
      headers,
      payload:{clientMutationId:"f9000000-0000-4000-8000-000000000001",rationale:"Permintaan pemeriksaan ahli telah diteruskan dan dicatat untuk tindak lanjut."}
    });
    assert.equal(completionReplay.statusCode,200);
    assert.equal(completionReplay.json().data.replayed,true);

    const completionHistory=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories`,
      headers
    });
    assert.equal(completionHistory.json().data[0].status,"completed");
    assert.equal(completionHistory.json().data[0].events.length,3);

    const withdrawalAfterCompletion=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories/${agronomistAdvisory.json().data.id}/withdraw`,
      headers,
      payload:{clientMutationId:"fa000000-0000-4000-8000-000000000001",rationale:"Penarikan setelah penyelesaian tidak diperbolehkan karena status sudah terminal."}
    });
    assert.equal(withdrawalAfterCompletion.statusCode,409);

    const secondAdvisory=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{...advisoryPayload,clientMutationId:"f7000000-0000-4000-8000-000000000005"}
    });
    assert.equal(secondAdvisory.statusCode,201);
    const ownerWithdrawal=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories/${secondAdvisory.json().data.id}/withdraw`,
      headers,
      payload:{clientMutationId:"fa000000-0000-4000-8000-000000000002",rationale:"Permintaan pemeriksaan dibatalkan oleh pengelola tenant setelah koordinasi lapangan."}
    });
    assert.equal(ownerWithdrawal.statusCode,201);
    const withdrawalReplay=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories/${secondAdvisory.json().data.id}/withdraw`,
      headers,
      payload:{clientMutationId:"fa000000-0000-4000-8000-000000000002",rationale:"Permintaan pemeriksaan dibatalkan oleh pengelola tenant setelah koordinasi lapangan."}
    });
    assert.equal(withdrawalReplay.statusCode,200);
    assert.equal(withdrawalReplay.json().data.replayed,true);

    const viewerCannotComplete=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories/${agronomistAdvisory.json().data.id}/complete`,
      headers:{authorization:`Bearer ${viewerToken}`},
      payload:{clientMutationId:"f9000000-0000-4000-8000-000000000002",rationale:"Viewer tidak memiliki kewenangan menyelesaikan advisory."}
    });
    assert.equal(viewerCannotComplete.statusCode,403);

    const viewerCannotWithdraw=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories/${secondAdvisory.json().data.id}/withdraw`,
      headers:{authorization:`Bearer ${viewerToken}`},
      payload:{clientMutationId:"fa000000-0000-4000-8000-000000000003",rationale:"Viewer tidak memiliki kewenangan menarik advisory."}
    });
    assert.equal(viewerCannotWithdraw.statusCode,403);

    const finalAdvisoryHistory=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories`,
      headers
    });
    const withdrawnRecord=finalAdvisoryHistory.json().data.find((item:{id:string})=>item.id===secondAdvisory.json().data.id);
    assert.equal(withdrawnRecord.status,"withdrawn");
    assert.equal(withdrawnRecord.events.length,2);

    const viewerCannotCreateAdvisory=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories`,
      headers:{authorization:`Bearer ${viewerToken}`},
      payload:{...advisoryPayload,clientMutationId:"f7000000-0000-4000-8000-000000000002"}
    });
    assert.equal(viewerCannotCreateAdvisory.statusCode,403);

    const viewerCannotAcknowledge=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${analysisRunId}/advisories/${agronomistAdvisory.json().data.id}/acknowledge`,
      headers:{authorization:`Bearer ${viewerToken}`},
      payload:{clientMutationId:"f8000000-0000-4000-8000-000000000002"}
    });
    assert.equal(viewerCannotAcknowledge.statusCode,403);

    const crossTenantAdvisoryHistory=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/runs/${analysisRunId}/advisories`,
      headers
    });
    assert.equal(crossTenantAdvisoryHistory.statusCode,404);

    // A7 uses a separate cycle so its baseline is captured in A1 before the run.
    const a7CycleResponse=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,headers,
      payload:{cropId,name:"A7 Follow-up CI Cycle",plantedOn:"2026-12-01"}
    });
    assert.equal(a7CycleResponse.statusCode,201);
    const a7CycleId=a7CycleResponse.json().data.id as string;
    const a7CycleActivated=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/status`,
      headers,payload:{status:"active"}
    });
    assert.equal(a7CycleActivated.statusCode,200);
    const a7BaselineResponse=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/observations`,headers,
      payload:{clientMutationId:"a7000000-0000-4000-8000-000000000001",observedAt:"2026-12-20T03:00:00.000Z",
        summary:"Baseline field observation for A7 follow-up test",
        metrics:[{cropMetricId:"30000000-0000-4000-8000-000000000002",numericValue:18.5,unit:"cm"}]}
    });
    assert.equal(a7BaselineResponse.statusCode,201);
    const a7BaselineId=a7BaselineResponse.json().data.id as string;
    const a7Snapshot=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/evidence-snapshots`,headers,
      payload:{clientMutationId:"a7000000-0000-4000-8000-000000000002",asOfDate:"2026-12-21"}
    });
    assert.equal(a7Snapshot.statusCode,201);
    const a7Run=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/evidence-snapshots/${a7Snapshot.json().data.id}/runs`,headers,
      payload:{clientMutationId:"a7000000-0000-4000-8000-000000000003"}
    });
    assert.equal(a7Run.statusCode,201);
    const a7RunId=a7Run.json().data.id as string;
    const a7Review=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/reviews`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{clientMutationId:"a7000000-0000-4000-8000-000000000004",decision:"more_evidence_required",
        rationale:"Observasi tambahan diperlukan sebelum interpretasi kondisi tanaman dapat dipastikan.",
        candidateCodes:[],evidenceIds:[]}
    });
    assert.equal(a7Review.statusCode,201);
    const a7Advisory=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{clientMutationId:"a7000000-0000-4000-8000-000000000005",reviewId:a7Review.json().data.id,
        action:"request_expert_or_lab_review",candidateCodes:[],evidenceIds:[]}
    });
    assert.equal(a7Advisory.statusCode,201);
    const a7AdvisoryId=a7Advisory.json().data.id as string;
    const a7FollowupObservation=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/observations`,headers,
      payload:{clientMutationId:"a7000000-0000-4000-8000-000000000006",
        observedAt:new Date(Date.now()+1000).toISOString(),
        summary:"Follow-up field observation after advisory",
        metrics:[{cropMetricId:"30000000-0000-4000-8000-000000000002",numericValue:19.1,unit:"cm"}]}
    });
    assert.equal(a7FollowupObservation.statusCode,201);
    const a7FollowupObservationId=a7FollowupObservation.json().data.id as string;
    const a7LinkPayload={clientMutationId:"a7000000-0000-4000-8000-000000000007",
      observationId:a7FollowupObservationId,
      contextNote:"Follow-up observation collected after the advisory for descriptive comparison."};
    const a7Link=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followups`,
      headers,payload:a7LinkPayload
    });
    assert.equal(a7Link.statusCode,201);
    const a7LinkReplay=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followups`,
      headers,payload:a7LinkPayload
    });
    assert.equal(a7LinkReplay.statusCode,200);
    assert.equal(a7LinkReplay.json().data.replayed,true);
    const a7FollowupHistory=await snapshotRegistryApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followups`,headers
    });
    assert.equal(a7FollowupHistory.statusCode,200);
    assert.equal(a7FollowupHistory.json().data.length,1);
    assert.equal(a7FollowupHistory.json().data[0].observationId,a7FollowupObservationId);

    const a7EvaluationPayload={clientMutationId:"a7000000-0000-4000-8000-000000000008",
      followupLinkId:a7Link.json().data.id,baselineObservationId:a7BaselineId,outcome:"inconclusive",
      summary:"Perubahan nilai tercatat, tetapi bukti ini tidak cukup untuk menyimpulkan manfaat atau sebab perubahan.",
      uncertaintyNotes:"Satu metrik tidak cukup untuk atribusi kausal; diperlukan pengamatan lanjutan."};
    const a7Evaluation=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},payload:a7EvaluationPayload
    });
    assert.equal(a7Evaluation.statusCode,201);
    assert.equal(a7Evaluation.json().data.outcome,"inconclusive");
    const a8ComparableMetric=a7Evaluation.json().data.metricComparisons.find((item:{comparisonStatus:string;change:string})=>item.comparisonStatus==="comparable"&&item.change==="increased");
    assert.ok(a8ComparableMetric);
    assert.equal(a8ComparableMetric.interpretation,"observe_only");
    assert.ok(a8ComparableMetric.baselineMetricRecordId);
    assert.ok(a8ComparableMetric.followupMetricRecordId);
    assert.equal(a7Evaluation.json().data.evidenceSchemaVersion,"a9-evidence-provenance-v1");
    assert.match(a7Evaluation.json().data.evidenceHash,/^[0-9a-f]{64}$/);
    assert.equal(new Date(a7Evaluation.json().data.baselineObservedAt).toISOString(),"2026-12-20T03:00:00.000Z");
    assert.equal(new Date(a7Evaluation.json().data.followupObservedAt).toISOString(),
      new Date(a7FollowupObservation.json().data.observedAt).toISOString());

    const a14IntegrityVerification=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations/${a7Evaluation.json().data.id}/integrity`,
      headers
    });
    assert.equal(a14IntegrityVerification.statusCode,200);
    assert.equal(a14IntegrityVerification.json().data.status,"verified");
    assert.ok(a14IntegrityVerification.json().data.checks.every(
      (check:{status:string})=>check.status==="pass"
    ));

    const a14IntegrityWrongCycle=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations/${a7Evaluation.json().data.id}/integrity`,
      headers
    });
    assert.equal(a14IntegrityWrongCycle.statusCode,404);

    const a16IntegrityIndex=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/plant-analysis/integrity-monitoring?limit=25`,
      headers
    });
    assert.equal(a16IntegrityIndex.statusCode,200);
    assert.equal(a16IntegrityIndex.json().data.scope,"active_tenant");
    assert.equal(a16IntegrityIndex.json().data.verificationMode,"on_demand");
    assert.ok(a16IntegrityIndex.json().data.items.some(
      (item:{evaluationId:string})=>item.evaluationId===a7Evaluation.json().data.id
    ));
    assert.ok(a16IntegrityIndex.headers["cache-control"]?.includes("no-store"));

    const a17AuditPath=`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations/${a7Evaluation.json().data.id}/verification-audits`;
    const a17FirstAudit=await snapshotRegistryApp.inject({
      method:"POST",url:a17AuditPath,headers,
      payload:{clientMutationId:"a1700000-0000-4000-8000-000000000001"}
    });
    assert.equal(a17FirstAudit.statusCode,201);
    assert.equal(a17FirstAudit.json().data.verificationStatus,"verified");
    assert.equal(a17FirstAudit.json().data.verificationNo,1);
    assert.match(a17FirstAudit.json().data.auditHash,/^[0-9a-f]{64}$/);
    assert.equal(a17FirstAudit.json().data.previousAuditHash,null);

    const a17Replay=await snapshotRegistryApp.inject({
      method:"POST",url:a17AuditPath,headers,
      payload:{clientMutationId:"a1700000-0000-4000-8000-000000000001"}
    });
    assert.equal(a17Replay.statusCode,200);
    assert.equal(a17Replay.json().data.replayed,true);
    assert.equal(a17Replay.json().data.auditHash,a17FirstAudit.json().data.auditHash);

    const a17SecondAudit=await snapshotRegistryApp.inject({
      method:"POST",url:a17AuditPath,headers,
      payload:{clientMutationId:"a1700000-0000-4000-8000-000000000002"}
    });
    assert.equal(a17SecondAudit.statusCode,201);
    assert.equal(a17SecondAudit.json().data.verificationNo,2);
    assert.equal(a17SecondAudit.json().data.previousAuditHash,a17FirstAudit.json().data.auditHash);
    assert.notEqual(a17SecondAudit.json().data.auditHash,a17FirstAudit.json().data.auditHash);

    const a17AuditHistory=await snapshotRegistryApp.inject({
      method:"GET",url:a17AuditPath+"?limit=10",headers
    });
    assert.equal(a17AuditHistory.statusCode,200);
    assert.equal(a17AuditHistory.json().data.length,2);
    assert.equal(a17AuditHistory.json().data[0].verificationNo,2);
    assert.equal(a17AuditHistory.json().data[1].verificationNo,1);

    const a18ChainPath=a17AuditPath+"/integrity";
    const a18HealthyChain=await snapshotRegistryApp.inject({
      method:"GET",url:a18ChainPath,headers
    });
    assert.equal(a18HealthyChain.statusCode,200);
    assert.equal(a18HealthyChain.json().data.chainStatus,"intact");
    assert.equal(Number(a18HealthyChain.json().data.eventCount),2);
    assert.equal(Number(a18HealthyChain.json().data.validEventCount),2);
    assert.equal(Number(a18HealthyChain.json().data.anomalyCount),0);
    assert.deepEqual(a18HealthyChain.json().data.anomalies,[]);
    assert.equal(a18HealthyChain.headers["cache-control"]?.includes("no-store"),true);

    const a18WrongCycle=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations/${a7Evaluation.json().data.id}/verification-audits/integrity`,
      headers
    });
    assert.equal(a18WrongCycle.statusCode,404);

    assert.ok(adminPool,"A18 tamper-detection integration requires the isolated PostgreSQL admin URL");
    const a18TamperClient=await adminPool.connect();
    try{
      await a18TamperClient.query("BEGIN");
      await a18TamperClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      await a18TamperClient.query("SET LOCAL session_replication_role = 'replica'");

      await a18TamperClient.query("SAVEPOINT a18_payload_tamper");
      await a18TamperClient.query(
        `UPDATE plant_analysis_verification_audits
         SET verification_status='integrity_mismatch'
         WHERE tenant_id=$1 AND evaluation_id=$2 AND verification_no=2`,
        [tenantId,a7Evaluation.json().data.id]
      );
      const payloadTamper=await a18TamperClient.query(
        `SELECT chain_status AS "chainStatus",anomaly_count AS "anomalyCount",anomalies
         FROM plant_analysis_verification_audit_chain_integrity($1,$2)`,
        [tenantId,a7Evaluation.json().data.id]
      );
      assert.equal(payloadTamper.rows[0].chainStatus,"tampered");
      assert.equal(Number(payloadTamper.rows[0].anomalyCount),1);
      assert.equal(payloadTamper.rows[0].anomalies[0].auditHashMatches,false);
      await a18TamperClient.query("ROLLBACK TO SAVEPOINT a18_payload_tamper");

      await a18TamperClient.query("SAVEPOINT a18_link_tamper");
      await a18TamperClient.query(
        `UPDATE plant_analysis_verification_audits
         SET previous_audit_hash=repeat('0',64)
         WHERE tenant_id=$1 AND evaluation_id=$2 AND verification_no=2`,
        [tenantId,a7Evaluation.json().data.id]
      );
      const linkTamper=await a18TamperClient.query(
        `SELECT chain_status AS "chainStatus",anomaly_count AS "anomalyCount",anomalies
         FROM plant_analysis_verification_audit_chain_integrity($1,$2)`,
        [tenantId,a7Evaluation.json().data.id]
      );
      assert.equal(linkTamper.rows[0].chainStatus,"tampered");
      assert.equal(Number(linkTamper.rows[0].anomalyCount),1);
      assert.equal(linkTamper.rows[0].anomalies[0].previousHashMatches,false);
      await a18TamperClient.query("ROLLBACK TO SAVEPOINT a18_link_tamper");

      await a18TamperClient.query("SAVEPOINT a18_sequence_gap");
      await a18TamperClient.query(
        `UPDATE plant_analysis_verification_audits
         SET verification_no=3
         WHERE tenant_id=$1 AND evaluation_id=$2 AND verification_no=2`,
        [tenantId,a7Evaluation.json().data.id]
      );
      const sequenceGap=await a18TamperClient.query(
        `SELECT chain_status AS "chainStatus",anomaly_count AS "anomalyCount",anomalies
         FROM plant_analysis_verification_audit_chain_integrity($1,$2)`,
        [tenantId,a7Evaluation.json().data.id]
      );
      assert.equal(sequenceGap.rows[0].chainStatus,"tampered");
      assert.equal(Number(sequenceGap.rows[0].anomalyCount),1);
      assert.equal(sequenceGap.rows[0].anomalies[0].sequenceMatches,false);
      await a18TamperClient.query("ROLLBACK TO SAVEPOINT a18_sequence_gap");
      await a18TamperClient.query("COMMIT");
    }catch(error){
      await a18TamperClient.query("ROLLBACK").catch(()=>undefined);
      throw error;
    }finally{
      a18TamperClient.release();
    }

    const a17MutationConflict=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations/${a7Evaluation.json().data.id}/verification-audits`,
      headers,payload:{clientMutationId:"a1700000-0000-4000-8000-000000000001"}
    });
    assert.equal(a17MutationConflict.statusCode,409);
    assert.equal(a17MutationConflict.json().error.code,"A17_IDEMPOTENCY_CONFLICT");

    // A13 database authority: a forged SHA-256 value cannot be inserted even
    // when the caller copies an otherwise valid evaluation payload.
    const a13IntegrityClient=await pool.connect();
    try{
      await a13IntegrityClient.query("BEGIN");
      await a13IntegrityClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      await assert.rejects(
        a13IntegrityClient.query(
          `INSERT INTO plant_analysis_advisory_followup_evaluations(
            tenant_id,planting_cycle_id,advisory_id,analysis_run_id,baseline_observation_id,
            followup_observation_id,outcome,summary,uncertainty_notes,metric_comparisons,
            evaluated_by_membership_id,client_mutation_id,request_hash,followup_link_id,
            revision_no,supersedes_evaluation_id,revision_reason,baseline_observed_at,
            followup_observed_at,evidence_schema_version,evidence_hash
          )
          SELECT tenant_id,planting_cycle_id,advisory_id,analysis_run_id,baseline_observation_id,
            followup_observation_id,outcome,summary,uncertainty_notes,metric_comparisons,
            evaluated_by_membership_id,$2::uuid,repeat('a',64),followup_link_id,
            2,id,'A13 forged hash rejection test',baseline_observed_at,followup_observed_at,
            evidence_schema_version,repeat('0',64)
          FROM plant_analysis_advisory_followup_evaluations
          WHERE tenant_id=$1 AND id=$3`,
          [tenantId,"a1300000-0000-4000-8000-000000000001",a7Evaluation.json().data.id]
        ),
        (error:unknown)=>Boolean(error&&typeof error==="object"&&(error as {code?:string}).code==="23514")
      );
      await a13IntegrityClient.query("COMMIT");
    }catch(error){
      await a13IntegrityClient.query("ROLLBACK").catch(()=>undefined);
      throw error;
    }finally{
      a13IntegrityClient.release();
    }

    // Use the isolated migration-owner connection for adversarial UPDATE probes:
    // app_runtime intentionally lacks UPDATE on observation_metrics.
    const a13AdminPool=new Pool({connectionString:process.env.DATABASE_URL,max:1});
    const a13AdminClient=await a13AdminPool.connect();
    try{
      await a13AdminClient.query("BEGIN");
      await a13AdminClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      await a13AdminClient.query("SAVEPOINT mutate_evidence_metric");
      await assert.rejects(
        a13AdminClient.query(
          `UPDATE observation_metrics SET numeric_value=numeric_value+1
           WHERE tenant_id=$1 AND observation_id=$2 AND id=$3`,
          [tenantId,a7BaselineId,a8ComparableMetric.baselineMetricRecordId]
        ),
        (error:unknown)=>Boolean(error&&typeof error==="object"&&(error as {code?:string}).code==="55000")
      );
      await a13AdminClient.query("ROLLBACK TO SAVEPOINT mutate_evidence_metric");

      await a13AdminClient.query("SAVEPOINT mutate_evidence_timestamp");
      await assert.rejects(
        a13AdminClient.query(
          `UPDATE observations SET observed_at=observed_at+interval '1 second'
           WHERE tenant_id=$1 AND id=$2`,
          [tenantId,a7BaselineId]
        ),
        (error:unknown)=>Boolean(error&&typeof error==="object"&&(error as {code?:string}).code==="55000")
      );
      await a13AdminClient.query("ROLLBACK TO SAVEPOINT mutate_evidence_timestamp");
      await a13AdminClient.query("COMMIT");
    }catch(error){
      await a13AdminClient.query("ROLLBACK").catch(()=>undefined);
      throw error;
    }finally{
      a13AdminClient.release();
      await a13AdminPool.end();
    }

    // A15 race probe: a metric writer must wait for the observation parent
    // lock held by an evaluation transaction, then reject after that evaluation
    // commits. This proves the mutation trigger and API use the same lock fence.
    const a15Pool=new Pool({connectionString:process.env.DATABASE_URL,max:2});
    const a15EvaluationLocker=await a15Pool.connect();
    const a15MetricWriter=await a15Pool.connect();
    try{
      await a15EvaluationLocker.query("BEGIN");
      await a15EvaluationLocker.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      await a15EvaluationLocker.query(
        "SELECT id FROM observations WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
        [tenantId,a7BaselineId]
      );

      await a15MetricWriter.query("BEGIN");
      await a15MetricWriter.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const writerPid=(await a15MetricWriter.query<{pid:number}>("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const pendingMetricWrite=a15MetricWriter.query(
        `UPDATE observation_metrics SET numeric_value=numeric_value+1
         WHERE tenant_id=$1 AND observation_id=$2 AND id=$3`,
        [tenantId,a7BaselineId,a8ComparableMetric.baselineMetricRecordId]
      ).then(()=>null,(error:unknown)=>error);

      let waitingOnParentLock=false;
      for(let attempt=0;attempt<100;attempt++){
        const activity=await a15EvaluationLocker.query<{waitEventType:string|null}>(
          "SELECT wait_event_type AS \"waitEventType\" FROM pg_stat_activity WHERE pid=$1",
          [writerPid]
        );
        if(activity.rows[0]?.waitEventType==="Lock"){waitingOnParentLock=true;break;}
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.equal(waitingOnParentLock,true,"metric writer must block on the observation parent lock");

      await a15EvaluationLocker.query("COMMIT");
      const concurrentMutationError=await pendingMetricWrite;
      assert.equal((concurrentMutationError as {code?:string}|null)?.code,"55000");
      await a15MetricWriter.query("ROLLBACK");
    }catch(error){
      await a15EvaluationLocker.query("ROLLBACK").catch(()=>undefined);
      await a15MetricWriter.query("ROLLBACK").catch(()=>undefined);
      throw error;
    }finally{
      a15EvaluationLocker.release();
      a15MetricWriter.release();
      await a15Pool.end();
    }

    const a7EvaluationReplayEvidence=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},payload:a7EvaluationPayload
    });
    assert.equal(a7EvaluationReplayEvidence.json().data.evidenceHash,a7Evaluation.json().data.evidenceHash);
    const a8NoMetricFollowup=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/observations`,headers,
      payload:{clientMutationId:"a7000000-0000-4000-8000-000000000012",
        observedAt:new Date(Date.now()+2000).toISOString(),summary:"Follow-up with no quantitative metric"}
    });
    assert.equal(a8NoMetricFollowup.statusCode,201);
    const a8NoMetricLink=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followups`,
      headers,payload:{clientMutationId:"a7000000-0000-4000-8000-000000000013",observationId:a8NoMetricFollowup.json().data.id}
    });
    assert.equal(a8NoMetricLink.statusCode,201);
    const a8MissingFollowupEvaluation=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{clientMutationId:"a7000000-0000-4000-8000-000000000014",
        followupLinkId:a8NoMetricLink.json().data.id,baselineObservationId:a7BaselineId,
        outcome:"inconclusive",summary:"Tidak ada metrik kuantitatif pada observasi tindak lanjut."}
    });
    assert.equal(a8MissingFollowupEvaluation.statusCode,201);
    const a8MissingFollowupMetric=a8MissingFollowupEvaluation.json().data.metricComparisons.find(
      (item:{comparisonStatus:string})=>item.comparisonStatus==="missing_followup");
    assert.ok(a8MissingFollowupMetric);
    assert.equal(a8MissingFollowupMetric.change,"unknown");
    assert.equal(a8MissingFollowupMetric.delta,null);
    const a7EvaluationReplay=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},payload:a7EvaluationPayload
    });
    assert.equal(a7EvaluationReplay.statusCode,200);
    assert.equal(a7EvaluationReplay.json().replayed,true);
    const a8Correction=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{
        ...a7EvaluationPayload,
        clientMutationId:"a7000000-0000-4000-8000-000000000010",
        outcome:"mixed",
        summary:"Revisi setelah pemeriksaan bukti tambahan menunjukkan hasil campuran.",
        supersedesEvaluationId:a7Evaluation.json().data.id,
        revisionReason:"Koreksi setelah peninjauan ulang bukti dan konteks lapangan."
      }
    });
    assert.equal(a8Correction.statusCode,201);
    assert.equal(a8Correction.json().data.revisionNo,2);
    assert.equal(a8Correction.json().data.supersedesEvaluationId,a7Evaluation.json().data.id);
    assert.equal(a8Correction.json().data.evidenceHash,a7Evaluation.json().data.evidenceHash);
    assert.equal(a8Correction.json().data.evidenceSchemaVersion,"a9-evidence-provenance-v1");

    const a19RevisionTwoPath=`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations/${a8Correction.json().data.id}/verification-audits`;
    const a19RevisionTwoAudit=await snapshotRegistryApp.inject({
      method:"POST",url:a19RevisionTwoPath,headers,
      payload:{clientMutationId:"a1900000-0000-4000-8000-000000000001"}
    });
    assert.equal(a19RevisionTwoAudit.statusCode,201);
    assert.equal(a19RevisionTwoAudit.json().data.verificationNo,1);

    const a19ContinuityPath=a19RevisionTwoPath+"/revision-continuity";
    const a19Continuity=await snapshotRegistryApp.inject({
      method:"GET",url:a19ContinuityPath,headers
    });
    assert.equal(a19Continuity.statusCode,200);
    assert.equal(a19Continuity.json().data.continuityStatus,"intact");
    assert.equal(Number(a19Continuity.json().data.revisionCount),2);
    assert.equal(Number(a19Continuity.json().data.bridgeCount),1);
    assert.equal(Number(a19Continuity.json().data.anomalyCount),0);
    assert.deepEqual(a19Continuity.json().data.anomalies,[]);
    assert.equal(a19Continuity.headers["cache-control"]?.includes("no-store"),true);

    const a19WrongCycle=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations/${a8Correction.json().data.id}/verification-audits/revision-continuity`,
      headers
    });
    assert.equal(a19WrongCycle.statusCode,404);

    const a19TamperClient=await adminPool.connect();
    try{
      await a19TamperClient.query("BEGIN");
      await a19TamperClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      await a19TamperClient.query("SET LOCAL session_replication_role = 'replica'");
      await a19TamperClient.query("SAVEPOINT a19_bridge_hash_tamper");
      await a19TamperClient.query(
        `UPDATE plant_analysis_verification_revision_bridges
         SET bridge_hash=repeat('0',64)
         WHERE tenant_id=$1 AND current_evaluation_id=$2`,
        [tenantId,a8Correction.json().data.id]
      );
      const tamperedContinuity=await a19TamperClient.query(
        `SELECT continuity_status AS "continuityStatus",anomaly_count AS "anomalyCount"
         FROM plant_analysis_verification_revision_continuity($1,$2)`,
        [tenantId,a8Correction.json().data.id]
      );
      assert.equal(tamperedContinuity.rows[0].continuityStatus,"tampered");
      assert.equal(Number(tamperedContinuity.rows[0].anomalyCount),1);
      await a19TamperClient.query("ROLLBACK TO SAVEPOINT a19_bridge_hash_tamper");
      await a19TamperClient.query("COMMIT");
    }catch(error){
      await a19TamperClient.query("ROLLBACK").catch(()=>undefined);
      throw error;
    }finally{
      a19TamperClient.release();
    }


    // A12: two independent PostgreSQL connections race to supersede the same
    // latest revision. Exactly one may append revision 3; the loser must get a
    // deterministic 409 instead of a generic database 500.
    const concurrencyPool=new Pool({connectionString:databaseUrl,max:4});
    const concurrencyApp=buildApp(concurrencyPool, testAdmissionGate);
    try{
      const concurrentPayloads=[
        {
          ...a7EvaluationPayload,
          clientMutationId:"a1200000-0000-4000-8000-000000000001",
          outcome:"mixed" as const,
          summary:"Concurrent revision candidate A after agronomist review.",
          supersedesEvaluationId:a8Correction.json().data.id,
          revisionReason:"Concurrent correction serialized by the lifecycle lock."
        },
        {
          ...a7EvaluationPayload,
          clientMutationId:"a1200000-0000-4000-8000-000000000002",
          outcome:"unchanged" as const,
          summary:"Concurrent revision candidate B after agronomist review.",
          supersedesEvaluationId:a8Correction.json().data.id,
          revisionReason:"Concurrent correction serialized by the lifecycle lock."
        }
      ];
      const concurrentResults=await Promise.all(concurrentPayloads.map(payload=>concurrencyApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
        headers:{authorization:`Bearer ${roleTokens.agronomist}`},
        payload
      })));
      assert.deepEqual(concurrentResults.map(result=>result.statusCode).sort(),[201,409]);
      const conflict=concurrentResults.find(result=>result.statusCode===409);
      assert.equal(conflict?.json().error.code,"A8_REVISION_CHAIN_CONFLICT");
      const accepted=concurrentResults.find(result=>result.statusCode===201);
      assert.equal(accepted?.json().data.revisionNo,3);
      assert.equal(accepted?.json().data.supersedesEvaluationId,a8Correction.json().data.id);
    }finally{
      await concurrencyApp.close();
      await concurrencyPool.end();
    }

    const staleA8Correction=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{
        ...a7EvaluationPayload,
        clientMutationId:"a7000000-0000-4000-8000-000000000011",
        supersedesEvaluationId:a7Evaluation.json().data.id,
        revisionReason:"Attempt to supersede a non-latest revision."
      }
    });
    assert.equal(staleA8Correction.statusCode,409);

    const a7EvaluationHistory=await snapshotRegistryApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,headers
    });
    assert.equal(a7EvaluationHistory.statusCode,200);
    assert.equal(a7EvaluationHistory.json().data.length,4);

    // A11 adversarial route binding: same-tenant but wrong cycle/run/advisory
    // combinations must not resolve another lifecycle's resources.
    const wrongCycleFollowupLink=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followups`,
      headers,
      payload:{clientMutationId:"a1100000-0000-4000-8000-000000000001",observationId:a7FollowupObservationId}
    });
    assert.equal(wrongCycleFollowupLink.statusCode,404);

    const wrongRunFollowupLink=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${analysisRunId}/advisories/${a7AdvisoryId}/followups`,
      headers,
      payload:{clientMutationId:"a1100000-0000-4000-8000-000000000002",observationId:a7FollowupObservationId}
    });
    assert.equal(wrongRunFollowupLink.statusCode,404);

    const wrongTenantFollowupLink=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followups`,
      headers,
      payload:{clientMutationId:"a1100000-0000-4000-8000-000000000003",observationId:a7FollowupObservationId}
    });
    assert.equal(wrongTenantFollowupLink.statusCode,404);

    const wrongCycleFollowupCandidates=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-candidates`,
      headers
    });
    assert.equal(wrongCycleFollowupCandidates.statusCode,404);

    const wrongRunEvaluation=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${analysisRunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{...a7EvaluationPayload,clientMutationId:"a1100000-0000-4000-8000-000000000004"}
    });
    assert.equal(wrongRunEvaluation.statusCode,404);

    const crossTenantEvaluationHistory=await snapshotRegistryApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
      headers
    });
    assert.equal(crossTenantEvaluationHistory.statusCode,200);
    assert.deepEqual(crossTenantEvaluationHistory.json().data,[],
      "A7 history must not disclose evaluations when tenant/cycle path does not match");

    const followupIdempotencyConflict=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followups`,
      headers,
      payload:{...a7LinkPayload,contextNote:"Changed content reusing the same mutation identifier."}
    });
    assert.equal(followupIdempotencyConflict.statusCode,409);
    assert.equal(followupIdempotencyConflict.json().error.code,"A7_IDEMPOTENCY_CONFLICT");

    const evaluationIdempotencyConflict=await snapshotRegistryApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{...a7EvaluationPayload,summary:"Different content with the same idempotency key."}
    });
    assert.equal(evaluationIdempotencyConflict.statusCode,409);
    assert.equal(evaluationIdempotencyConflict.json().error.code,"A7_IDEMPOTENCY_CONFLICT");
    const a8PrimaryHistory=a7EvaluationHistory.json().data.filter(
      (item:{followupObservationId:string})=>item.followupObservationId===a7FollowupObservationId
    );
    assert.equal(a8PrimaryHistory.length,3);
    assert.equal(a8PrimaryHistory[0].revisionNo,1);
    assert.equal(a8PrimaryHistory[1].revisionNo,2);
    assert.equal(a8PrimaryHistory[2].revisionNo,3);
    const viewerCannotEvaluateA7=await snapshotRegistryApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${a7CycleId}/plant-analysis/runs/${a7RunId}/advisories/${a7AdvisoryId}/followup-evaluations`,
      headers:{authorization:`Bearer ${viewerToken}`},
      payload:{...a7EvaluationPayload,clientMutationId:"a7000000-0000-4000-8000-000000000009"}
    });
    assert.equal(viewerCannotEvaluateA7.statusCode,403);

    const crossTenantReviewHistory = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/runs/${analysisRunId}/reviews`,
      headers
    });
    assert.equal(crossTenantReviewHistory.statusCode, 404);

    const analysisRunHistory = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs?limit=10`,
      headers
    });
    assert.equal(analysisRunHistory.statusCode, 200);
    assert.ok(analysisRunHistory.json().data.some((item: { id: string; snapshotId: string }) =>
      item.id === analysisRunId && item.snapshotId === snapshotId
    ));

    const invalidAnalysisRunLimit = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs?limit=26`,
      headers
    });
    assert.equal(invalidAnalysisRunLimit.statusCode, 400);

    const viewerCanReadAnalysisRunHistory = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs?limit=10`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(viewerCanReadAnalysisRunHistory.statusCode, 200);
    assert.ok(viewerCanReadAnalysisRunHistory.json().data.some((item: { id: string }) => item.id === analysisRunId));

    const crossTenantAnalysisRunHistory = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/runs?limit=10`,
      headers
    });
    assert.equal(crossTenantAnalysisRunHistory.statusCode, 404);

    const analysisRunReplay = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots/${snapshotId}/runs`,
      headers,
      payload: { clientMutationId: "f5000000-0000-4000-8000-000000000001" }
    });
    assert.equal(analysisRunReplay.statusCode, 200);
    assert.equal(analysisRunReplay.json().data.replayed, true);
    assert.equal(analysisRunReplay.json().data.id, analysisRunId);

    const secondSnapshot = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots`,
      headers,
      payload: {
        clientMutationId: "e5000000-0000-4000-8000-000000000002",
        asOfDate: "2026-12-27"
      }
    });
    assert.equal(secondSnapshot.statusCode, 201);
    const changedSnapshotRun = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots/${secondSnapshot.json().data.id}/runs`,
      headers,
      payload: { clientMutationId: "f5000000-0000-4000-8000-000000000001" }
    });
    assert.equal(changedSnapshotRun.statusCode, 409);

    const viewerCannotCreateAnalysisRun = await snapshotRegistryApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots/${snapshotId}/runs`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: { clientMutationId: "f5000000-0000-4000-8000-000000000002" }
    });
    assert.equal(viewerCannotCreateAnalysisRun.statusCode, 403);

    const viewerCanReadAnalysisRun = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots/${snapshotId}/runs/${analysisRunId}`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(viewerCanReadAnalysisRun.statusCode, 200);

    const crossTenantAnalysisRun = await snapshotRegistryApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-analysis/evidence-snapshots/${snapshotId}/runs/${analysisRunId}`,
      headers
    });
    assert.equal(crossTenantAnalysisRun.statusCode, 404);
    } finally {
      await snapshotRegistryApp.close();
    }

    const invalidDifferentialDate = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/differential?asOfDate=2026-02-30`,
      headers
    });
    assert.equal(invalidDifferentialDate.statusCode, 400);

    const crossTenantPlotRead = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/plots/${betaPlotId}/planting-cycles`,
      headers
    });
    assert.equal(crossTenantPlotRead.statusCode, 404);

    const crossTenantPlotCreate = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${betaPlotId}/planting-cycles`,
      headers,
      payload: { cropId, name: "Must Not Create In Beta Plot" }
    });
    assert.equal(crossTenantPlotCreate.statusCode, 404);

    for (const probe of [
      { method: "GET", suffix: "observations" },
      { method: "GET", suffix: "field-guide" },
      { method: "GET", suffix: "events" },
      { method: "GET", suffix: "recovery-timeline" },
      { method: "GET", suffix: "recovery-intelligence" },
      { method: "GET", suffix: "decision-support-evidence" }
    ] as const) {
      const response = await app.inject({
        method: probe.method,
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/${probe.suffix}`,
        headers
      });
      assert.equal(response.statusCode, 404, `Alpha must not read Beta cycle ${probe.suffix}`);
    }

    const crossTenantStageWrite = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/stage`,
      headers,
      payload: { stageId: "30000000-0000-4000-8000-000000000001" }
    });
    assert.equal(crossTenantStageWrite.statusCode, 404);

    const crossTenantStatusWrite = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/status`,
      headers,
      payload: { status: "active" }
    });
    assert.equal(crossTenantStatusWrite.statusCode, 404);

    const betaCycleAfterProbes = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/plots/${betaPlotId}/planting-cycles`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(betaCycleAfterProbes.statusCode, 200);
    assert.ok(betaCycleAfterProbes.json().data.some((cycle: { id: string; status: string }) =>
      cycle.id === betaCycleId && cycle.status === "planned"
    ));

    const cycleList = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
      headers
    });
    assert.equal(cycleList.statusCode, 200);
    assert.ok(cycleList.json().data.some((cycle: { id: string }) => cycle.id === cycleId));

    const viewerCycleList = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(viewerCycleList.statusCode, 200);
    assert.ok(viewerCycleList.json().data.some((cycle: { id: string }) => cycle.id === cycleId));

    // Exercise tenant read access for all six roles and snapshot-capture authorization
    // for the three roles holding plant_health:assess.
    const snapshotSideEffectsBefore = await tenantQuery(
      "SELECT (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits, (SELECT count(*)::int FROM plant_health_assessments WHERE tenant_id=$1) AS assessments, (SELECT count(*)::int FROM care_tasks WHERE tenant_id=$1) AS careTasks, (SELECT count(*)::int FROM plant_analysis_evidence_snapshots WHERE tenant_id=$1) AS snapshots, (SELECT count(*)::int FROM plant_analysis_runs WHERE tenant_id=$1) AS runs, (SELECT count(*)::int FROM plant_analysis_reviews WHERE tenant_id=$1) AS reviews, (SELECT count(*)::int FROM plant_analysis_advisories WHERE tenant_id=$1) AS advisories, (SELECT count(*)::int FROM plant_analysis_advisory_events WHERE tenant_id=$1) AS advisoryEvents",
      [tenantId]
    );
    const readMatrixApp = buildApp(pool, testAdmissionGate);
    let roleSnapshotCaptureCount = 0;
    try {
      for (const [role, roleToken] of Object.entries(roleTokens)) {
        const roleHeaders = { authorization: `Bearer ${roleToken}` };
        const cycleCollection = await readMatrixApp.inject({
          method: "GET",
          url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
          headers: roleHeaders
        });
        assert.equal(cycleCollection.statusCode, 200, `${role} cycle:read collection`);

        const evidenceSnapshot = await readMatrixApp.inject({
          method: "GET",
          url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshot`,
          headers: roleHeaders
        });
        assert.equal(evidenceSnapshot.statusCode, 200, `${role} cycle:read plant-analysis evidence snapshot`);
        assert.equal(evidenceSnapshot.headers["cache-control"], "no-store");
        assert.equal(evidenceSnapshot.json().data.snapshot.assemblerVersion, "a1-readonly-v1");
        assert.equal(evidenceSnapshot.json().data.context.cycleId, cycleId);
        assert.equal("currentStageId" in evidenceSnapshot.json().data.context, false,
          "snapshot context must not expose mutable cycle stage as historical evidence");
        assert.deepEqual(evidenceSnapshot.json().data.observations, []);
        assert.deepEqual(evidenceSnapshot.json().data.media, []);
        assert.deepEqual(evidenceSnapshot.json().data.plantHealthCases, []);
        assert.deepEqual(evidenceSnapshot.json().data.soilEvidence, []);
        assert.equal(evidenceSnapshot.json().data.knowledgeAvailability.plantHealthProjection, "not_implemented");

        const knowledgeMatches = await readMatrixApp.inject({
          method: "GET",
          url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/knowledge-matches?asOfDate=2026-12-28`,
          headers: roleHeaders
        });
        assert.equal(knowledgeMatches.statusCode, 200, `${role} plant-analysis knowledge matching`);
        assert.equal(knowledgeMatches.json().data.contractVersion, "a2-applicability-v1");
        assert.equal(knowledgeMatches.json().data.asOfDate, "2026-12-28");
        assert.equal(knowledgeMatches.json().data.coverage.status, "no_eligible_knowledge");
        assert.deepEqual(knowledgeMatches.json().data.evaluations[0].result.matchedClaims, []);
        assert.equal(knowledgeMatches.json().data.limitations.some((item: string) => item.includes("Kode wilayah kanonis")), true);

        const differential = await readMatrixApp.inject({
          method: "GET",
          url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/differential?asOfDate=2026-12-28`,
          headers: roleHeaders
        });
        assert.equal(differential.statusCode, 200, `${role} plant-analysis differential read`);
        assert.equal(differential.json().data.contractVersion, "a3-readonly-v1");
        assert.equal(differential.json().data.analysisStatus, "no_rules_available");
        assert.equal(differential.headers["cache-control"], "no-store");
        assert.equal(differential.json().data.provenance.evidenceSnapshot.persistence,
          "request_time_fingerprint_not_persisted");

        const roleSnapshotCapture = await readMatrixApp.inject({
          method: "POST",
          url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots`,
          headers: roleHeaders,
          payload: {
            clientMutationId: `e6000000-0000-4000-8000-${String(Object.keys(roleTokens).indexOf(role)+1).padStart(12,"0")}`,
            asOfDate: "2026-12-28"
          }
        });
        const canCaptureSnapshot = ["owner","admin","agronomist"].includes(role);
        assert.equal(roleSnapshotCapture.statusCode, canCaptureSnapshot ? 201 : 403,
          `${role} plant-health assess permission for immutable snapshot capture`);
        if (canCaptureSnapshot) {
          roleSnapshotCaptureCount += 1;
          assert.equal(roleSnapshotCapture.json().data.replayed, false);
        }

        assert.equal(JSON.stringify(evidenceSnapshot.json()).includes("storage_path"), false);
        assert.equal(JSON.stringify(evidenceSnapshot.json()).includes("storage_bucket"), false);

        for (const suffix of ["observations", "field-guide", "events", "recovery-timeline", "recovery-intelligence"] as const) {
          const response = await readMatrixApp.inject({
            method: "GET",
            url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/${suffix}`,
            headers: roleHeaders
          });
          assert.equal(response.statusCode, 200, `${role} cycle:read ${suffix}`);
        }
      }
      const recoveryTimeline = await readMatrixApp.inject({
        method: "GET",
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-timeline?limit=25`,
        headers
      });
      assert.equal(recoveryTimeline.statusCode, 200);
      assert.equal(recoveryTimeline.json().data.cycle.id, cycleId);
      assert.ok(Array.isArray(recoveryTimeline.json().data.timeline));
      assert.equal(recoveryTimeline.json().data.pagination.limit, 25);
      const recoveryIntelligence = await readMatrixApp.inject({
        method: "GET",
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-intelligence?limit=20`,
        headers
      });
      assert.equal(recoveryIntelligence.statusCode, 200);
      assert.equal(recoveryIntelligence.json().data.cycle.id, cycleId);
      assert.ok(Array.isArray(recoveryIntelligence.json().data.metricTrends));
      assert.ok(Array.isArray(recoveryIntelligence.json().data.careEvaluations));
      assert.equal(recoveryIntelligence.json().data.guardrails.numericDeltaIsNotDiagnosis, true);
      assert.equal(recoveryIntelligence.json().data.guardrails.automatedTreatmentRecommendations, false);
      assert.equal(recoveryIntelligence.json().data.guardrails.legacyObservationStageMayBeUnknown, true);
      assert.equal(recoveryIntelligence.json().data.guardrails.historicalGrowthStageCapturedAtObservation, true);
    } finally {
      await readMatrixApp.close();
    }
    const snapshotSideEffectsAfter = await tenantQuery(
      "SELECT (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits, (SELECT count(*)::int FROM plant_health_assessments WHERE tenant_id=$1) AS assessments, (SELECT count(*)::int FROM care_tasks WHERE tenant_id=$1) AS careTasks, (SELECT count(*)::int FROM plant_analysis_evidence_snapshots WHERE tenant_id=$1) AS snapshots, (SELECT count(*)::int FROM plant_analysis_runs WHERE tenant_id=$1) AS runs, (SELECT count(*)::int FROM plant_analysis_reviews WHERE tenant_id=$1) AS reviews, (SELECT count(*)::int FROM plant_analysis_advisories WHERE tenant_id=$1) AS advisories, (SELECT count(*)::int FROM plant_analysis_advisory_events WHERE tenant_id=$1) AS advisoryEvents",
      [tenantId]
    );
    assert.equal(snapshotSideEffectsAfter.rows[0].audits, snapshotSideEffectsBefore.rows[0].audits);
    assert.equal(snapshotSideEffectsAfter.rows[0].assessments, snapshotSideEffectsBefore.rows[0].assessments);
    assert.equal(snapshotSideEffectsAfter.rows[0].careTasks, snapshotSideEffectsBefore.rows[0].careTasks);
    assert.equal(snapshotSideEffectsAfter.rows[0].snapshots, snapshotSideEffectsBefore.rows[0].snapshots + roleSnapshotCaptureCount,
      "only plant_health:assess roles may append immutable evidence snapshots");
    assert.equal(snapshotSideEffectsAfter.rows[0].runs, snapshotSideEffectsBefore.rows[0].runs,
      "read-only role matrix must not create analysis runs");
    assert.equal(snapshotSideEffectsAfter.rows[0].reviews, snapshotSideEffectsBefore.rows[0].reviews,
      "role matrix must not append human reviews");
    assert.equal(snapshotSideEffectsAfter.rows[0].advisories, snapshotSideEffectsBefore.rows[0].advisories,
      "role matrix must not create A6 advisories");
    assert.equal(snapshotSideEffectsAfter.rows[0].advisoryEvents, snapshotSideEffectsBefore.rows[0].advisoryEvents,
      "role matrix must not append A6 advisory events");
    assert.equal(roleSnapshotCaptureCount, 3);

    const viewerCannotChangeCycleStatus = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: { status: "active" }
    });
    assert.equal(viewerCannotChangeCycleStatus.statusCode, 403);
    assert.equal(viewerCannotChangeCycleStatus.json().error.code, "PERMISSION_DENIED");

    const activate = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`, headers,
      payload: { status: "active" }
    });
    assert.equal(activate.statusCode, 200);

    // Execute the declared cycle:write permission against every tenant role.
    // Denied roles must leave both the cycle event stream and audit log intact.
    const cycleWriteCases = [
      { role: "owner", allowed: true },
      { role: "admin", allowed: true },
      { role: "farm_manager", allowed: true },
      { role: "agronomist", allowed: true },
      { role: "field_worker", allowed: false },
      { role: "viewer", allowed: false }
    ] as const;

    // Cycle creation is also a cycle:write operation. Use a fresh app to
    // isolate this six-role matrix from the shared rate-limit budget.
    const cycleCreateMatrixApp = buildApp(pool, testAdmissionGate);
    try {
      for (const roleCase of cycleWriteCases) {
        const before = await tenantQuery(
          "SELECT (SELECT count(*)::int FROM planting_cycles WHERE tenant_id=$1 AND plot_id=$2) AS cycles, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle') AS audits",
          [tenantId, plotId]
        );
        const response = await cycleCreateMatrixApp.inject({
          method: "POST",
          url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
          headers: { authorization: `Bearer ${roleTokens[roleCase.role]}` },
          payload: {
            cropId,
            name: `CI create authorization matrix ${roleCase.role}`,
            plantedOn: "2026-12-19"
          }
        });
        assert.equal(response.statusCode, roleCase.allowed ? 201 : 403,
          `${roleCase.role} planting-cycle create authorization mismatch`);
        const after = await tenantQuery(
          "SELECT (SELECT count(*)::int FROM planting_cycles WHERE tenant_id=$1 AND plot_id=$2) AS cycles, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle') AS audits",
          [tenantId, plotId]
        );
        if (roleCase.allowed) {
          assert.equal(response.json().data.name, `CI create authorization matrix ${roleCase.role}`);
          assert.equal(after.rows[0].cycles, before.rows[0].cycles + 1,
            `${roleCase.role} cycle create must persist exactly one cycle`);
          assert.equal(after.rows[0].audits, before.rows[0].audits + 1,
            `${roleCase.role} cycle create must persist exactly one audit event`);
        } else {
          assert.deepEqual(after.rows[0], before.rows[0],
            `${roleCase.role} denied cycle create must not mutate cycle or audit state`);
        }
      }
    } finally {
      await cycleCreateMatrixApp.close();
    }
    for (const roleCase of cycleWriteCases) {
      const before = await tenantQuery(
        "SELECT (SELECT count(*)::int FROM planting_cycle_events WHERE tenant_id=$1 AND planting_cycle_id=$2) AS events, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle' AND resource_id=$2::text) AS audits",
        [tenantId, cycleId]
      );
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stage`,
        headers: { authorization: `Bearer ${roleTokens[roleCase.role]}` },
        payload: { stageId: "30000000-0000-4000-8000-000000000001" }
      });
      assert.equal(response.statusCode, roleCase.allowed ? 200 : 403,
        `${roleCase.role} cycle:write authorization mismatch`);
      if (!roleCase.allowed) {
        const after = await tenantQuery(
          "SELECT (SELECT count(*)::int FROM planting_cycle_events WHERE tenant_id=$1 AND planting_cycle_id=$2) AS events, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle' AND resource_id=$2::text) AS audits",
          [tenantId, cycleId]
        );
        assert.deepEqual(after.rows[0], before.rows[0],
          `${roleCase.role} denied cycle write must not create lifecycle or audit side effects`);
      }
    }

    // Exercise the status route independently for every role. Each role gets
    // its own planned cycle so an allowed transition cannot mask a later case.
    for (const roleCase of cycleWriteCases) {
      const roleCycle = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
        headers,
        payload: { cropId, name: `CI status matrix ${roleCase.role}`, plantedOn: "2026-12-19" }
      });
      assert.equal(roleCycle.statusCode, 201, "owner fixture creation for status matrix");
      const roleCycleId = roleCycle.json().data.id as string;
      const before = await tenantQuery(
        "SELECT status, (SELECT count(*)::int FROM planting_cycle_events WHERE tenant_id=$1 AND planting_cycle_id=$2) AS events, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle' AND resource_id=$2::text) AS audits FROM planting_cycles WHERE tenant_id=$1 AND id=$2",
        [tenantId, roleCycleId]
      );
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${roleCycleId}/status`,
        headers: { authorization: `Bearer ${roleTokens[roleCase.role]}` },
        payload: { status: "active" }
      });
      assert.equal(response.statusCode, roleCase.allowed ? 200 : 403,
        `${roleCase.role} cycle status authorization mismatch`);
      const after = await tenantQuery(
        "SELECT status, (SELECT count(*)::int FROM planting_cycle_events WHERE tenant_id=$1 AND planting_cycle_id=$2) AS events, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle' AND resource_id=$2::text) AS audits FROM planting_cycles WHERE tenant_id=$1 AND id=$2",
        [tenantId, roleCycleId]
      );
      if (roleCase.allowed) {
        assert.equal(after.rows[0].status, "active", `${roleCase.role} must activate its cycle`);
        assert.equal(after.rows[0].events, before.rows[0].events + 1);
        assert.equal(after.rows[0].audits, before.rows[0].audits + 1);
      } else {
        assert.deepEqual(after.rows[0], before.rows[0],
          `${roleCase.role} denied cycle status write must not mutate lifecycle or audit state`);
      }
    }

    const observationWriteCases = [
      { role: "owner", allowed: true },
      { role: "admin", allowed: true },
      { role: "farm_manager", allowed: true },
      { role: "agronomist", allowed: true },
      { role: "field_worker", allowed: true },
      { role: "viewer", allowed: false }
    ] as const;
    for (let index = 0; index < observationWriteCases.length; index += 1) {
      const roleCase = observationWriteCases[index]!;
      const before = await tenantQuery(
        "SELECT (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits",
        [tenantId, cycleId]
      );
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,
        headers: { authorization: `Bearer ${roleTokens[roleCase.role]}` },
        payload: {
          clientMutationId: `50000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
          observedAt: "2026-12-19T05:00:00.000Z",
          summary: `Role matrix observation ${roleCase.role}`
        }
      });
      assert.equal(response.statusCode, roleCase.allowed ? 201 : 403,
        `${roleCase.role} observation:write authorization mismatch`);
      if (!roleCase.allowed) {
        const after = await tenantQuery(
          "SELECT (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits",
          [tenantId, cycleId]
        );
        assert.deepEqual(after.rows[0], before.rows[0],
          "denied observation write must not create observation or audit side effects");
      }
    }

    const stage = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stage`, headers,
      payload: { stageId: "30000000-0000-4000-8000-000000000001" }
    });
    assert.equal(stage.statusCode, 200);

    const fieldGuide = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/field-guide`, headers
    });
    assert.equal(fieldGuide.statusCode, 200);
    assert.ok(Array.isArray(fieldGuide.json().data.growthStages));
    assert.ok(Array.isArray(fieldGuide.json().data.metrics));
    assert.ok(fieldGuide.json().data.growthStages.some((item: {id:string}) => item.id === "30000000-0000-4000-8000-000000000001"));
    assert.ok(fieldGuide.json().data.metrics.some((item: {id:string}) => item.id === "30000000-0000-4000-8000-000000000002"));

    const payload = {
      clientMutationId: "40000000-0000-4000-8000-000000000001",
      observedAt: "2026-12-09T03:00:00.000Z",
      summary: "CI field observation",
      growthStageId: "30000000-0000-4000-8000-000000000001",
      metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000002", numericValue: 18.5, unit: "cm" }]
    };
    const wrongUnit = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers,
      payload: {
        clientMutationId: "40000000-0000-4000-8000-000000000099",
        observedAt: "2026-12-09T02:59:00.000Z",
        summary: "Metric with non-canonical unit must be rejected",
        metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000002", numericValue: 18.5, unit: "inch" }]
      }
    });
    assert.equal(wrongUnit.statusCode, 400);
    assert.equal(wrongUnit.json().error.code, "METRIC_UNIT_MISMATCH");

    const first = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers, payload
    });
    assert.equal(first.statusCode, 201);
    assert.equal(first.json().replayed, false);
    assert.equal(first.json().data.growthStageId, "30000000-0000-4000-8000-000000000001",
      "observation must snapshot the cycle stage at observation time");

    const differentialWithCanonicalMetric = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/differential?asOfDate=2026-12-28`,
      headers
    });
    assert.equal(differentialWithCanonicalMetric.statusCode, 200);
    assert.equal(differentialWithCanonicalMetric.json().data.inputQuality.metricCount, 1);
    assert.equal(differentialWithCanonicalMetric.json().data.inputQuality.evidenceCount, 1);
    assert.equal(differentialWithCanonicalMetric.json().data.inputQuality.historicalStagesEvaluated, 2,
      "A3 must keep pre-stage and recorded-stage observations in separate historical evaluations");
    assert.deepEqual(
      differentialWithCanonicalMetric.json().data.stageEvaluations
        .map((item: { historicalStageId: string | null }) => item.historicalStageId),
      [null, "30000000-0000-4000-8000-000000000001"]
    );
    assert.equal(differentialWithCanonicalMetric.json().data.analysisStatus, "no_rules_available");
    const backdatedWithoutStage=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000097",
        observedAt:"2026-12-08T03:00:00.000Z",summary:"Backdated observation must not inherit today's stage"}
    });
    assert.equal(backdatedWithoutStage.statusCode,201);
    assert.equal(backdatedWithoutStage.json().data.growthStageId,null,
      "a backdated observation must not inherit a stage that became current later");
    const invalidStageSnapshot=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000098",
        observedAt:"2026-12-09T03:01:00.000Z",growthStageId:"30000000-0000-4000-8000-000000000099"}
    });
    assert.equal(invalidStageSnapshot.statusCode,400);
    assert.equal(invalidStageSnapshot.json().error.code,"INVALID_GROWTH_STAGE");

    const mediaPayload = {
      mediaId: "70000000-0000-4000-8000-000000000001",
      contentType: "image/jpeg",
      sizeBytes: 245760,
      caption: "Bercak pada daun bagian bawah"
    };
    const deniedMedia = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations/${payload.clientMutationId}/media`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: mediaPayload
    });
    assert.equal(deniedMedia.statusCode, 403);
    const mediaRegistered = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations/${payload.clientMutationId}/media`,
      headers, payload: mediaPayload
    });
    assert.equal(mediaRegistered.statusCode, 201);
    assert.equal(mediaRegistered.json().data.storageBucket, "tsrfarm-field-evidence");
    assert.equal(mediaRegistered.json().data.storagePath,
      `tenants/${tenantId}/cycles/${cycleId}/observations/${payload.clientMutationId}/${mediaPayload.mediaId}`);
    const mediaReplay = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations/${payload.clientMutationId}/media`,
      headers, payload: mediaPayload
    });
    assert.equal(mediaReplay.statusCode, 200);
    assert.equal(mediaReplay.json().replayed, true);
    const mediaConflict = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations/${payload.clientMutationId}/media`,
      headers, payload: {...mediaPayload, caption:"Metadata berbeda"}
    });
    assert.equal(mediaConflict.statusCode, 409);
    const observationHistory = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers
    });
    assert.equal(observationHistory.statusCode, 200);
    const mediaObservation = observationHistory.json().data.find((item:{id:string})=>item.id===first.json().data.id);
    assert.equal(mediaObservation.media.length,1);
    assert.equal(mediaObservation.media[0].id,mediaPayload.mediaId);
    assert.equal(mediaObservation.clientMutationId,payload.clientMutationId);
    assert.equal(mediaObservation.growthStageId,"30000000-0000-4000-8000-000000000001");
    assert.equal(mediaObservation.growthStageCode,"ci-stage-active");

    const plantHealthUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases`;
    const plantHealthPayload={
      clientMutationId:"80000000-0000-4000-8000-000000000001",
      sourceObservationId:first.json().data.id,
      severity:"moderate",affectedPlantPart:"leaf",
      symptomSummary:"Bercak cokelat pada daun bagian bawah",
      symptomDetails:"Gejala diamati pada beberapa daun; penyebab belum dipastikan.",
      firstObservedAt:"2026-12-09T03:00:00.000Z"
    };
    const plantHealthDeniedBefore=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM plant_health_cases WHERE tenant_id=$1) AS cases, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    const viewerCaseDenied=await app.inject({
      method:"POST",url:plantHealthUrl,headers:{authorization:`Bearer ${viewerToken}`},payload:plantHealthPayload
    });
    assert.equal(viewerCaseDenied.statusCode,403);
    const plantHealthDeniedAfter=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM plant_health_cases WHERE tenant_id=$1) AS cases, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    assert.deepEqual(plantHealthDeniedAfter.rows[0],plantHealthDeniedBefore.rows[0],
      "viewer-denied plant-health case creation must not mutate cases or append audit events");
    const plantHealthCreated=await app.inject({method:"POST",url:plantHealthUrl,headers,payload:plantHealthPayload});
    assert.equal(plantHealthCreated.statusCode,201);
    const plantHealthCaseId=plantHealthCreated.json().data.id as string;

    // A follow-up observation may reference only a completed care task from this exact cycle.
    outcomeEvaluationApp=buildApp(pool, testAdmissionGate);
    const outcomeTask=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`,headers,
      payload:{clientMutationId:"82000000-0000-4000-8000-000000000001",taskType:"scouting",
        title:"Inspect recovery after treatment",assignedMembershipId:"10000000-0000-4000-8000-000000000116",sourceObservationId:first.json().data.id}
    });
    assert.equal(outcomeTask.statusCode,201);
    const outcomeTaskId=outcomeTask.json().data.id as string;
    const fieldWorkerHeaders={authorization:`Bearer ${roleTokens.field_worker}`};
    const outcomeTaskStarted=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/start`,headers:fieldWorkerHeaders
    });
    assert.equal(outcomeTaskStarted.statusCode,200);
    const outcomeTaskCompleted=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/complete`,
      headers:fieldWorkerHeaders,payload:{completionSummary:"Pemeriksaan lapangan selesai; tanaman siap dievaluasi ulang.",
        completionChecklist:["instruction_followed","crop_or_land_inspected","result_verified"]}
    });
    assert.equal(outcomeTaskCompleted.statusCode,200);

    const openOutcomeTask=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`,headers,
      payload:{clientMutationId:"82000000-0000-4000-8000-000000000002",taskType:"scouting",title:"Task not completed yet"}
    });
    assert.equal(openOutcomeTask.statusCode,201);
    const prematureOutcome=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
      payload:{clientMutationId:"82000000-0000-4000-8000-000000000003",observedAt:"2026-12-10T03:00:00.000Z",
        summary:"Premature follow-up",sourceCareTaskId:openOutcomeTask.json().data.id}
    });
    assert.equal(prematureOutcome.statusCode,409);
    assert.equal(prematureOutcome.json().error.code,"CARE_TASK_NOT_COMPLETED");

    const outcomeObservationPayload={clientMutationId:"82000000-0000-4000-8000-000000000004",
      observedAt:new Date(Date.now()+60_000).toISOString(),summary:"Follow-up after care task completion",sourceCareTaskId:outcomeTaskId,metrics:[{cropMetricId:"30000000-0000-4000-8000-000000000002",numericValue:21,unit:"cm"}]};
    const outcomeObservation=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
      payload:outcomeObservationPayload
    });
    assert.equal(outcomeObservation.statusCode,201);
    assert.equal(outcomeObservation.json().data.sourceCareTaskId,outcomeTaskId);
    const outcomeHistory=await outcomeEvaluationApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers
    });
    const outcomeObservationInHistory=outcomeHistory.json().data.find((item:{id:string})=>item.id===outcomeObservation.json().data.id);
    assert.equal(outcomeObservationInHistory.sourceCareTaskId,outcomeTaskId);
    assert.equal(outcomeObservationInHistory.growthStageId,"30000000-0000-4000-8000-000000000001");
    const outcomeObservationReplay=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
      payload:outcomeObservationPayload
    });
    assert.equal(outcomeObservationReplay.statusCode,200);
    assert.equal(outcomeObservationReplay.json().replayed,true);
    assert.equal(outcomeObservationReplay.json().data.sourceCareTaskId,outcomeTaskId);

    const outcomeEvaluationUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks/${outcomeTaskId}/outcome-evaluations`;
    const evaluationPayload={clientMutationId:"83000000-0000-4000-8000-000000000001",
      followupObservationId:outcomeObservation.json().data.id,outcome:"favorable",
      summary:"Agronom menilai pertumbuhan tinggi tanaman membaik berdasarkan pengukuran tindak lanjut.",
      uncertaintyNotes:"Satu indikator kuantitatif; perlu pengamatan lanjutan untuk memastikan tren."};
    const workerEvaluationDenied=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.field_worker}`},payload:evaluationPayload});
    assert.equal(workerEvaluationDenied.statusCode,403);
    const viewerEvaluationDenied=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${viewerToken}`},payload:evaluationPayload});
    assert.equal(viewerEvaluationDenied.statusCode,403);
    const outcomeEvaluation=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},payload:evaluationPayload});
    assert.equal(outcomeEvaluation.statusCode,201);
    assert.equal(outcomeEvaluation.json().data.outcome,"favorable");
    assert.equal(outcomeEvaluation.json().data.metricComparisons.length,1);
    assert.equal(outcomeEvaluation.json().data.metricComparisons[0].change,"increased");
    assert.equal(Number(outcomeEvaluation.json().data.metricComparisons[0].delta),2.5);
    const evaluationReplay=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},payload:evaluationPayload});
    assert.equal(evaluationReplay.statusCode,200);
    assert.equal(evaluationReplay.json().replayed,true);
    assert.equal(evaluationReplay.json().data.id,outcomeEvaluation.json().data.id);
    const duplicateEvaluation=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{...evaluationPayload,clientMutationId:"83000000-0000-4000-8000-000000000002"}});
    assert.equal(duplicateEvaluation.statusCode,409);
    const evaluationHistory=await outcomeEvaluationApp.inject({method:"GET",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.field_worker}`}});
    assert.equal(evaluationHistory.statusCode,200);
    assert.equal(evaluationHistory.json().data.length,1);

    const plantHealthReplay=await app.inject({method:"POST",url:plantHealthUrl,headers,payload:plantHealthPayload});
    assert.equal(plantHealthReplay.statusCode,200);
    assert.equal(plantHealthReplay.json().replayed,true);
    const plantHealthConflict=await app.inject({
      method:"POST",url:plantHealthUrl,headers,payload:{...plantHealthPayload,symptomSummary:"Different case with reused key"}
    });
    assert.equal(plantHealthConflict.statusCode,409);

    const assessmentUrl=`${plantHealthUrl}/${plantHealthCaseId}/assessments`;
    const viewerAssessmentBefore=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM plant_health_assessments WHERE tenant_id=$1) AS assessments, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    const viewerAssessmentDenied=await app.inject({
      method:"POST",url:assessmentUrl,headers:{authorization:`Bearer ${viewerToken}`},
      payload:{assessmentKind:"differential",diagnosisMethod:"ai_assisted",
        candidateCauses:[{category:"pathogen",label:"Viewer must not create assessment",confidence:0.4}],
        evidenceSummary:"Denied viewer assessment attempt.",confidence:0.4}
    });
    assert.equal(viewerAssessmentDenied.statusCode,403);
    const viewerAssessmentAfter=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM plant_health_assessments WHERE tenant_id=$1) AS assessments, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    assert.deepEqual(viewerAssessmentAfter.rows[0],viewerAssessmentBefore.rows[0],
      "viewer-denied plant-health assessment must not create an assessment or audit event");
    const fieldWorkerExpertBefore=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM plant_health_assessments WHERE tenant_id=$1) AS assessments, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    const fieldWorkerExpertDenied=await app.inject({
      method:"POST",url:assessmentUrl,headers:{authorization:`Bearer ${roleTokens.field_worker}`},
      payload:{assessmentKind:"confirmed",diagnosisMethod:"expert_review",
        candidateCauses:[{category:"pathogen",label:"Unauthorized expert confirmation",confidence:0.9}],
        evidenceSummary:"Field worker must not submit expert confirmation.",confidence:0.9}
    });
    assert.equal(fieldWorkerExpertDenied.statusCode,403);
    const fieldWorkerExpertAfter=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM plant_health_assessments WHERE tenant_id=$1) AS assessments, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    assert.deepEqual(fieldWorkerExpertAfter.rows[0],fieldWorkerExpertBefore.rows[0],
      "field-worker-denied expert assessment must not create an assessment or audit event");
    const preliminaryAssessment=await app.inject({
      method:"POST",url:assessmentUrl,headers:{authorization:`Bearer ${roleTokens.field_worker}`},
      payload:{assessmentKind:"differential",diagnosisMethod:"ai_assisted",
        candidateCauses:[{category:"pathogen",label:"Possible fungal leaf spot",confidence:0.55}],
        evidenceSummary:"Image and field symptoms suggest a fungal cause; confirmation is pending.",
        confidence:0.55,uncertaintyNotes:"Needs expert review and possibly laboratory confirmation."}
    });
    assert.equal(preliminaryAssessment.statusCode,201);
    const unreviewedConfirmation=await app.inject({
      method:"POST",url:assessmentUrl,headers,payload:{assessmentKind:"confirmed",diagnosisMethod:"ai_assisted",
        candidateCauses:[{category:"pathogen",label:"Confirmed fungal disease"}],evidenceSummary:"Must be rejected."}
    });
    assert.equal(unreviewedConfirmation.statusCode,400);
    const expertAssessment=await app.inject({
      method:"POST",url:assessmentUrl,headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{assessmentKind:"confirmed",diagnosisMethod:"expert_review",
        candidateCauses:[{category:"pathogen",label:"Expert-reviewed candidate",confidence:0.9}],
        evidenceSummary:"Agronomist reviewed the supplied symptoms and evidence.",confidence:0.9}
    });
    assert.equal(expertAssessment.statusCode,201);
    assert.ok(expertAssessment.json().data.reviewed_at);
    const assessmentHistory=await app.inject({method:"GET",url:assessmentUrl,headers});
    assert.equal(assessmentHistory.statusCode,200);
    assert.equal(assessmentHistory.json().data.length,2);
    const caseHistory=await app.inject({method:"GET",url:plantHealthUrl,headers});
    assert.equal(caseHistory.statusCode,200);
    assert.ok(caseHistory.json().data.some((item:{id:string;status:string})=>item.id===plantHealthCaseId&&item.status==="triaged"));
    const crossTenantCase=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-health-cases`,headers
    });
    assert.equal(crossTenantCase.statusCode,404);

    const plantHealthStatusApp=buildApp(pool,testAdmissionGate);
    try {
      const statusBefore=await tenantQuery(
        "SELECT case_status, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits FROM plant_health_cases WHERE tenant_id=$1 AND id=$2",
        [tenantId,plantHealthCaseId]
      );
      assert.equal(statusBefore.rows[0].case_status,"triaged");
      const viewerStatusDenied=await plantHealthStatusApp.inject({
        method:"PATCH",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases/${plantHealthCaseId}/status`,
        headers:{authorization:`Bearer ${viewerToken}`},
        payload:{status:"monitoring"}
      });
      assert.equal(viewerStatusDenied.statusCode,403);
      const statusAfterDenied=await tenantQuery(
        "SELECT case_status, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits FROM plant_health_cases WHERE tenant_id=$1 AND id=$2",
        [tenantId,plantHealthCaseId]
      );
      assert.deepEqual(statusAfterDenied.rows[0],statusBefore.rows[0],
        "viewer-denied case status update must not change status or append audit");

      const monitoring=await plantHealthStatusApp.inject({
        method:"PATCH",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases/${plantHealthCaseId}/status`,
        headers:{authorization:`Bearer ${token}`},
        payload:{status:"monitoring"}
      });
      assert.equal(monitoring.statusCode,200);
      assert.equal(monitoring.json().data.status,"monitoring");
      assert.equal(monitoring.json().previousStatus,"triaged");

      const resolved=await plantHealthStatusApp.inject({
        method:"PATCH",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases/${plantHealthCaseId}/status`,
        headers:{authorization:`Bearer ${roleTokens.agronomist}`},
        payload:{status:"resolved",resolutionSummary:"Gejala terkendali setelah pemantauan dan perlakuan."}
      });
      assert.equal(resolved.statusCode,200);
      assert.equal(resolved.json().data.status,"resolved");
      assert.ok(resolved.json().data.resolved_at);

      const invalidTerminalTransition=await plantHealthStatusApp.inject({
        method:"PATCH",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases/${plantHealthCaseId}/status`,
        headers:{authorization:`Bearer ${token}`},
        payload:{status:"monitoring"}
      });
      assert.equal(invalidTerminalTransition.statusCode,409);
      assert.equal(invalidTerminalTransition.json().error.code,"INVALID_CASE_TRANSITION");

      const foreignStatus=await plantHealthStatusApp.inject({
        method:"PATCH",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-health-cases/${plantHealthCaseId}/status`,
        headers:{authorization:`Bearer ${token}`},
        payload:{status:"monitoring"}
      });
      assert.equal(foreignStatus.statusCode,404);
    } finally {
      await plantHealthStatusApp.close();
    }

    const soilApp=buildApp(pool, testAdmissionGate);
    const soilSamplesUrl=`/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`;
    const soilSamplePayload={
      clientMutationId:"81000000-0000-4000-8000-000000000001",sampleCode:"CI-SOIL-RICE-01",
      plantingCycleId:cycleId,sampledAt:"2026-12-09T02:00:00.000Z",sampleDepthCm:20,
      samplingMethod:"composite",sampleNotes:"Five-point composite sample."
    };
    const soilSampleDeniedBefore=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM soil_samples WHERE tenant_id=$1) AS samples, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    const soilSampleDenied=await soilApp.inject({
      method:"POST",url:soilSamplesUrl,headers:{authorization:`Bearer ${viewerToken}`},payload:soilSamplePayload
    });
    assert.equal(soilSampleDenied.statusCode,403);
    const soilSampleDeniedAfter=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM soil_samples WHERE tenant_id=$1) AS samples, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    assert.deepEqual(soilSampleDeniedAfter.rows[0],soilSampleDeniedBefore.rows[0],
      "viewer-denied soil sample creation must not mutate samples or append audit events");
    const soilCrossTenantCycleBefore=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM soil_samples WHERE tenant_id=$1) AS samples, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    const soilCrossTenantCycle=await soilApp.inject({
      method:"POST",url:soilSamplesUrl,headers:{authorization:`Bearer ${roleTokens.field_worker}`},
      payload:{...soilSamplePayload,clientMutationId:"81000000-0000-4000-8000-000000000099",plantingCycleId:betaCycleId}
    });
    assert.equal(soilCrossTenantCycle.statusCode,404,
      "soil sample must reject a planting cycle outside the requested tenant/plot");
    const soilCrossTenantCycleAfter=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM soil_samples WHERE tenant_id=$1) AS samples, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    assert.deepEqual(soilCrossTenantCycleAfter.rows[0],soilCrossTenantCycleBefore.rows[0],
      "foreign-cycle soil sample must not persist or append audit");

    const soilSampleCreated=await soilApp.inject({
      method:"POST",url:soilSamplesUrl,headers:{authorization:`Bearer ${roleTokens.field_worker}`},payload:soilSamplePayload
    });
    assert.equal(soilSampleCreated.statusCode,201);
    const soilSampleId=soilSampleCreated.json().data.id as string;
    const soilSampleReplay=await soilApp.inject({
      method:"POST",url:soilSamplesUrl,headers:{authorization:`Bearer ${roleTokens.field_worker}`},payload:soilSamplePayload
    });
    assert.equal(soilSampleReplay.statusCode,200);
    assert.equal(soilSampleReplay.json().replayed,true);
    const soilResultUrl=soilSamplesUrl+`/${soilSampleId}/results`;
    const soilResultDeniedBefore=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM soil_test_results WHERE tenant_id=$1) AS results, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    const soilResultDenied=await soilApp.inject({
      method:"POST",url:soilResultUrl,headers:{authorization:`Bearer ${roleTokens.field_worker}`},
      payload:{parameterCode:"ph_water",parameterLabel:"pH H2O",numericValue:6.2,unit:"pH",analyticalMethod:"Glass electrode"}
    });
    assert.equal(soilResultDenied.statusCode,403);
    const soilResultDeniedAfter=await tenantQuery(
      "SELECT (SELECT count(*)::int FROM soil_test_results WHERE tenant_id=$1) AS results, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    assert.deepEqual(soilResultDeniedAfter.rows[0],soilResultDeniedBefore.rows[0],
      "field-worker-denied soil result creation must not mutate results or append audit events");
    const soilResult=await soilApp.inject({
      method:"POST",url:soilResultUrl,headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{parameterCode:"ph_water",parameterLabel:"pH H2O",numericValue:6.2,unit:"pH",analyticalMethod:"Glass electrode",referenceMin:5.5,referenceMax:7}
    });
    assert.equal(soilResult.statusCode,201);
    assert.equal(Number(soilResult.json().data.numeric_value),6.2);
    const soilHistory=await soilApp.inject({method:"GET",url:soilResultUrl,headers});
    assert.equal(soilHistory.statusCode,200);
    assert.equal(soilHistory.json().data.length,1);

    const interpretationUrl=soilSamplesUrl+"/"+soilSampleId+"/interpretation-context";
    const interpretationDenied=await soilApp.inject({
      method:"GET",url:interpretationUrl,headers:{authorization:`Bearer ${viewerToken}`}
    });
    assert.equal(interpretationDenied.statusCode,403);
    const interpretation=await soilApp.inject({
      method:"GET",url:interpretationUrl,headers:{authorization:`Bearer ${roleTokens.agronomist}`}
    });
    assert.equal(interpretation.statusCode,200);
    assert.equal(interpretation.json().data.measurements.length,1);
    assert.equal(interpretation.json().data.measurements[0].parameter_code,"ph_water");
    assert.ok(["crop_not_linked","soil_results_missing","no_current_approved_evidence","evidence_available"].includes(interpretation.json().data.interpretationStatus));
    assert.match(interpretation.json().data.decisionBoundary,/No nutrient deficiency/);

    const decisionSupportApp=buildApp(pool, testAdmissionGate);
    try{
      const decisionSupportUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/decision-support-evidence`;
      for(const [role,roleToken] of Object.entries(roleTokens)){
        const response=await decisionSupportApp.inject({
          method:"GET",url:decisionSupportUrl,headers:{authorization:`Bearer ${roleToken}`}
        });
        const allowed=["owner","admin","agronomist"].includes(role);
        assert.equal(response.statusCode,allowed?200:403,
          `decision-support evidence permission mismatch for ${role}`);
        if(allowed){
          const data=response.json().data;
          assert.equal(data.cycle.id,cycleId);
          assert.ok(data.plantHealth.cases.some((item:{id:string})=>item.id===plantHealthCaseId));
          assert.ok(data.soil.samples.some((item:{id:string})=>item.id===soilSampleId));
          assert.equal(data.soil.analyzedSampleCount,1);
          assert.equal(data.decisionSupport.humanReviewRequired,true);
          assert.equal(data.decisionSupport.recommendationStatus,"not_generated");
          assert.equal(data.weather.status,"location_unavailable");
          assert.equal(data.guardrails.diagnosisIsNotInferred,true);
          assert.equal(data.guardrails.noAutomaticCareTaskCreation,true);
        }
      }
      const crossTenantEvidence=await decisionSupportApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/decision-support-evidence`,
        headers
      });
      assert.equal(crossTenantEvidence.statusCode,404);
    }finally{
      await decisionSupportApp.close();
    }

    const soilSampleList=await soilApp.inject({method:"GET",url:soilSamplesUrl,headers});
    assert.ok(soilSampleList.json().data.some((item:{id:string;sample_status:string})=>item.id===soilSampleId&&item.sample_status==="analyzed"));
    const soilCrossTenant=await soilApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/plots/${betaPlotId}/soil-samples`,headers
    });
    assert.equal(soilCrossTenant.statusCode,404);
    await soilApp.close();



    const replay = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers, payload
    });
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.json().replayed, true);
    assert.equal(replay.json().data.id, first.json().data.id);

    const conflicting = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers,
      payload: { ...payload, summary: "Different payload" }
    });
    assert.equal(conflicting.statusCode, 409);
    assert.equal(conflicting.json().error.code, "IDEMPOTENCY_KEY_REUSED");

    // A metric belonging to maize must not be attached to a rice cycle.
    // Rejection must leave no observation, metric row or observation audit event.
    const onlineCrossCropBefore = await tenantQuery(
      `SELECT
        (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
        (SELECT count(*)::int FROM observation_metrics om JOIN observations o ON o.id=om.observation_id AND o.tenant_id=om.tenant_id WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2) AS metrics,
        (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits`,
      [tenantId, cycleId]
    );
    const onlineCrossCrop = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,
      headers,
      payload: {
        clientMutationId: "40000000-0000-4000-8000-000000000003",
        observedAt: "2026-12-09T03:30:00.000Z",
        summary: "Cross-crop metric must be rejected",
        metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000003", numericValue: 12, unit: "cm" }]
      }
    });
    assert.equal(onlineCrossCrop.statusCode, 400);
    assert.equal(onlineCrossCrop.json().error.code, "INVALID_CROP_METRIC");
    const onlineCrossCropAfter = await tenantQuery(
      `SELECT
        (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
        (SELECT count(*)::int FROM observation_metrics om JOIN observations o ON o.id=om.observation_id AND o.tenant_id=om.tenant_id WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2) AS metrics,
        (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits`,
      [tenantId, cycleId]
    );
    assert.deepEqual(onlineCrossCropAfter.rows[0], onlineCrossCropBefore.rows[0],
      "cross-crop online observation rejection must not persist observation, metrics or audit rows");

    // Isolate the sync integration flow from earlier API writes so its rate-limit
    // assertions do not depend on unrelated requests in the shared test app.
    const syncApp=buildApp(pool,testAdmissionGate);
    const syncDevice = await syncApp.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`, headers,
      payload: {
        deviceCode: "CI-CULTIVATION-SYNC-DEVICE",
        displayName: "CI Cultivation Sync Device",
        deviceType: "shared_mobile",
        assignedMembershipId: "10000000-0000-4000-8000-000000000111"
      }
    });
    assert.equal(syncDevice.statusCode, 201);
    const syncDeviceId = syncDevice.json().data.deviceId as string;
    const syncActivation = await syncApp.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${syncDeviceId}/activate`, headers,
      payload: { enrollmentCode: syncDevice.json().data.enrollmentCode }
    });
    assert.equal(syncActivation.statusCode, 200);
    const syncCredential = syncActivation.json().data.credential as string;
    const syncHeaders = { ...headers, "x-device-credential": syncCredential };

    const syncPayload = {
      operations: [{
        operationId: "60000000-0000-4000-8000-000000000001",
        type: "observation.create",
        payload: {
          cycleId, observedAt: "2026-12-09T04:00:00.000Z", summary: "Offline sync observation",
          sourceCareTaskId: outcomeTaskId, growthStageId: "30000000-0000-4000-8000-000000000001",
          metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000002", numericValue: 21, unit: "cm" }]
        }
      }]
    };
    const syncFirst = await syncApp.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`, headers: syncHeaders, payload: syncPayload
    });
    assert.equal(syncFirst.statusCode, 200);
    assert.equal(syncFirst.json().data.counts.accepted, 1);
    const syncedOutcomeId=syncFirst.json().data.results[0].resourceId as string;
    const syncedOutcome=await tenantQuery(
      "SELECT source_care_task_id,crop_id,growth_stage_id FROM observations WHERE tenant_id=$1 AND id=$2",
      [tenantId,syncedOutcomeId]
    );
    assert.equal(syncedOutcome.rows[0]?.crop_id,cropId);
    assert.equal(syncedOutcome.rows[0]?.growth_stage_id,"30000000-0000-4000-8000-000000000001");
    assert.equal(syncedOutcome.rows[0]?.source_care_task_id,outcomeTaskId,
      "offline sync must persist the same completed care-task provenance as online observations");
    const offlinePrematureOutcome=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/sync/batches`,headers:syncHeaders,
      payload:{operations:[{operationId:"60000000-0000-4000-8000-000000000005",type:"observation.create",
        payload:{cycleId,observedAt:"2026-12-09T04:10:00.000Z",summary:"Offline premature follow-up",
          sourceCareTaskId:openOutcomeTask.json().data.id}}]}
    });
    assert.equal(offlinePrematureOutcome.statusCode,200);
    assert.equal(offlinePrematureOutcome.json().data.counts.rejected,1);
    assert.equal(offlinePrematureOutcome.json().data.results[0].code,"CARE_TASK_NOT_COMPLETED");
    await outcomeEvaluationApp.close();
    outcomeEvaluationApp=undefined;
    const syncReplay = await syncApp.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`, headers: syncHeaders, payload: syncPayload
    });
    assert.equal(syncReplay.statusCode, 200);
    assert.equal(syncReplay.json().data.results[0].replayed, true);
    const offlineWrongUnit = await syncApp.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`, headers: syncHeaders,
      payload: { operations: [{
        operationId: "60000000-0000-4000-8000-000000000004",
        type: "observation.create",
        payload: {
          cycleId, observedAt: "2026-12-09T04:15:00.000Z", summary: "Offline metric with wrong unit",
          metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000002", numericValue: 21, unit: "inch" }]
        }
      }] }
    });
    assert.equal(offlineWrongUnit.statusCode, 200);
    assert.equal(offlineWrongUnit.json().data.counts.rejected, 1);
    assert.equal(offlineWrongUnit.json().data.results[0].code, "METRIC_UNIT_MISMATCH");
    const syncConflict = await syncApp.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`, headers: syncHeaders,
      payload: { ...syncPayload, operations: [{ ...syncPayload.operations[0], payload: { ...syncPayload.operations[0].payload, summary: "Changed offline payload" } }] }
    });
    assert.equal(syncConflict.json().data.counts.conflict, 1);
    // Offline sync must enforce the same crop-metric ownership rule and
    // roll back domain writes to the operation savepoint before recording rejection.
    const offlineCrossCropBefore = await tenantQuery(
      `SELECT
        (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
        (SELECT count(*)::int FROM observation_metrics om JOIN observations o ON o.id=om.observation_id AND o.tenant_id=om.tenant_id WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2) AS metrics,
        (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits`,
      [tenantId, cycleId]
    );
    const offlineCrossCrop = await syncApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/batches`,
      headers: syncHeaders,
      payload: {
        operations: [{
          operationId: "60000000-0000-4000-8000-000000000003",
          type: "observation.create",
          payload: {
            cycleId,
            observedAt: "2026-12-09T04:30:00.000Z",
            summary: "Offline cross-crop metric must be rejected",
            metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000003", numericValue: 13, unit: "cm" }]
          }
        }]
      }
    });
    assert.equal(offlineCrossCrop.statusCode, 200);
    assert.equal(offlineCrossCrop.json().data.counts.rejected, 1);
    assert.equal(offlineCrossCrop.json().data.results[0].code, "INVALID_CROP_METRIC");
    const offlineCrossCropAfter = await tenantQuery(
      `SELECT
        (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
        (SELECT count(*)::int FROM observation_metrics om JOIN observations o ON o.id=om.observation_id AND o.tenant_id=om.tenant_id WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2) AS metrics,
        (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits`,
      [tenantId, cycleId]
    );
    assert.deepEqual(offlineCrossCropAfter.rows[0], offlineCrossCropBefore.rows[0],
      "cross-crop offline sync rejection must not persist observation, metrics or audit rows");

    const pulled = await syncApp.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/sync/changes?after=0&limit=200`, headers: syncHeaders
    });
    assert.equal(pulled.statusCode, 200);
    assert.ok(pulled.json().data.length >= 5);
    assert.ok(pulled.json().data.some((change: {entityType:string}) => change.entityType === "observation"));

    const bootstrap = await syncApp.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/bootstrap`, headers: syncHeaders
    });
    assert.equal(bootstrap.statusCode, 201);
    const bootstrapData = bootstrap.json().data as {sessionId:string;cursorWatermark:string;itemCount:number};
    assert.ok(bootstrapData.sessionId);
    assert.ok(bootstrapData.itemCount >= 6);
    const snapshotPage = await syncApp.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapData.sessionId}/items?after=0&limit=200`, headers: syncHeaders
    });
    assert.equal(snapshotPage.statusCode, 200);
    assert.equal(snapshotPage.json().data.length, bootstrapData.itemCount);
    const snapshotTypes = new Set(snapshotPage.json().data.map((item:{entityType:string})=>item.entityType));
    assert.ok(snapshotTypes.has("farm"));
    assert.ok(snapshotTypes.has("plot"));
    assert.ok(snapshotTypes.has("planting_cycle"));
    assert.ok(snapshotTypes.has("planting_cycle_event"));
    assert.ok(snapshotTypes.has("observation"));
    assert.ok(snapshotTypes.has("observation_metric"));
    const postSnapshot = await syncApp.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`, headers: syncHeaders,
      payload: { ...syncPayload, operations: [{ ...syncPayload.operations[0], operationId: "60000000-0000-4000-8000-000000000002", payload: { ...syncPayload.operations[0].payload, summary: "Created after bootstrap watermark" } }] }
    });
    assert.equal(postSnapshot.statusCode, 200);
    const delta = await syncApp.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/sync/changes?after=${bootstrapData.cursorWatermark}&limit=200`, headers: syncHeaders
    });
    assert.equal(delta.statusCode, 200);
    assert.ok(delta.json().data.some((change:{entityType:string})=>change.entityType==="observation"));

    await syncApp.close();

    const timelineCursorApp=buildApp(pool, testAdmissionGate);
    try {
      const sameObservedAt=new Date(Date.now()+3_600_000).toISOString();
      for(const mutationId of ["84000000-0000-4000-8000-000000000001","84000000-0000-4000-8000-000000000002"]){
        const createdObservation=await timelineCursorApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
          payload:{clientMutationId:mutationId,observedAt:sameObservedAt,summary:"Same-timestamp cursor fixture"}
        });
        assert.equal(createdObservation.statusCode,201);
        assert.equal(createdObservation.json().data.growthStageId,"30000000-0000-4000-8000-000000000001");
      }
      const firstPage=await timelineCursorApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-timeline?limit=1`,headers
      });
      assert.equal(firstPage.statusCode,200);
      assert.equal(firstPage.json().data.timeline.length,1);
      assert.equal(firstPage.json().data.pagination.hasMore,true);
      assert.ok(firstPage.json().data.pagination.nextBeforeId);
      const cursor=firstPage.json().data.pagination;
      const secondPage=await timelineCursorApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-timeline?limit=1&before=${encodeURIComponent(cursor.nextBefore)}&beforeId=${cursor.nextBeforeId}`,
        headers
      });
      assert.equal(secondPage.statusCode,200);
      assert.equal(secondPage.json().data.timeline.length,1);
      assert.notEqual(secondPage.json().data.timeline[0].id,firstPage.json().data.timeline[0].id,
        "composite cursor must not repeat records with identical timestamps");
      const fullPage=await timelineCursorApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-timeline?limit=250`,headers
      });
      assert.equal(fullPage.statusCode,200);
      assert.equal(fullPage.json().data.pagination.hasMore,false,
        "hasMore must be false when the bounded result contains no extra row");
      const incompleteCursor=await timelineCursorApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-timeline?before=${encodeURIComponent(cursor.nextBefore)}`,headers
      });
      assert.equal(incompleteCursor.statusCode,400);
      assert.equal(incompleteCursor.json().error.code,"INVALID_TIMELINE_CURSOR");
      const intelligenceAfterSnapshots=await timelineCursorApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-intelligence?limit=50`,headers
      });
      assert.equal(intelligenceAfterSnapshots.statusCode,200);
      const heightTrend=intelligenceAfterSnapshots.json().data.metricTrends.find((metric:{metricCode:string})=>metric.metricCode==="ci-plant-height");
      assert.ok(heightTrend);
      assert.ok(heightTrend.points.some((point:{growthStageId:string|null})=>point.growthStageId==="30000000-0000-4000-8000-000000000001"));
      assert.equal(heightTrend.assessment.status,"observe_only",
        "without an approved interpretation, stage-aware metric history must remain neutral");
    } finally {
      await timelineCursorApp.close();
    }

    const lifecycleCloseApp=buildApp(pool, testAdmissionGate);
    try {
      const events = await lifecycleCloseApp.inject({
        method: "GET", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/events`, headers
      });
      assert.equal(events.statusCode, 200);
      // Four successful cycle:write role-matrix calls each append a lifecycle event.
      assert.equal(events.json().data.length, 7);

      const harvest = await lifecycleCloseApp.inject({
        method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`, headers,
        payload: { status: "harvested" }
      });
      assert.equal(harvest.statusCode, 200);
      const onlineAfterClosure = await lifecycleCloseApp.inject({
        method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers,
        payload: { ...payload, clientMutationId: "40000000-0000-4000-8000-000000000002", summary: "Must be rejected after harvest" }
      });
      assert.equal(onlineAfterClosure.statusCode, 409);
      assert.equal(onlineAfterClosure.json().error.code, "CYCLE_NOT_ACTIVE");
    } finally {
      await lifecycleCloseApp.close();
    }
  } finally {
    if(outcomeEvaluationApp) await outcomeEvaluationApp.close();
    await app.close();
    await pool.end();
    if(adminPool) await adminPool.end();
    if (previous.issuer === undefined) delete process.env.AUTH_ISSUER; else process.env.AUTH_ISSUER = previous.issuer;
    if (previous.audience === undefined) delete process.env.AUTH_AUDIENCE; else process.env.AUTH_AUDIENCE = previous.audience;
    if (previous.jwks === undefined) delete process.env.AUTH_JWKS_URL; else process.env.AUTH_JWKS_URL = previous.jwks;
    if (previous.mediaBucket === undefined) delete process.env.TSRFARM_MEDIA_BUCKET; else process.env.TSRFARM_MEDIA_BUCKET = previous.mediaBucket;
    await new Promise<void>((resolve, reject) => jwksServer.close(error => error ? reject(error) : resolve()));
  }
});
