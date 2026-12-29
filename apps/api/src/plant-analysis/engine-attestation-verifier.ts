import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import type { KeyObject } from "node:crypto";

export type EngineBuildInfo = {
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

export type EngineAttestationRegistryRow = {
  id: string;
  engine_version: string;
  source_commit_sha: string;
  source_tree_sha: string;
  build_artifact_sha256: string;
  dependency_lock_sha256: string;
  runtime_contract_sha256: string;
  attestation_sha256: string;
  attestation_document: unknown;
  signature_algorithm: string;
  attestation_signature: string;
  signer_key_id: string;
  builder_identity: string;
  workflow_run_uri: string;
};

export type EngineTrustStore = {
  schemaVersion: "tsrfarm-engine-trust-store-v1";
  keys: Array<{
    keyId: string;
    algorithm: "ed25519";
    publicKeyPem: string;
    status: "active" | "retired";
  }>;
};

export type EngineAdmissionFailure =
  | "BUILD_INFO_INVALID"
  | "DEPLOYED_IMAGE_DIGEST_INVALID"
  | "TRUST_STORE_DIGEST_MISMATCH"
  | "TRUST_STORE_INVALID"
  | "ATTESTATION_NOT_FOUND"
  | "ATTESTATION_REVOKED_OR_UNPUBLISHED"
  | "ATTESTATION_DOCUMENT_INVALID"
  | "ATTESTATION_DIGEST_MISMATCH"
  | "ATTESTATION_SIGNATURE_INVALID"
  | "ATTESTATION_KEY_NOT_TRUSTED"
  | "ATTESTATION_BUILD_IDENTITY_MISMATCH";

export type EngineAdmissionResult =
  | { status: "verified"; attestationId: string; buildArtifactSha256: string; signerKeyId: string }
  | { status: "blocked"; reasonCode: EngineAdmissionFailure };

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function canonicalizeJcs(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value) as string;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isSafeInteger(value)) {
      throw new Error("JCS_NUMBER_OUT_OF_SUPPORTED_RANGE");
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(item => canonicalizeJcs(item)).join(",") + "]";
  }
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return "{" + keys.map(key => {
      const item = value[key];
      if (item === undefined) throw new Error("JCS_UNDEFINED_PROPERTY");
      return JSON.stringify(key) + ":" + canonicalizeJcs(item);
    }).join(",") + "}";
  }
  throw new Error("JCS_UNSUPPORTED_VALUE");
}

function sha256(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function isSha256Reference(value: unknown): value is string {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);
}

function validBuildInfo(value: unknown): value is EngineBuildInfo {
  if (!isObject(value)) return false;
  return value.schemaVersion === "tsrfarm-build-info-v1" &&
    typeof value.engineVersion === "string" && value.engineVersion.length > 0 &&
    typeof value.sourceCommitSha === "string" && /^[0-9a-f]{40}$/.test(value.sourceCommitSha) &&
    typeof value.sourceTreeSha === "string" && /^[0-9a-f]{40}$/.test(value.sourceTreeSha) &&
    isDigest(value.dependencyLockSha256) &&
    isDigest(value.runtimeContractSha256) &&
    isDigest(value.baseImageLockSha256) &&
    isSha256Reference(value.baseImageIndexDigest) &&
    value.baseImagePlatform === "linux/amd64" &&
    isSha256Reference(value.baseImagePlatformManifestDigest) &&
    typeof value.apiPackageName === "string" && value.apiPackageName.length > 0 &&
    typeof value.apiPackageVersion === "string" && value.apiPackageVersion.length > 0 &&
    value.nodeVersion === "v22.24.0" &&
    value.npmVersion === "10.9.4" &&
    value.entrypoint === "apps/api/dist/server.js";
}

export function engineBuildInfoMatches(left: unknown, right: unknown): boolean {
  if (!validBuildInfo(left) || !validBuildInfo(right)) return false;
  const keys: Array<keyof EngineBuildInfo> = [
    "schemaVersion","engineVersion","sourceCommitSha","sourceTreeSha",
    "dependencyLockSha256","runtimeContractSha256","baseImageLockSha256",
    "baseImageIndexDigest","baseImagePlatform","baseImagePlatformManifestDigest",
    "apiPackageName","apiPackageVersion","nodeVersion","npmVersion","entrypoint"
  ];
  return keys.every(key => left[key] === right[key]);
}

export function isValidEngineBuildInfo(value: unknown): value is EngineBuildInfo {
  return validBuildInfo(value);
}

