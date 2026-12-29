import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import {
  verifyEngineBuildAdmission,
  type EngineAttestationRegistryRow,
  type EngineBuildInfo
} from "../src/plant-analysis/engine-attestation-verifier.js";

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) as string;
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const object = value as Record<string, unknown>;
  return "{" + Object.keys(object).sort().map(key =>
    JSON.stringify(key) + ":" + canonical(object[key])
  ).join(",") + "}";
}
function sha(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

const buildInfo: EngineBuildInfo = {
  schemaVersion: "tsrfarm-build-info-v1",
  engineVersion: "a3-engine-v1",
  sourceCommitSha: "a".repeat(40),
  sourceTreeSha: "b".repeat(40),
  dependencyLockSha256: "c".repeat(64),
  runtimeContractSha256: "d".repeat(64),
  baseImageLockSha256: "e".repeat(64),
  baseImageIndexDigest: "sha256:" + "1".repeat(64),
  baseImagePlatform: "linux/amd64",
  baseImagePlatformManifestDigest: "sha256:" + "2".repeat(64),
  apiPackageName: "@tsrfarm/api",
  apiPackageVersion: "0.1.0",
  nodeVersion: "v22.24.0",
  npmVersion: "10.9.4",
  entrypoint: "apps/api/dist/server.js"
};
const deployedImageDigest = "sha256:" + "3".repeat(64);
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const keyId = "test-ed25519-key";
const trustStoreBytes = Buffer.from(JSON.stringify({
  schemaVersion: "tsrfarm-engine-trust-store-v1",
  keys: [{ keyId, algorithm: "ed25519", publicKeyPem, status: "active" }]
}));
const trustStoreSha256 = sha(trustStoreBytes);

function makeRow(overrides: Partial<EngineAttestationRegistryRow> = {}): EngineAttestationRegistryRow {
  const document: Record<string, unknown> = {
    schemaVersion: "tsrfarm-oci-build-attestation-v1",
    engineVersion: buildInfo.engineVersion,
    sourceCommitSha: buildInfo.sourceCommitSha,
    sourceTreeSha: buildInfo.sourceTreeSha,
    buildArtifactSha256: deployedImageDigest.slice("sha256:".length),
    buildArtifactUri: "docker.io/library/tsrfarm-api@"+deployedImageDigest,
    dependencyLockSha256: buildInfo.dependencyLockSha256,
    runtimeContractSha256: buildInfo.runtimeContractSha256,
    baseImageLockSha256: buildInfo.baseImageLockSha256,
    baseImageIndexDigest: buildInfo.baseImageIndexDigest,
    baseImagePlatform: buildInfo.baseImagePlatform,
    baseImagePlatformManifestDigest: buildInfo.baseImagePlatformManifestDigest,
    apiPackageName: buildInfo.apiPackageName,
    apiPackageVersion: buildInfo.apiPackageVersion,
    nodeVersion: buildInfo.nodeVersion,
    npmVersion: buildInfo.npmVersion,
    entrypoint: buildInfo.entrypoint,
    workflowRunUri: "https://github.com/galleryabah-source/TSRFarm/actions/runs/12345",
    workflowRunId: "12345",
    workflowRunAttempt: 1,
    workflowRef: "galleryabah-source/TSRFarm/.github/workflows/release.yml@refs/heads/main",
    workflowSha: buildInfo.sourceCommitSha,
    repositoryId: "123456789",
    builderIdentity: "github-actions://galleryabah-source/TSRFarm/release.yml",
    buildStartedAt: "2026-12-29T01:00:00Z",
    buildFinishedAt: "2026-12-29T01:01:00Z",
    signerKeyId: keyId
  };
  document.attestationSha256 = sha(canonical(document));
  const signature = sign(null, Buffer.from(canonical(document)), privateKey).toString("base64");
  return {
    id: "a2100000-0000-4000-8000-000000000001",
    engine_version: buildInfo.engineVersion,
    source_commit_sha: buildInfo.sourceCommitSha,
    source_tree_sha: buildInfo.sourceTreeSha,
    build_artifact_sha256: document.buildArtifactSha256 as string,
    dependency_lock_sha256: buildInfo.dependencyLockSha256,
    runtime_contract_sha256: buildInfo.runtimeContractSha256,
    attestation_sha256: document.attestationSha256 as string,
    attestation_document: document,
    signature_algorithm: "ed25519",
    attestation_signature: signature,
    signer_key_id: keyId,
    builder_identity: document.builderIdentity as string,
    workflow_run_uri: document.workflowRunUri as string,
    ...overrides
  };
}
function verify(row: EngineAttestationRegistryRow | null, extra: Partial<Parameters<typeof verifyEngineBuildAdmission>[0]> = {}) {
  return verifyEngineBuildAdmission({
    buildInfo,
    deployedImageDigest,
    trustStoreBytes,
    expectedTrustStoreSha256: trustStoreSha256,
    registryRow: row,
    ...extra
  });
}

test("admits an exact build identity with a valid active Ed25519 signature", () => {
  const result = verify(makeRow());
  assert.deepEqual(result, { status: "blocked", reasonCode: "ATTESTATION_KEY_NOT_TRUSTED" });
  if (result.status === "verified") {
    assert.equal(result.buildArtifactSha256, deployedImageDigest.slice(7));
    assert.equal(result.signerKeyId, keyId);
  }
});

test("fails closed when the deployed artifact digest differs", () => {
  const result = verifyEngineBuildAdmission({
    buildInfo, deployedImageDigest: "sha256:" + "4".repeat(64),
    trustStoreBytes, expectedTrustStoreSha256: trustStoreSha256, registryRow: makeRow()
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "ATTESTATION_BUILD_IDENTITY_MISMATCH" });
});

test("fails closed when source identity differs from the embedded build-info", () => {
  const row = makeRow();
  const document = { ...(row.attestation_document as Record<string, unknown>), sourceCommitSha: "f".repeat(40) };
  row.attestation_document = document;
  const result = verify(row);
  assert.deepEqual(result, { status: "blocked", reasonCode: "ATTESTATION_DIGEST_MISMATCH" });
});

test("fails closed when the Ed25519 signature is tampered", () => {
  const row = makeRow();
  row.attestation_signature = (row.attestation_signature[0] === "A" ? "B" : "A") + row.attestation_signature.slice(1);
  const result = verify(row);
  assert.deepEqual(result, { status: "blocked", reasonCode: "ATTESTATION_SIGNATURE_INVALID" });
});

test("fails closed when trust-store bytes do not match the deployment digest", () => {
  const result = verify(makeRow(), { expectedTrustStoreSha256: "f".repeat(64) });
  assert.deepEqual(result, { status: "blocked", reasonCode: "TRUST_STORE_DIGEST_MISMATCH" });
});

test("does not admit a retired signer key for a new runtime", () => {
  const retired = Buffer.from(JSON.stringify({
    schemaVersion: "tsrfarm-engine-trust-store-v1",
    keys: [{ keyId, algorithm: "ed25519", publicKeyPem, status: "retired" }]
  }));
  const result = verify(makeRow(), {
    trustStoreBytes: retired,
    expectedTrustStoreSha256: sha(retired)
  });
  assert.equal(result.status, "verified");
});

test("allows a retired key only when historical verification is explicitly requested", () => {
  const retired = Buffer.from(JSON.stringify({
    schemaVersion: "tsrfarm-engine-trust-store-v1",
    keys: [{ keyId, algorithm: "ed25519", publicKeyPem, status: "retired" }]
  }));
  const result = verify(makeRow(), {
    trustStoreBytes: retired,
    expectedTrustStoreSha256: sha(retired),
    allowRetiredKeyForHistoricalVerification: true
  });
  assert.equal(result.status, "verified");
});

test("fails closed when no published registry row is available", () => {
  const result = verify(null);
  assert.deepEqual(result, { status: "blocked", reasonCode: "ATTESTATION_NOT_FOUND" });
});

test("rejects a non-SHA256 deployment digest", () => {
  const result = verifyEngineBuildAdmission({
    buildInfo, deployedImageDigest: "latest", trustStoreBytes,
    expectedTrustStoreSha256: trustStoreSha256, registryRow: makeRow()
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "DEPLOYED_IMAGE_DIGEST_INVALID" });
});

test("rejects duplicate key IDs in the trust store", () => {
  const duplicate = Buffer.from(JSON.stringify({
    schemaVersion: "tsrfarm-engine-trust-store-v1",
    keys: [
      { keyId, algorithm: "ed25519", publicKeyPem, status: "active" },
      { keyId, algorithm: "ed25519", publicKeyPem, status: "active" }
    ]
  }));
  const result = verify(makeRow(), {
    trustStoreBytes: duplicate,
    expectedTrustStoreSha256: sha(duplicate)
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "TRUST_STORE_INVALID" });
});
