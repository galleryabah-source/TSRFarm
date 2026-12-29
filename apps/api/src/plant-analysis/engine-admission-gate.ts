import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { Pool, PoolClient } from "pg";
import {
  verifyEngineBuildAdmission,
  type EngineAdmissionFailure,
  type EngineAdmissionResult,
  type EngineAttestationRegistryRow,
  type EngineBuildInfo
} from "./engine-attestation-verifier.js";

export type EngineAdmissionStatus =
  | { status: "verified"; attestationId: string; buildArtifactSha256: string; signerKeyId: string }
  | { status: "blocked"; reasonCode: EngineAdmissionFailure | "ADMISSION_CONFIGURATION_MISSING" | "ENGINE_ADMISSION_UNAVAILABLE" };

export type EngineAdmissionCheck =
  | {
      allowed: true;
      attestationId: string;
      buildArtifactSha256: string;
      sourceCommitSha: string;
      sourceTreeSha: string;
      dependencyLockSha256: string;
      runtimeContractSha256: string;
      attestationSha256: string;
      signerKeyId: string;
    }
  | { allowed: false; reasonCode: "ENGINE_BUILD_NOT_ATTESTED" | "ENGINE_ADMISSION_UNAVAILABLE" };

export interface EngineAdmissionGate {
  status(): EngineAdmissionStatus;
  checkForNewRun(client: PoolClient): Promise<EngineAdmissionCheck>;
}

