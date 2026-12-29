import assert from "node:assert/strict";
import { generateKeyPair, exportJWK, SignJWT, createLocalJWKSet } from "jose";
import test from "node:test";
import {
  GITHUB_ACTIONS_OIDC_ISSUER,
  verifyGitHubReleaseIdentity,
  type GitHubReleaseIdentityPolicy
} from "../src/plant-analysis/github-oidc-release-identity.js";

const repository = "galleryabah-source/TSRFarm";
const repositoryId = "1489413865";
const repositoryOwner = "galleryabah-source";
const repositoryOwnerId = "316412431";
const sourceSha = "a".repeat(40);
const workflowSha = "b".repeat(40);
const workflowRef = `${repository}/.github/workflows/release-plant-analysis.yml@refs/heads/release/plant-analysis`;
const protectedRef = "refs/heads/release/plant-analysis";
const environment = "plant-analysis-release";
const audience = "tsrfarm-release-admission";
const keyId = "github-oidc-test-key";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = await exportJWK(publicKey);
Object.assign(jwk, { kid: keyId, alg: "RS256", use: "sig" });
const keySet = createLocalJWKSet({ keys: [jwk] });

const policy: GitHubReleaseIdentityPolicy = {
  audience,
  repository,
  repositoryId,
  repositoryOwner,
  repositoryOwnerId,
  workflowRef,
  workflowSha,
  protectedRef,
  environment,
  expectedSourceCommitSha: sourceSha
};

async function token(overrides: Record<string, unknown> = {}, options: {
  subject?: string;
  tokenAudience?: string;
  expired?: boolean;
  jti?: string;
} = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    repository,
    repository_id: repositoryId,
    repository_owner: repositoryOwner,
    repository_owner_id: repositoryOwnerId,
    workflow_ref: workflowRef,
    workflow_sha: workflowSha,
    ref: protectedRef,
    ref_type: "branch",
    sha: sourceSha,
    event_name: "push",
    environment,
    run_id: "123456789",
    run_attempt: "1",
    ...overrides
  };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: keyId })
    .setIssuer(GITHUB_ACTIONS_OIDC_ISSUER)
    .setAudience(options.tokenAudience ?? audience)
    .setSubject(options.subject ?? `repo:${repository}:environment:${environment}`)
    .setJti(options.jti ?? "test-jti-123456789")
    .setIssuedAt(options.expired ? now - 600 : now)
    .setExpirationTime(options.expired ? now - 300 : now + 300)
    .sign(privateKey);
}

test("verifies an exact protected GitHub Actions release identity", async () => {
  const result = await verifyGitHubReleaseIdentity({
    token: await token(), keySet, policy
  });
  assert.equal(result.status, "verified");
  if (result.status === "verified") {
    assert.equal(result.identity.repositoryId, repositoryId);
    assert.equal(result.identity.sourceCommitSha, sourceSha);
    assert.equal(result.identity.runId, "123456789");
    assert.equal(result.identity.runAttempt, 1);
    assert.equal(result.identity.workflowRunUri,
      `https://github.com/${repository}/actions/runs/123456789`);
  }
});

test("rejects an invalid JWT signature", async () => {
  const other = await generateKeyPair("RS256");
  const forged = await new SignJWT({
    repository, repository_id: repositoryId, repository_owner: repositoryOwner,
    repository_owner_id: repositoryOwnerId, workflow_ref: workflowRef,
    workflow_sha: workflowSha, ref: protectedRef, ref_type: "branch",
    sha: sourceSha, event_name: "push", environment,
    run_id: "123456789", run_attempt: "1"
  }).setProtectedHeader({ alg: "RS256", kid: keyId })
    .setIssuer(GITHUB_ACTIONS_OIDC_ISSUER).setAudience(audience)
    .setSubject(`repo:${repository}:environment:${environment}`)
    .setJti("forged-jti").setIssuedAt().setExpirationTime("5m").sign(other.privateKey);
  const result = await verifyGitHubReleaseIdentity({ token: forged, keySet, policy });
  assert.deepEqual(result, { status: "blocked", reasonCode: "OIDC_TOKEN_INVALID" });
});

test("rejects expired tokens", async () => {
  const result = await verifyGitHubReleaseIdentity({
    token: await token({}, { expired: true }), keySet, policy
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "OIDC_TOKEN_INVALID" });
});

test("rejects wrong audience", async () => {
  const result = await verifyGitHubReleaseIdentity({
    token: await token({}, { tokenAudience: "another-service" }), keySet, policy
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "OIDC_TOKEN_INVALID" });
});

test("rejects pull request events and unprotected refs", async () => {
  for (const claims of [
    { event_name: "pull_request" },
    { ref: "refs/heads/feature/untrusted" },
    { ref_type: "tag" }
  ]) {
    const result = await verifyGitHubReleaseIdentity({
      token: await token(claims), keySet, policy
    });
    assert.deepEqual(result, { status: "blocked", reasonCode: "OIDC_IDENTITY_MISMATCH" });
  }
});

test("rejects a fork or different repository even when the JWT signature is valid", async () => {
  const result = await verifyGitHubReleaseIdentity({
    token: await token({
      repository: "attacker/TSRFarm",
      repository_id: "999999999",
      repository_owner: "attacker",
      repository_owner_id: "999999"
    }), keySet, policy
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "OIDC_IDENTITY_MISMATCH" });
});

test("rejects an unapproved workflow revision and source commit", async () => {
  for (const claims of [
    { workflow_sha: "c".repeat(40) },
    { sha: "d".repeat(40) },
    { workflow_ref: `${repository}/.github/workflows/other.yml@${protectedRef}` }
  ]) {
    const result = await verifyGitHubReleaseIdentity({
      token: await token(claims), keySet, policy
    });
    assert.deepEqual(result, { status: "blocked", reasonCode: "OIDC_IDENTITY_MISMATCH" });
  }
});

test("rejects an unapproved deployment environment and subject", async () => {
  const result = await verifyGitHubReleaseIdentity({
    token: await token({ environment: "development" }), keySet, policy
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "OIDC_IDENTITY_MISMATCH" });
});

test("rejects run identifiers outside PostgreSQL bigint and integer bounds", async () => {
  for (const claims of [
    { run_id: "9223372036854775808" },
    { run_attempt: "2147483648" },
    { run_attempt: "9007199254740993" },
  ]) {
    const result = await verifyGitHubReleaseIdentity({
      token: await token(claims), keySet, policy
    });
    assert.deepEqual(result, { status: "blocked", reasonCode: "OIDC_CLAIMS_INVALID" });
  }
});

test("rejects an OIDC jti longer than the durable replay ledger accepts", async () => {
  const result = await verifyGitHubReleaseIdentity({
    token: await token({}, { jti: "j".repeat(257) }), keySet, policy
  });
  assert.deepEqual(result, { status: "blocked", reasonCode: "OIDC_CLAIMS_INVALID" });
});

test("rejects malformed or oversized token input and malformed policy", async () => {
  assert.deepEqual(
    await verifyGitHubReleaseIdentity({ token: "x".repeat(16_385), keySet, policy }),
    { status: "blocked", reasonCode: "OIDC_CLAIMS_INVALID" }
  );
  assert.deepEqual(
    await verifyGitHubReleaseIdentity({
      token: await token(), keySet, policy: { ...policy, workflowSha: "not-a-sha" }
    }),
    { status: "blocked", reasonCode: "OIDC_CLAIMS_INVALID" }
  );
});
