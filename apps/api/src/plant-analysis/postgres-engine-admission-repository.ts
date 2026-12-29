import type { Pool } from "pg";
import type {
  EngineAdmissionRecord,
  EngineAdmissionRepository
} from "./engine-build-admission-service.js";

/**
 * PostgreSQL adapter for the independent admission workload.
 *
 * The connecting database principal must be separately authenticated and have
 * membership in tsrfarm_release_admission. The adapter explicitly SET LOCAL
 * ROLE inside a transaction; it never uses service_role or app_runtime.
 */
export class PostgresEngineAdmissionRepository implements EngineAdmissionRepository {
  constructor(
    private readonly pool: Pool,
    private readonly admissionIdentity: string
  ) {
    if (!admissionIdentity.trim() || admissionIdentity.length > 240) {
      throw new Error("ENGINE_ADMISSION_IDENTITY_INVALID");
    }
  }

  async admitAtomically(record: EngineAdmissionRecord): Promise<{ attestationId: string }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE tsrfarm_release_admission");

      const document = record.attestation.document;
      const runId = record.identity.runId;
      const runAttempt = record.identity.runAttempt;
      const startedAt = document.buildStartedAt;
      const finishedAt = document.buildFinishedAt;
      if (typeof startedAt !== "string" || typeof finishedAt !== "string") {
        throw new Error("ENGINE_ADMISSION_BUILD_TIMESTAMPS_MISSING");
      }

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO plant_analysis_engine_build_attestations (
          engine_version, source_commit_sha, source_tree_sha,
          build_artifact_sha256, dependency_lock_sha256, runtime_contract_sha256,
          attestation_sha256, attestation_document, signature_algorithm,
          attestation_signature, signer_key_id, builder_identity, workflow_run_uri,
          build_started_at, build_finished_at, admission_verified_by,
          admission_verification_method, admission_verified_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,
          $14::timestamptz,$15::timestamptz,$16,'github_actions_oidc_ed25519',clock_timestamp()
        ) RETURNING id`,
        [
          record.buildInfo.engineVersion,
          record.buildInfo.sourceCommitSha,
          record.buildInfo.sourceTreeSha,
          record.artifact.manifestDigest.slice("sha256:".length),
          record.buildInfo.dependencyLockSha256,
          record.buildInfo.runtimeContractSha256,
          document.attestationSha256,
          JSON.stringify(document),
          record.attestation.signatureAlgorithm,
          record.attestation.signatureBase64,
          document.signerKeyId,
          record.identity.builderIdentity,
          record.identity.workflowRunUri,
          startedAt,
          finishedAt,
          this.admissionIdentity
        ]
      );
      const attestationId = inserted.rows[0]?.id;
      if (!attestationId) throw new Error("ENGINE_ADMISSION_ATTESTATION_INSERT_FAILED");

      await client.query(
        `INSERT INTO plant_analysis_engine_build_admission_events (
          attestation_id, oidc_issuer, oidc_jti, repository_id,
          workflow_run_id, workflow_run_attempt, source_commit_sha,
          artifact_sha256, admitted_by, admission_policy_sha256
        ) VALUES ($1,$2,$3,$4,$5::bigint,$6,$7,$8,$9,$10)`,
        [
          attestationId,
          record.identity.issuer,
          record.identity.tokenId,
          record.identity.repositoryId,
          runId,
          runAttempt,
          record.identity.sourceCommitSha,
          record.artifact.manifestDigest.slice("sha256:".length),
          this.admissionIdentity,
          record.admissionPolicySha256
        ]
      );

      await client.query("COMMIT");
      return { attestationId };
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original admission failure; a broken connection is discarded by pg.
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