function parseTrustStore(raw: Uint8Array, expectedDigest: string): EngineTrustStore | null {
  if (!isDigest(expectedDigest) || sha256(raw) !== expectedDigest) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    if (!isObject(parsed) || parsed.schemaVersion !== "tsrfarm-engine-trust-store-v1" ||
        !Array.isArray(parsed.keys) || parsed.keys.length === 0) return null;
    const ids = new Set<string>();
    const keys: EngineTrustStore["keys"] = [];
    for (const item of parsed.keys) {
      if (!isObject(item) || Object.keys(item).some(key => !["keyId","algorithm","publicKeyPem","status"].includes(key)) || typeof item.keyId !== "string" || !item.keyId.trim() ||
          item.algorithm !== "ed25519" || typeof item.publicKeyPem !== "string" ||
          !["active", "retired"].includes(String(item.status)) || ids.has(item.keyId)) return null;
      ids.add(item.keyId);
      const key = createPublicKey(item.publicKeyPem);
      if (key.type !== "public" || key.asymmetricKeyType !== "ed25519") return null;
      keys.push({
        keyId: item.keyId,
        algorithm: "ed25519",
        publicKeyPem: item.publicKeyPem,
        status: item.status as "active" | "retired"
      });
    }
    return { schemaVersion: "tsrfarm-engine-trust-store-v1", keys };
  } catch {
    return null;
  }
}

function unsignedPayload(document: JsonObject): JsonObject {
  const { attestationSha256: _omitted, ...unsigned } = document;
  return unsigned;
}

function matchesBuildIdentity(
  document: JsonObject,
  row: EngineAttestationRegistryRow,
  build: EngineBuildInfo,
  deployedDigest: string
): boolean {
  const expected: Record<string, unknown> = {
    schemaVersion: "tsrfarm-oci-build-attestation-v1",
    engineVersion: build.engineVersion,
    sourceCommitSha: build.sourceCommitSha,
    sourceTreeSha: build.sourceTreeSha,
    buildArtifactSha256: deployedDigest,
    dependencyLockSha256: build.dependencyLockSha256,
    runtimeContractSha256: build.runtimeContractSha256,
    baseImageLockSha256: build.baseImageLockSha256,
    baseImageIndexDigest: build.baseImageIndexDigest,
    baseImagePlatform: build.baseImagePlatform,
    baseImagePlatformManifestDigest: build.baseImagePlatformManifestDigest,
    apiPackageName: build.apiPackageName,
    apiPackageVersion: build.apiPackageVersion,
    nodeVersion: build.nodeVersion,
    npmVersion: build.npmVersion,
    entrypoint: build.entrypoint,
    signerKeyId: row.signer_key_id,
    builderIdentity: row.builder_identity,
    workflowRunUri: row.workflow_run_uri
  };
  for (const [key, value] of Object.entries(expected)) {
    if (document[key] !== value) return false;
  }
  const runId = document.workflowRunId;
  const runAttempt = document.workflowRunAttempt;
  const workflowSha = document.workflowSha;
  const repositoryId = document.repositoryId;
  const workflowRef = document.workflowRef;
  const buildStartedAt = document.buildStartedAt;
  const buildFinishedAt = document.buildFinishedAt;
  const artifactUri = document.buildArtifactUri;
  if (typeof runId !== "string" || !/^[1-9][0-9]*$/.test(runId) ||
      typeof runAttempt !== "number" || !Number.isSafeInteger(runAttempt) || runAttempt < 1 ||
      typeof workflowSha !== "string" || !/^[0-9a-f]{40}$/.test(workflowSha) ||
      typeof repositoryId !== "string" || !/^[0-9]+$/.test(repositoryId) ||
      typeof workflowRef !== "string" || !/^[^/]+\/[^/]+\/.github\/workflows\/[^@]+@refs\/heads\/[^ ]+$/.test(workflowRef) ||
      typeof artifactUri !== "string" || !artifactUri.endsWith("@sha256:" + deployedDigest) ||
      typeof buildStartedAt !== "string" || typeof buildFinishedAt !== "string" ||
      !Number.isFinite(Date.parse(buildStartedAt)) || !Number.isFinite(Date.parse(buildFinishedAt)) ||
      Date.parse(buildFinishedAt) < Date.parse(buildStartedAt) ||
      !/^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/[1-9][0-9]*$/.test(row.workflow_run_uri) ||
      !row.workflow_run_uri.endsWith("/" + runId)) return false;
  return row.engine_version === build.engineVersion &&
    row.source_commit_sha === build.sourceCommitSha &&
    row.source_tree_sha === build.sourceTreeSha &&
    row.build_artifact_sha256 === deployedDigest &&
    row.dependency_lock_sha256 === build.dependencyLockSha256 &&
    row.runtime_contract_sha256 === build.runtimeContractSha256 &&
    row.attestation_sha256 === document.attestationSha256 &&
    row.signature_algorithm === "ed25519";
}