type AdmissionConfig = {
  attestationId: string;
  deployedImageDigest: string;
  trustStorePath: string;
  trustStoreSha256: string;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const registryQuery = `
  SELECT id,engine_version,source_commit_sha,source_tree_sha,
    build_artifact_sha256,dependency_lock_sha256,runtime_contract_sha256,
    attestation_sha256,attestation_document,signature_algorithm,
    attestation_signature,signer_key_id,builder_identity,workflow_run_uri
  FROM published_plant_analysis_engine_build_attestations
  WHERE id=$1
  LIMIT 1
`;

function readConfig(env: NodeJS.ProcessEnv): AdmissionConfig | null {
  const attestationId = env.TSRFARM_ENGINE_ATTESTATION_ID;
  const deployedImageDigest = env.TSRFARM_DEPLOYED_IMAGE_DIGEST;
  const trustStorePath = env.TSRFARM_ENGINE_TRUSTED_PUBLIC_KEYS_FILE;
  const trustStoreSha256 = env.TSRFARM_ENGINE_TRUSTED_PUBLIC_KEYS_SHA256;
  if (!attestationId || !uuidPattern.test(attestationId) ||
      !deployedImageDigest || !/^sha256:[0-9a-f]{64}$/.test(deployedImageDigest) ||
      !trustStorePath || !isAbsolute(trustStorePath) ||
      !trustStoreSha256 || !/^[0-9a-f]{64}$/.test(trustStoreSha256)) return null;
  return { attestationId, deployedImageDigest, trustStorePath, trustStoreSha256 };
}

function blocked(reasonCode: EngineAdmissionFailure | "ADMISSION_CONFIGURATION_MISSING" | "ENGINE_ADMISSION_UNAVAILABLE"): EngineAdmissionStatus {
  return { status: "blocked", reasonCode };
}

function verifyRow(input: {
  buildInfo: unknown;
  deployedImageDigest: string;
  trustStoreBytes: Uint8Array;
  trustStoreSha256: string;
  row: EngineAttestationRegistryRow | null;
}): EngineAdmissionResult {
  return verifyEngineBuildAdmission({
    buildInfo: input.buildInfo,
    deployedImageDigest: input.deployedImageDigest,
    trustStoreBytes: input.trustStoreBytes,
    expectedTrustStoreSha256: input.trustStoreSha256,
    registryRow: input.row
  });
}

export async function loadEngineAdmissionGate(
  pool: Pool,
  env: NodeJS.ProcessEnv = process.env
): Promise<EngineAdmissionGate> {
  const config = readConfig(env);
  if (!config) {
    const state = blocked("ADMISSION_CONFIGURATION_MISSING");
    return {
      status: () => state,
      checkForNewRun: async () => ({ allowed: false, reasonCode: "ENGINE_BUILD_NOT_ATTESTED" })
    };
  }

  let buildInfo: EngineBuildInfo;
  let trustStoreBytes: Buffer;
  try {
    const [buildInfoRaw, trustStoreRaw] = await Promise.all([
      readFile("/app/build-info.json"),
      readFile(config.trustStorePath)
    ]);
    buildInfo = JSON.parse(buildInfoRaw.toString("utf8")) as EngineBuildInfo;
    trustStoreBytes = trustStoreRaw;
  } catch {
    const state = blocked("BUILD_INFO_INVALID");
    return {
      status: () => state,
      checkForNewRun: async () => ({ allowed: false, reasonCode: "ENGINE_BUILD_NOT_ATTESTED" })
    };
  }

  let startupRow: EngineAttestationRegistryRow | null;
  try {
    const result = await pool.query<EngineAttestationRegistryRow>(registryQuery, [config.attestationId]);
    startupRow = result.rows[0] ?? null;
  } catch {
    const state = blocked("ENGINE_ADMISSION_UNAVAILABLE");
    return {
      status: () => state,
      checkForNewRun: async () => ({ allowed: false, reasonCode: "ENGINE_ADMISSION_UNAVAILABLE" })
    };
  }

  const startupVerification = verifyRow({
    buildInfo,
    deployedImageDigest: config.deployedImageDigest,
    trustStoreBytes,
    trustStoreSha256: config.trustStoreSha256,
    row: startupRow
  });
  if (startupVerification.status !== "verified" ||
      startupVerification.attestationId !== config.attestationId) {
    const state = blocked(startupVerification.status === "blocked"
      ? startupVerification.reasonCode
      : "ATTESTATION_BUILD_IDENTITY_MISMATCH");
    return {
      status: () => state,
      checkForNewRun: async () => ({ allowed: false, reasonCode: "ENGINE_BUILD_NOT_ATTESTED" })
    };
  }

  const verifiedState: EngineAdmissionStatus = {
    status: "verified",
    attestationId: startupVerification.attestationId,
    buildArtifactSha256: startupVerification.buildArtifactSha256,
    signerKeyId: startupVerification.signerKeyId
  };

  return {
    status: () => verifiedState,
    checkForNewRun: async (client: PoolClient) => {
      try {
        const result = await client.query<EngineAttestationRegistryRow>(registryQuery, [config.attestationId]);
        const current = result.rows[0] ?? null;
        if (!current) return { allowed: false, reasonCode: "ENGINE_BUILD_NOT_ATTESTED" };
        const verification = verifyRow({
          buildInfo,
          deployedImageDigest: config.deployedImageDigest,
          trustStoreBytes,
          trustStoreSha256: config.trustStoreSha256,
          row: current
        });
        if (verification.status !== "verified" ||
            verification.attestationId !== config.attestationId) {
          return { allowed: false, reasonCode: "ENGINE_BUILD_NOT_ATTESTED" };
        }
        return {
          allowed: true,
          attestationId: verification.attestationId,
          buildArtifactSha256: verification.buildArtifactSha256,
          sourceCommitSha: buildInfo.sourceCommitSha,
          sourceTreeSha: buildInfo.sourceTreeSha,
          dependencyLockSha256: buildInfo.dependencyLockSha256,
          runtimeContractSha256: buildInfo.runtimeContractSha256,
          attestationSha256: current.attestation_sha256,
          signerKeyId: verification.signerKeyId
        };
      } catch {
        return { allowed: false, reasonCode: "ENGINE_ADMISSION_UNAVAILABLE" };
      }
    }
  };
}
