import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  createLocalJWKSet, exportJWK, generateKeyPair, SignJWT
} from "jose";
import test from "node:test";
import {
  admitPlantAnalysisEngineBuild,
  type EngineAdmissionRecord,
} from "../src/plant-analysis/engine-build-admission-service.js";
import {
  createSignedEngineBuildAttestation,
  type EngineBuildInfoForSigning
} from "../src/plant-analysis/engine-build-attestation-signer.js";
import type { EngineBuildInfo } from "../src/plant-analysis/engine-attestation-verifier.js";
import {
  verifyGitHubReleaseIdentity,
  type VerifiedGitHubReleaseIdentity
} from "../src/plant-analysis/github-oidc-release-identity.js";

const repository = "galleryabah-source/TSRFarm";
const repositoryId = "1489413865";
const repositoryOwner = "galleryabah-source";
const repositoryOwnerId = "316412431";
const sourceSha = "a".repeat(40);
const workflowSha = "b".repeat(40);
const protectedRef = "refs/heads/release/plant-analysis";
const workflowRef = `${repository}/.github/workflows/release-plant-analysis.yml@${protectedRef}`;
const environment = "plant-analysis-release";
const audience = "tsrfarm-release-admission";
const buildInfo: EngineBuildInfo = {
  schemaVersion: "tsrfarm-build-info-v1",
  engineVersion: "a3-engine-v1",
  sourceCommitSha: sourceSha,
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
};
const artifactDigest = "3".repeat(64);
const manifestDigest = "sha256:" + artifactDigest;
const artifactUri = "ghcr.io/galleryabah-source/tsrfarm-api@" + manifestDigest;
const { privateKey: signingPrivateKey, publicKey: signingPublicKey } = generateKeyPairSync("ed25519");
const signerKeyId = "admission-test-key";
const publicKeyPem = signingPublicKey.export({ type: "spki", format: "pem" }).toString();
const trustStoreBytes = Buffer.from(JSON.stringify({
  schemaVersion: "tsrfarm-engine-trust-store-v1",
  keys: [{ keyId: signerKeyId, algorithm: "ed25519", publicKeyPem, status: "active" }]
}));
const sha = (v: Uint8Array | string) => createHash("sha256").update(v).digest("hex");
const trustStoreSha256 = sha(trustStoreBytes);
const admissionPolicySha256 = "9".repeat(64);
const { publicKey: oidcPublicKey, privateKey: oidcPrivateKey } = await generateKeyPair("RS256");
const oidcJwk = await exportJWK(oidcPublicKey);
Object.assign(oidcJwk, { kid: "oidc-test", alg: "RS256", use: "sig" });
const oidcKeySet = createLocalJWKSet({ keys: [oidcJwk] });
const identityPolicy = {
  audience, repository, repositoryId, repositoryOwner, repositoryOwnerId,
  workflowRef, workflowSha, protectedRef, environment,
  expectedSourceCommitSha: sourceSha
};

async function token(overrides: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    repository, repository_id: repositoryId, repository_owner: repositoryOwner,
    repository_owner_id: repositoryOwnerId, workflow_ref: workflowRef,
    workflow_sha: workflowSha, ref: protectedRef, ref_type: "branch",
    sha: sourceSha, event_name: "push", environment,
    run_id: "123456789", run_attempt: "1", ...overrides
  }).setProtectedHeader({ alg: "RS256", kid: "oidc-test" })
    .setIssuer("https://token.actions.githubusercontent.com")
    .setAudience(audience)
    .setSubject(`repo:${repository}:environment:${environment}`)
    .setJti("oidc-jti-123")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(oidcPrivateKey);
}

const artifactVerifier = {
  async verify(input: { expectedSourceCommitSha: string }) {
    if (input.expectedSourceCommitSha !== sourceSha) throw new Error("source mismatch");
    return {
      buildInfo,
      manifestDigest,
      immutableArtifactUri: artifactUri,
      imageLabelsVerified: true as const,
      baseImageProvenanceVerified: true as const,
      entrypointVerified: true as const
    };
  }
};

const signer = {
  async sign(input: {
    buildInfo: EngineBuildInfoForSigning;
    identity: VerifiedGitHubReleaseIdentity;
    buildArtifactDigest: string;
    buildArtifactUri: string;
    buildStartedAt: string;
    buildFinishedAt: string;
  }) {
    return createSignedEngineBuildAttestation({
      ...input,
      signerKeyId,
      signerPrivateKey: signingPrivateKey
    });
  }
};

function repositoryStub(overrides: {
  fail?: string;
  calls?: EngineAdmissionRecord[];
} = {}) {
  const calls = overrides.calls ?? [];
  return {
    calls,
    async admitAtomically(record: EngineAdmissionRecord) {
      calls.push(record);
      if (overrides.fail) throw new Error(overrides.fail);
      return { attestationId: "a2100000-0000-4000-8000-000000000001" };
    }
  };
}

