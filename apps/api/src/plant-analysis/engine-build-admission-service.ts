import type { JWTVerifyGetKey } from "jose";
import type {
  EngineBuildInfo,
  EngineAttestationRegistryRow
} from "./engine-attestation-verifier.js";
import { engineBuildInfoMatches, isValidEngineBuildInfo, verifyEngineBuildAdmission } from "./engine-attestation-verifier.js";
import {
  verifyGitHubReleaseIdentity,
  type GitHubReleaseIdentityPolicy,
  type VerifiedGitHubReleaseIdentity
} from "./github-oidc-release-identity.js";
import type { SignedEngineBuildAttestation } from "./engine-build-attestation-signer.js";

export type VerifiedOciBuildArtifact = {
  buildInfo: EngineBuildInfo;
  manifestDigest: string;
  immutableArtifactUri: string;
  imageLabelsVerified: true;
  baseImageProvenanceVerified: true;
  entrypointVerified: true;
};

export type EngineAdmissionRecord = {
  identity: VerifiedGitHubReleaseIdentity;
  buildInfo: EngineBuildInfo;
  artifact: VerifiedOciBuildArtifact;
  attestation: SignedEngineBuildAttestation;
  admissionPolicySha256: string;
};

export type EngineAdmissionRepository = {
  /**
   * Must use one database transaction to insert the A21 attestation row and
   * its A22.4c admission event. Unique constraints on OIDC jti and
   * repository/run/attempt are the durable replay fence. Any conflict rolls
   * back both inserts; callers must never retry with a new jti for the same run.
   */
  admitAtomically(record: EngineAdmissionRecord): Promise<{ attestationId: string }>;
};

export type EngineAdmissionServiceFailure =
  | "OIDC_TOKEN_INVALID"
  | "OIDC_IDENTITY_MISMATCH"
  | "OIDC_CLAIMS_INVALID"
  | "ARTIFACT_VERIFICATION_FAILED"
  | "BUILD_IDENTITY_MISMATCH"
  | "ATTESTATION_SIGNING_FAILED"
  | "ATTESTATION_SIGNATURE_INVALID"
  | "ADMISSION_POLICY_INVALID"
  | "ADMISSION_REPLAY_OR_CONFLICT"
  | "ADMISSION_STORAGE_UNAVAILABLE";

export type EngineAdmissionServiceResult =
  | {
      status: "admitted";
      attestationId: string;
      artifactSha256: string;
      signerKeyId: string;
      workflowRunUri: string;
    }
  | { status: "blocked"; reasonCode: EngineAdmissionServiceFailure };

export type EngineArtifactVerifier = {
  /**
   * Must fetch the immutable OCI artifact by digest, inspect its config/labels,
   * verify the embedded build-info, entrypoint, base-image lock and platform.
   * Never trust a tag or caller-supplied digest as proof.
   */
  verify(input: {
    artifactReference: string;
    expectedBuildInfo: unknown;
    expectedSourceCommitSha: string;
  }): Promise<VerifiedOciBuildArtifact>;
};

export type EngineAttestationSigner = {
  /** Calls an isolated signer; private key material must never enter this service. */
  sign(input: {
    buildInfo: EngineBuildInfo;
    identity: VerifiedGitHubReleaseIdentity;
    buildArtifactDigest: string;
    buildArtifactUri: string;
    buildStartedAt: string;
    buildFinishedAt: string;
  }): Promise<SignedEngineBuildAttestation>;
};

function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function validArtifact(value: unknown): value is VerifiedOciBuildArtifact {
  if (!value || typeof value !== "object") return false;
  const artifact = value as Partial<VerifiedOciBuildArtifact>;
  return artifact.imageLabelsVerified === true &&
    artifact.baseImageProvenanceVerified === true &&
    artifact.entrypointVerified === true &&
    typeof artifact.manifestDigest === "string" &&
    /^sha256:[0-9a-f]{64}$/.test(artifact.manifestDigest) &&
    typeof artifact.immutableArtifactUri === "string" &&
    artifact.immutableArtifactUri.endsWith("@" + artifact.manifestDigest) &&
    isValidEngineBuildInfo(artifact.buildInfo);
}

