import { createHash, sign, type KeyObject } from "node:crypto";
import type { VerifiedGitHubReleaseIdentity } from "./github-oidc-release-identity.js";

export type EngineBuildInfoForSigning = {
  schemaVersion: "tsrfarm-build-info-v1";
  engineVersion: string;
  sourceCommitSha: string;
  sourceTreeSha: string;
  dependencyLockSha256: string;
  runtimeContractSha256: string;
  baseImageLockSha256: string;
  baseImageIndexDigest: string;
  baseImagePlatform: string;
  baseImagePlatformManifestDigest: string;
  apiPackageName: string;
  apiPackageVersion: string;
  nodeVersion: string;
  npmVersion: string;
  entrypoint: string;
};

export type SignedEngineBuildAttestation = {
  document: Record<string, unknown>;
  signatureAlgorithm: "ed25519";
  signatureBase64: string;
};

function canonicalizeJcs(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value) as string;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || !Number.isFinite(value)) {
      throw new Error("ATTESTATION_NUMBER_INVALID");
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalizeJcs).join(",") + "]";
  if (value !== null && typeof value === "object" &&
      (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return "{" + keys.map(key => {
      if (record[key] === undefined) throw new Error("ATTESTATION_UNDEFINED_PROPERTY");
      return JSON.stringify(key) + ":" + canonicalizeJcs(record[key]);
    }).join(",") + "}";
  }
  throw new Error("ATTESTATION_VALUE_INVALID");
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function validTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

/**
 * Builds a canonical, detached Ed25519 attestation after a separate component
 * has cryptographically verified GitHub Actions OIDC identity.
 *
 * The caller supplies an already-held private KeyObject from an isolated signer.
 * This function never generates, reads, exports, persists or transmits private keys.
 */
export function createSignedEngineBuildAttestation(input: {
  buildInfo: EngineBuildInfoForSigning;
  identity: VerifiedGitHubReleaseIdentity;
  buildArtifactDigest: string;
  buildArtifactUri: string;
  buildStartedAt: string;
  buildFinishedAt: string;
  signerKeyId: string;
  signerPrivateKey: KeyObject;
}): SignedEngineBuildAttestation {
  const {
    buildInfo, identity, buildArtifactDigest, buildArtifactUri,
    buildStartedAt, buildFinishedAt, signerKeyId, signerPrivateKey
  } = input;

  if (signerPrivateKey.type !== "private" || signerPrivateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("ATTESTATION_SIGNER_KEY_INVALID");
  }
  if (!/^[0-9a-f]{64}$/.test(buildArtifactDigest) ||
      !buildArtifactUri.endsWith("@sha256:" + buildArtifactDigest)) {
    throw new Error("ATTESTATION_ARTIFACT_IDENTITY_INVALID");
  }
  if (!/^[0-9a-f]{40}$/.test(buildInfo.sourceCommitSha) ||
      !/^[0-9a-f]{40}$/.test(buildInfo.sourceTreeSha) ||
      identity.sourceCommitSha !== buildInfo.sourceCommitSha ||
      identity.eventName !== "push" ||
      !identity.workflowRunUri.endsWith("/" + identity.runId) ||
      !Number.isSafeInteger(identity.runAttempt) || identity.runAttempt < 1 ||
      !/^[0-9]+$/.test(identity.repositoryId) ||
      !/^[0-9a-f]{40}$/.test(identity.workflowSha)) {
    throw new Error("ATTESTATION_SOURCE_IDENTITY_MISMATCH");
  }
  if (!nonEmpty(signerKeyId) || !validTimestamp(buildStartedAt) ||
      !validTimestamp(buildFinishedAt) || Date.parse(buildFinishedAt) < Date.parse(buildStartedAt)) {
    throw new Error("ATTESTATION_BUILD_METADATA_INVALID");
  }

  const unsignedDocument: Record<string, unknown> = {
    schemaVersion: "tsrfarm-oci-build-attestation-v1",
    engineVersion: buildInfo.engineVersion,
    sourceCommitSha: buildInfo.sourceCommitSha,
    sourceTreeSha: buildInfo.sourceTreeSha,
    buildArtifactSha256: buildArtifactDigest,
    buildArtifactUri,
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
    workflowRunUri: identity.workflowRunUri,
    workflowRunId: identity.runId,
    workflowRunAttempt: identity.runAttempt,
    workflowRef: identity.workflowRef,
    workflowSha: identity.workflowSha,
    repositoryId: identity.repositoryId,
    repository: identity.repository,
    repositoryOwnerId: identity.repositoryOwnerId,
    builderIdentity: identity.builderIdentity,
    buildStartedAt,
    buildFinishedAt,
    signerKeyId
  };
  const attestationSha256 = sha256(canonicalizeJcs(unsignedDocument));
  const document = { ...unsignedDocument, attestationSha256 };
  const canonicalSignedBytes = Buffer.from(canonicalizeJcs(document), "utf8");
  const signatureBase64 = sign(null, canonicalSignedBytes, signerPrivateKey).toString("base64");

  return {
    document,
    signatureAlgorithm: "ed25519",
    signatureBase64
  };
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}
