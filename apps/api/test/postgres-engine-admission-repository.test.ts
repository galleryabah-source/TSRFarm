import assert from "node:assert/strict";
import test from "node:test";
import { PostgresEngineAdmissionRepository } from "../src/plant-analysis/postgres-engine-admission-repository.js";
import type { EngineAdmissionRecord } from "../src/plant-analysis/engine-build-admission-service.js";
import type { Pool } from "pg";

function fixture(): EngineAdmissionRecord {
  return {
    identity: {
      issuer: "https://token.actions.githubusercontent.com",
      audience: "tsrfarm-release-admission",
      repository: "galleryabah-source/TSRFarm",
      repositoryId: "1489413865",
      repositoryOwner: "galleryabah-source",
      repositoryOwnerId: "316412431",
      workflowRef: "galleryabah-source/TSRFarm/.github/workflows/release.yml@refs/heads/release/plant-analysis",
      workflowSha: "a".repeat(40),
      ref: "refs/heads/release/plant-analysis",
      sourceCommitSha: "b".repeat(40),
      eventName: "push",
      environment: "plant-analysis-release",
      runId: "123456789",
      runAttempt: 1,
      tokenId: "oidc-jti-test",
      subject: "repo:galleryabah-source/TSRFarm:environment:plant-analysis-release",
      builderIdentity: "github-actions://galleryabah-source/TSRFarm/release.yml",
      workflowRunUri: "https://github.com/galleryabah-source/TSRFarm/actions/runs/123456789"
    },
    buildInfo: {
      schemaVersion: "tsrfarm-build-info-v1",
      engineVersion: "engine-v1",
      sourceCommitSha: "b".repeat(40),
      sourceTreeSha: "c".repeat(40),
      dependencyLockSha256: "d".repeat(64),
      runtimeContractSha256: "e".repeat(64),
      baseImageLockSha256: "f".repeat(64),
      baseImageIndexDigest: "sha256:" + "1".repeat(64),
      baseImagePlatform: "linux/amd64",
      baseImagePlatformManifestDigest: "sha256:" + "2".repeat(64),
      apiPackageName: "@tsrfarm/api",
      apiPackageVersion: "0.1.0",
      nodeVersion: "v22.24.0",
      npmVersion: "10.9.4",
      entrypoint: "apps/api/dist/server.js"
    },
    artifact: {
      buildInfo: {} as EngineAdmissionRecord["buildInfo"],
      manifestDigest: "sha256:" + "3".repeat(64),
      immutableArtifactUri: "ghcr.io/galleryabah-source/tsrfarm-api@sha256:" + "3".repeat(64),
      imageLabelsVerified: true,
      baseImageProvenanceVerified: true,
      entrypointVerified: true
    },
    attestation: {
      document: {
        attestationSha256: "4".repeat(64),
        signerKeyId: "key-1",
        buildStartedAt: "2026-12-29T01:00:00Z",
        buildFinishedAt: "2026-12-29T01:01:00Z"
      },
      signatureAlgorithm: "ed25519",
      signatureBase64: "A".repeat(88)
    },
    admissionPolicySha256: "5".repeat(64)
  };
}

function fakePool(options: { failAt?: number } = {}) {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  let call = 0;
  const client = {
    async query(sql: string, values?: unknown[]) {
      call++;
      statements.push({ sql, values });
      if (options.failAt === call) throw new Error("simulated database failure");
      if (sql.includes("RETURNING id")) return { rows: [{ id: "a2100000-0000-4000-8000-000000000001" }] };
      return { rows: [] };
    },
    release() { statements.push({ sql: "RELEASE" }); }
  };
  const pool = { async connect() { return client; } } as unknown as Pool;
  return { pool, statements };
}

test("uses the restricted role and commits both admission inserts in one transaction", async () => {
  const fake = fakePool();
  const repository = new PostgresEngineAdmissionRepository(fake.pool, "tsrfarm-release-admission/test");
  const result = await repository.admitAtomically(fixture());
  assert.equal(result.attestationId, "a2100000-0000-4000-8000-000000000001");
  assert.equal(fake.statements[0]?.sql, "BEGIN");
  assert.equal(fake.statements[1]?.sql, "SET LOCAL ROLE tsrfarm_release_admission");
  assert.ok(fake.statements.some(x => x.sql.includes("INSERT INTO plant_analysis_engine_build_attestations")));
  assert.ok(fake.statements.some(x => x.sql.includes("INSERT INTO plant_analysis_engine_build_admission_events")));
  assert.equal(fake.statements.at(-2)?.sql, "COMMIT");
  assert.equal(fake.statements.at(-1)?.sql, "RELEASE");
  assert.ok(fake.statements.every(x => !/service_role|app_runtime/.test(x.sql)));
});

test("rolls back attestation insertion if replay-ledger insertion fails", async () => {
  const fake = fakePool({ failAt: 4 });
  const repository = new PostgresEngineAdmissionRepository(fake.pool, "tsrfarm-release-admission/test");
  await assert.rejects(() => repository.admitAtomically(fixture()), /simulated database failure/);
  assert.ok(fake.statements.some(x => x.sql === "ROLLBACK"));
  assert.ok(!fake.statements.some(x => x.sql === "COMMIT"));
  assert.equal(fake.statements.at(-1)?.sql, "RELEASE");
});

test("rejects empty admission service identity", () => {
  const fake = fakePool();
  assert.throws(() => new PostgresEngineAdmissionRepository(fake.pool, " "), /ENGINE_ADMISSION_IDENTITY_INVALID/);
});
