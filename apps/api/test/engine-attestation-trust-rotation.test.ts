import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { createSignedEngineBuildAttestation } from "../src/plant-analysis/engine-build-attestation-signer.js";
import {
  verifyEngineBuildAdmission,
  type EngineBuildInfo,
  type EngineAttestationRegistryRow
} from "../src/plant-analysis/engine-attestation-verifier.js";
import type { VerifiedGitHubReleaseIdentity } from "../src/plant-analysis/github-oidc-release-identity.js";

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
const identity: VerifiedGitHubReleaseIdentity = {
  issuer: "https://token.actions.githubusercontent.com",
  audience: "tsrfarm-release-admission",
  repository: "galleryabah-source/TSRFarm",
  repositoryId: "1489413865",
  repositoryOwner: "galleryabah-source",
  repositoryOwnerId: "316412431",
  workflowRef: "galleryabah-source/TSRFarm/.github/workflows/release-plant-analysis.yml@refs/heads/release/plant-analysis",
  workflowSha: "f".repeat(40),
  ref: "refs/heads/release/plant-analysis",
  sourceCommitSha: buildInfo.sourceCommitSha,
  eventName: "push",
  environment: "plant-analysis-release",
  runId: "123456789",
  runAttempt: 1,
  tokenId: "oidc-jti-123",
  subject: "repo:galleryabah-source/TSRFarm:environment:plant-analysis-release",
  builderIdentity: "github-actions://galleryabah-source/TSRFarm/galleryabah-source/TSRFarm/.github/workflows/release-plant-analysis.yml@refs/heads/release/plant-analysis",
  workflowRunUri: "https://github.com/galleryabah-source/TSRFarm/actions/runs/123456789"
};
const digest = "3".repeat(64);
const artifactDigest = "sha256:" + digest;
const artifactUri = "ghcr.io/galleryabah-source/tsrfarm-api@" + artifactDigest;
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const keyId = "test-key-rotation";
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
const signed = createSignedEngineBuildAttestation({
  buildInfo, identity, buildArtifactDigest: digest, buildArtifactUri: artifactUri,
  buildStartedAt: "2026-12-29T01:00:00Z",
  buildFinishedAt: "2026-12-29T01:02:00Z",
  signerKeyId: keyId, signerPrivateKey: privateKey
});
const row: EngineAttestationRegistryRow = {
  id: "a2100000-0000-4000-8000-000000000001",
  engine_version: buildInfo.engineVersion,
  source_commit_sha: buildInfo.sourceCommitSha,
  source_tree_sha: buildInfo.sourceTreeSha,
  build_artifact_sha256: digest,
  dependency_lock_sha256: buildInfo.dependencyLockSha256,
  runtime_contract_sha256: buildInfo.runtimeContractSha256,
  attestation_sha256: String(signed.document.attestationSha256),
  attestation_document: signed.document,
  signature_algorithm: signed.signatureAlgorithm,
  attestation_signature: signed.signatureBase64,
  signer_key_id: keyId,
  builder_identity: identity.builderIdentity,
  workflow_run_uri: identity.workflowRunUri
};
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
function trustStore(status: "active" | "retired") {
  const bytes = Buffer.from(JSON.stringify({
    schemaVersion: "tsrfarm-engine-trust-store-v1",
    keys: [{ keyId, algorithm: "ed25519", publicKeyPem, status }]
  }));
  return { bytes, digest: hash(bytes) };
}
function verify(status: "active" | "retired", options: {
  allowRetired?: boolean;
  registryRow?: EngineAttestationRegistryRow | null;
} = {}) {
  const store = trustStore(status);
  return verifyEngineBuildAdmission({
    buildInfo,
    deployedImageDigest: artifactDigest,
    trustStoreBytes: store.bytes,
    expectedTrustStoreSha256: store.digest,
    registryRow: options.registryRow === undefined ? row : options.registryRow,
    allowRetiredKeyForHistoricalVerification: options.allowRetired
  });
}

test("accepts a signature from an active trust-store key", () => {
  assert.equal(verify("active").status, "verified");
});

test("blocks a retired key for current runtime admission", () => {
  assert.deepEqual(verify("retired"), {
    status: "blocked", reasonCode: "ATTESTATION_KEY_NOT_TRUSTED"
  });
});

test("allows a retired key only when historical verification is explicitly requested", () => {
  assert.equal(verify("retired", { allowRetired: true }).status, "verified");
});

test("treats a revoked or unpublished attestation as absent from the published registry projection", () => {
  assert.deepEqual(verify("active", { registryRow: null }), {
    status: "blocked", reasonCode: "ATTESTATION_NOT_FOUND"
  });
});

test("blocks trust-store bytes that do not match the pinned digest", () => {
  const store = trustStore("active");
  const altered = Buffer.from(store.bytes.toString().replace("active", "retired"));
  const result = verifyEngineBuildAdmission({
    buildInfo, deployedImageDigest: artifactDigest,
    trustStoreBytes: altered, expectedTrustStoreSha256: store.digest,
    registryRow: row
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "TRUST_STORE_DIGEST_MISMATCH" });
});