function registryCandidate(
  identity: VerifiedGitHubReleaseIdentity,
  buildInfo: EngineBuildInfo,
  artifact: VerifiedOciBuildArtifact,
  signed: SignedEngineBuildAttestation
): EngineAttestationRegistryRow {
  const document = signed.document;
  return {
    id: "00000000-0000-4000-8000-000000000001",
    engine_version: buildInfo.engineVersion,
    source_commit_sha: buildInfo.sourceCommitSha,
    source_tree_sha: buildInfo.sourceTreeSha,
    build_artifact_sha256: artifact.manifestDigest.slice("sha256:".length),
    dependency_lock_sha256: buildInfo.dependencyLockSha256,
    runtime_contract_sha256: buildInfo.runtimeContractSha256,
    attestation_sha256: String(document.attestationSha256 ?? ""),
    attestation_document: document,
    signature_algorithm: signed.signatureAlgorithm,
    attestation_signature: signed.signatureBase64,
    signer_key_id: String(document.signerKeyId ?? ""),
    builder_identity: identity.builderIdentity,
    workflow_run_uri: identity.workflowRunUri
  };
}

export async function admitPlantAnalysisEngineBuild(input: {
  oidcToken: string;
  oidcKeySet: JWTVerifyGetKey;
  identityPolicy: GitHubReleaseIdentityPolicy;
  expectedBuildInfo: unknown;
  artifactReference: string;
  buildStartedAt: string;
  buildFinishedAt: string;
  admissionPolicySha256: string;
  trustStoreBytes: Uint8Array;
  trustStoreSha256: string;
  artifactVerifier: EngineArtifactVerifier;
  signer: EngineAttestationSigner;
  repository: EngineAdmissionRepository;
}): Promise<EngineAdmissionServiceResult> {
  if (!validDigest(input.admissionPolicySha256)) {
    return { status: "blocked", reasonCode: "ADMISSION_POLICY_INVALID" };
  }

  const identityResult = await verifyGitHubReleaseIdentity({
    token: input.oidcToken,
    keySet: input.oidcKeySet,
    policy: input.identityPolicy
  });
  if (identityResult.status === "blocked") return identityResult;
  const identity = identityResult.identity;

  let artifact: VerifiedOciBuildArtifact;
  try {
    artifact = await input.artifactVerifier.verify({
      artifactReference: input.artifactReference,
      expectedBuildInfo: input.expectedBuildInfo,
      expectedSourceCommitSha: identity.sourceCommitSha
    });
  } catch {
    return { status: "blocked", reasonCode: "ARTIFACT_VERIFICATION_FAILED" };
  }
  if (!validArtifact(artifact) ||
      !isValidEngineBuildInfo(input.expectedBuildInfo) ||
      !engineBuildInfoMatches(artifact.buildInfo, input.expectedBuildInfo) ||
      !/^.+@sha256:[0-9a-f]{64}$/.test(input.artifactReference) ||
      input.artifactReference !== artifact.immutableArtifactUri ||
      artifact.buildInfo.sourceCommitSha !== identity.sourceCommitSha ||
      artifact.buildInfo.sourceCommitSha !== input.identityPolicy.expectedSourceCommitSha) {
    return { status: "blocked", reasonCode: "BUILD_IDENTITY_MISMATCH" };
  }

  let signed: SignedEngineBuildAttestation;
  try {
    signed = await input.signer.sign({
      buildInfo: artifact.buildInfo,
      identity,
      buildArtifactDigest: artifact.manifestDigest.slice("sha256:".length),
      buildArtifactUri: artifact.immutableArtifactUri,
      buildStartedAt: input.buildStartedAt,
      buildFinishedAt: input.buildFinishedAt
    });
  } catch {
    return { status: "blocked", reasonCode: "ATTESTATION_SIGNING_FAILED" };
  }

  const row = registryCandidate(identity, artifact.buildInfo, artifact, signed);
  const signatureCheck = verifyEngineBuildAdmission({
    buildInfo: artifact.buildInfo,
    deployedImageDigest: artifact.manifestDigest,
    trustStoreBytes: input.trustStoreBytes,
    expectedTrustStoreSha256: input.trustStoreSha256,
    registryRow: row
  });
  if (signatureCheck.status !== "verified") {
    return { status: "blocked", reasonCode: "ATTESTATION_SIGNATURE_INVALID" };
  }

  try {
    const result = await input.repository.admitAtomically({
      identity,
      buildInfo: artifact.buildInfo,
      artifact,
      attestation: signed,
      admissionPolicySha256: input.admissionPolicySha256
    });
    return {
      status: "admitted",
      attestationId: result.attestationId,
      artifactSha256: artifact.manifestDigest.slice("sha256:".length),
      signerKeyId: signatureCheck.signerKeyId,
      workflowRunUri: identity.workflowRunUri
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/unique|duplicate|replay|conflict/i.test(message)) {
      return { status: "blocked", reasonCode: "ADMISSION_REPLAY_OR_CONFLICT" };
    }
    return { status: "blocked", reasonCode: "ADMISSION_STORAGE_UNAVAILABLE" };
  }
}
