import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify as verifySignature } from "node:crypto";
import test from "node:test";
import {
  createSignedEngineBuildAttestation,
  type EngineBuildInfoForSigning
} from "../src/plant-analysis/engine-build-attestation-signer.js";
import type { VerifiedGitHubReleaseIdentity } from "../src/plant-analysis/github-oidc-release-identity.js";

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) as string;
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const object = value as Record<string, unknown>;
  return "{" + Object.keys(object).sort().map(key =>
    JSON.stringify(key) + ":" + canonical(object[key])
  ).join(",") + "}";
}
function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const buildInfo: EngineBuildInfoForSigning = {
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
  builderIdentity: "github-actions://galleryabah-source/TSRFarm/" + "galleryabah-source/TSRFarm/.github/workflows/release-plant-analysis.yml@refs/heads/release/plant-analysis",
  workflowRunUri: "https://github.com/galleryabah-source/TSRFarm/actions/runs/123456789"
};
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const digest = "3".repeat(64);
const artifactUri = "ghcr.io/galleryabah-source/tsrfarm-api@sha256:" + digest;
const times = {
  buildStartedAt: "2026-12-29T01:00:00Z",
  buildFinishedAt: "2026-12-29T01:02:00Z"
};

function sign(overrides: Partial<Parameters<typeof createSignedEngineBuildAttestation>[0]> = {}) {
  return createSignedEngineBuildAttestation({
    buildInfo, identity, buildArtifactDigest: digest, buildArtifactUri: artifactUri,
    ...times, signerKeyId: "test-key-1", signerPrivateKey: privateKey,
    ...overrides
  });
}

test("creates canonical detached Ed25519 provenance bound to verified OIDC identity", () => {
  const result = sign();
  const unsigned = { ...result.document };
  delete unsigned.attestationSha256;
  assert.equal(result.signatureAlgorithm, "ed25519");
  assert.equal(result.document.attestationSha256, sha(canonical(unsigned)));
  assert.equal(result.document.buildArtifactSha256, digest);
  assert.equal(result.document.workflowRunUri, identity.workflowRunUri);
  assert.equal(result.document.workflowRunAttempt, 1);
  assert.equal(result.document.sourceCommitSha, buildInfo.sourceCommitSha);
  assert.equal(Buffer.from(result.signatureBase64, "base64").length, 64);
  assert.equal(
    verifySignature(null, Buffer.from(canonical(result.document)), publicKey,
      Buffer.from(result.signatureBase64, "base64")),
    true
  );
});

test("rejects a source commit that differs from the verified OIDC identity", () => {
  assert.throws(
    () => sign({ buildInfo: { ...buildInfo, sourceCommitSha: "9".repeat(40) } }),
    /ATTESTATION_SOURCE_IDENTITY_MISMATCH/
  );
});

test("rejects a non-push identity and an invalid run attempt", () => {
  assert.throws(
    () => sign({ identity: { ...identity, eventName: "pull_request" as unknown as "push" } }),
    /ATTESTATION_SOURCE_IDENTITY_MISMATCH/
  );
  assert.throws(
    () => sign({ identity: { ...identity, runAttempt: 0 } }),
    /ATTESTATION_SOURCE_IDENTITY_MISMATCH/
  );
});

test("rejects artifact digest and immutable URI mismatch", () => {
  assert.throws(
    () => sign({ buildArtifactUri: "ghcr.io/galleryabah-source/tsrfarm-api:latest" }),
    /ATTESTATION_ARTIFACT_IDENTITY_INVALID/
  );
  assert.throws(
    () => sign({ buildArtifactDigest: "not-a-digest" }),
    /ATTESTATION_ARTIFACT_IDENTITY_INVALID/
  );
});

test("rejects forged OIDC identity fields at the signer boundary", () => {
  assert.throws(
    () => sign({ identity: { ...identity, issuer: "https://attacker.example" as typeof identity.issuer } }),
    /ATTESTATION_SOURCE_IDENTITY_MISMATCH/
  );
  assert.throws(
    () => sign({ identity: { ...identity, subject: "repo:attacker/repo:environment:plant-analysis-release" } }),
    /ATTESTATION_SOURCE_IDENTITY_MISMATCH/
  );
});

test("rejects an invalid signer key type", () => {
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  assert.throws(
    () => sign({ signerPrivateKey: rsa.privateKey }),
    /ATTESTATION_SIGNER_KEY_INVALID/
  );
});

test("rejects invalid or reversed build timestamps", () => {
  assert.throws(
    () => sign({ buildStartedAt: "2026-12-29 01:00:00" }),
    /ATTESTATION_BUILD_METADATA_INVALID/
  );
  assert.throws(
    () => sign({
      buildStartedAt: "2026-12-29T01:02:00Z",
      buildFinishedAt: "2026-12-29T01:00:00Z"
    }),
    /ATTESTATION_BUILD_METADATA_INVALID/
  );
});