async function admit(overrides: Record<string, unknown> = {}) {
  const repositoryValue = (overrides.repository as ReturnType<typeof repositoryStub> | undefined) ?? repositoryStub();
  const result = await admitPlantAnalysisEngineBuild({
    oidcToken: await token(),
    oidcKeySet,
    identityPolicy,
    expectedBuildInfo: buildInfo,
    artifactReference: artifactUri,
    buildStartedAt: "2026-12-29T01:00:00Z",
    buildFinishedAt: "2026-12-29T01:02:00Z",
    admissionPolicySha256,
    trustStoreBytes,
    trustStoreSha256,
    artifactVerifier,
    signer,
    ...overrides,
    repository: repositoryValue
  });
  return { result, repository: repositoryValue };
}

test("verified OIDC identity is accepted by the detached signer boundary", async () => {
  const verified = await verifyGitHubReleaseIdentity({
    token: await token(), keySet: oidcKeySet, policy: identityPolicy
  });
  assert.equal(verified.status, "verified", JSON.stringify(verified));
  if (verified.status === "verified") {
    assert.doesNotThrow(() => createSignedEngineBuildAttestation({
      buildInfo,
      identity: verified.identity,
      buildArtifactDigest: artifactDigest,
      buildArtifactUri: artifactUri,
      buildStartedAt: "2026-12-29T01:00:00Z",
      buildFinishedAt: "2026-12-29T01:02:00Z",
      signerKeyId,
      signerPrivateKey: signingPrivateKey
    }));
  }
});

test("admits only after OIDC, artifact metadata and Ed25519 verification", async () => {
  const { result, repository } = await admit();
  assert.equal(result.status, "admitted", JSON.stringify(result));
  assert.equal(repository.calls.length, 1);
  assert.equal(repository.calls[0]?.identity.sourceCommitSha, sourceSha);
  assert.equal(repository.calls[0]?.artifact.manifestDigest, manifestDigest);
});

test("rejects invalid OIDC before artifact access or database writes", async () => {
  const repository = repositoryStub();
  let artifactCalls = 0;
  const result = await admitPlantAnalysisEngineBuild({
    oidcToken: "invalid",
    oidcKeySet,
    identityPolicy,
    expectedBuildInfo: buildInfo,
    artifactReference: artifactUri,
    buildStartedAt: "2026-12-29T01:00:00Z",
    buildFinishedAt: "2026-12-29T01:02:00Z",
    admissionPolicySha256,
    trustStoreBytes,
    trustStoreSha256,
    artifactVerifier: { async verify() { artifactCalls++; throw new Error("must not run"); } },
    signer,
    repository
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "OIDC_TOKEN_INVALID" });
  assert.equal(artifactCalls, 0);
  assert.equal(repository.calls.length, 0);
});

test("rejects artifact metadata that is not independently verified", async () => {
  const repository = repositoryStub();
  const { result } = await admit({
    artifactVerifier: { async verify() { throw new Error("OCI metadata mismatch"); } },
    repository
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "ARTIFACT_VERIFICATION_FAILED" });
  assert.equal(repository.calls.length, 0);
});

test("rejects artifact/source mismatch before signing or storage", async () => {
  const repository = repositoryStub();
  const { result } = await admit({
    artifactVerifier: {
      async verify() {
        return {
          buildInfo: { ...buildInfo, sourceCommitSha: "8".repeat(40) },
          manifestDigest,
          immutableArtifactUri: artifactUri,
          imageLabelsVerified: true as const,
          baseImageProvenanceVerified: true as const,
          entrypointVerified: true as const
        };
      }
    },
    repository
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "BUILD_IDENTITY_MISMATCH" });
  assert.equal(repository.calls.length, 0);
});

test("rejects any build-info field mismatch before signing or storage", async () => {
  const repository = repositoryStub();
  const { result } = await admit({
    expectedBuildInfo: { ...buildInfo, dependencyLockSha256: "7".repeat(64) },
    repository
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "BUILD_IDENTITY_MISMATCH" });
  assert.equal(repository.calls.length, 0);
});

test("rejects invalid signature from an untrusted signer before storage", async () => {
  const repository = repositoryStub();
  const { result } = await admit({
    signer: {
      async sign(input: Parameters<typeof signer.sign>[0]) {
        const signed = await signer.sign(input);
        return { ...signed, signatureBase64: "A".repeat(88) };
      }
    },
    repository
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "ATTESTATION_SIGNATURE_INVALID" });
  assert.equal(repository.calls.length, 0);
});

test("rejects OIDC jti/run replay or uniqueness conflict atomically", async () => {
  const repository = repositoryStub({ fail: "unique constraint duplicate replay" });
  const { result } = await admit({ repository });
  assert.deepEqual(result, { status: "blocked", reasonCode: "ADMISSION_REPLAY_OR_CONFLICT" });
  assert.equal(repository.calls.length, 1);
});

test("fails closed when the admission store is unavailable", async () => {
  const repository = repositoryStub({ fail: "database connection unavailable" });
  const { result } = await admit({ repository });
  assert.deepEqual(result, { status: "blocked", reasonCode: "ADMISSION_STORAGE_UNAVAILABLE" });
  assert.equal(repository.calls.length, 1);
});

test("rejects a malformed admission policy digest before external work", async () => {
  const repository = repositoryStub();
  const { result } = await admit({ admissionPolicySha256: "not-a-digest", repository });
  assert.deepEqual(result, { status: "blocked", reasonCode: "ADMISSION_POLICY_INVALID" });
  assert.equal(repository.calls.length, 0);
});