export function verifyEngineBuildAdmission(input: {
  buildInfo: unknown;
  deployedImageDigest: string;
  trustStoreBytes: Uint8Array;
  expectedTrustStoreSha256: string;
  registryRow: EngineAttestationRegistryRow | null;
  allowRetiredKeyForHistoricalVerification?: boolean;
}): EngineAdmissionResult {
  if (!validBuildInfo(input.buildInfo)) return { status: "blocked", reasonCode: "BUILD_INFO_INVALID" };
  const deployed = input.deployedImageDigest;
  if (!/^sha256:[0-9a-f]{64}$/.test(deployed)) {
    return { status: "blocked", reasonCode: "DEPLOYED_IMAGE_DIGEST_INVALID" };
  }
  if (!isDigest(input.expectedTrustStoreSha256) ||
      sha256(input.trustStoreBytes) !== input.expectedTrustStoreSha256) {
    return { status: "blocked", reasonCode: "TRUST_STORE_DIGEST_MISMATCH" };
  }
  const trustStore = parseTrustStore(input.trustStoreBytes, input.expectedTrustStoreSha256);
  if (!trustStore) return { status: "blocked", reasonCode: "TRUST_STORE_INVALID" };
  const row = input.registryRow;
  if (!row) return { status: "blocked", reasonCode: "ATTESTATION_NOT_FOUND" };
  if (!isObject(row.attestation_document)) {
    return { status: "blocked", reasonCode: "ATTESTATION_DOCUMENT_INVALID" };
  }
  const document = row.attestation_document;
  const digest = document.attestationSha256;
  if (!isDigest(digest) || !isDigest(row.attestation_sha256)) {
    return { status: "blocked", reasonCode: "ATTESTATION_DOCUMENT_INVALID" };
  }

  let unsignedCanonical: string;
  let signedCanonical: string;
  try {
    unsignedCanonical = canonicalizeJcs(unsignedPayload(document));
    signedCanonical = canonicalizeJcs(document);
  } catch {
    return { status: "blocked", reasonCode: "ATTESTATION_DOCUMENT_INVALID" };
  }
  if (sha256(unsignedCanonical) !== digest || digest !== row.attestation_sha256) {
    return { status: "blocked", reasonCode: "ATTESTATION_DIGEST_MISMATCH" };
  }
  if (!matchesBuildIdentity(document, row, input.buildInfo, deployed.slice("sha256:".length))) {
    return { status: "blocked", reasonCode: "ATTESTATION_BUILD_IDENTITY_MISMATCH" };
  }

  const signer = trustStore.keys.find(key =>
    key.keyId === row.signer_key_id &&
    (key.status === "active" || (input.allowRetiredKeyForHistoricalVerification === true && key.status === "retired"))
  );
  if (!signer) return { status: "blocked", reasonCode: "ATTESTATION_KEY_NOT_TRUSTED" };

  try {
    if (row.attestation_signature.length !== 88 ||
        !/^[A-Za-z0-9+/]{86}==$/.test(row.attestation_signature)) {
      return { status: "blocked", reasonCode: "ATTESTATION_SIGNATURE_INVALID" };
    }
    const signature = Buffer.from(row.attestation_signature, "base64");
    if (signature.length !== 64 || signature.toString("base64") !== row.attestation_signature) {
      return { status: "blocked", reasonCode: "ATTESTATION_SIGNATURE_INVALID" };
    }
    const publicKey: KeyObject = createPublicKey(signer.publicKeyPem);
    if (!verifySignature(null, Buffer.from(signedCanonical, "utf8"), publicKey, signature)) {
      return { status: "blocked", reasonCode: "ATTESTATION_SIGNATURE_INVALID" };
    }
  } catch {
    return { status: "blocked", reasonCode: "ATTESTATION_SIGNATURE_INVALID" };
  }

  return {
    status: "verified",
    attestationId: row.id,
    buildArtifactSha256: row.build_artifact_sha256,
    signerKeyId: row.signer_key_id
  };
}
