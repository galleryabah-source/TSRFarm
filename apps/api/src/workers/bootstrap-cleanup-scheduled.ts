import { Pool } from "pg";

type Env = {
  BOOTSTRAP_HYPERDRIVE?: { connectionString: string };
  BOOTSTRAP_CLEANUP_BATCH_SIZE?: string;
  BOOTSTRAP_CLEANUP_ENABLED?: string;
  BOOTSTRAP_CLEANUP_DRY_RUN?: string;
};

type ScheduledContext = {
  waitUntil(promise: Promise<unknown>): void;
};

function boundedBatchSize(value: string | undefined): number {
  const parsed = Number(value ?? "100");
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
    throw new Error("BOOTSTRAP_CLEANUP_BATCH_SIZE_OUT_OF_RANGE");
  }
  return parsed;
}

export default {
  scheduled(_controller: unknown, env: Env, context: ScheduledContext): void {
    const enabled = env.BOOTSTRAP_CLEANUP_ENABLED === "true";
    const dryRun = env.BOOTSTRAP_CLEANUP_DRY_RUN !== "false";
    if (env.BOOTSTRAP_CLEANUP_ENABLED !== undefined && !["true", "false"].includes(env.BOOTSTRAP_CLEANUP_ENABLED)) {
      throw new Error("BOOTSTRAP_CLEANUP_ENABLED_MUST_BE_BOOLEAN");
    }
    if (env.BOOTSTRAP_CLEANUP_DRY_RUN !== undefined && !["true", "false"].includes(env.BOOTSTRAP_CLEANUP_DRY_RUN)) {
      throw new Error("BOOTSTRAP_CLEANUP_DRY_RUN_MUST_BE_BOOLEAN");
    }

    const batchSize = boundedBatchSize(env.BOOTSTRAP_CLEANUP_BATCH_SIZE);
    if (!enabled) {
      console.info(JSON.stringify({
        event: "bootstrap_cleanup_disabled",
        dryRun,
        batchSize
      }));
      return;
    }

    const connectionString = env.BOOTSTRAP_HYPERDRIVE?.connectionString;
    if (!connectionString) {
      throw new Error("BOOTSTRAP_HYPERDRIVE binding is required when cleanup is enabled.");
    }

    const pool = new Pool({
      connectionString,
      max: 1,
      maxUses: 1,
      idleTimeoutMillis: 0,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 15_000,
      application_name: "tsrfarm-bootstrap-cleanup-cron",
      options: "-c role=bootstrap_cleanup_worker -c search_path=tsrfarm"
    });

    context.waitUntil((async () => {
      try {
        const result = await pool.query<{
          dry_run: boolean;
          sessions_affected: number;
          items_affected: string;
          payload_bytes_affected: string;
          oldest_expired_age_seconds: string;
        }>(
          "SELECT * FROM tsrfarm.cleanup_expired_bootstrap_sessions($1,$2)",
          [batchSize, dryRun]
        );
        const metrics = result.rows[0];
        console.info(JSON.stringify({
          event: "bootstrap_cleanup_batch_complete",
          enabled,
          dryRun: metrics?.dry_run ?? dryRun,
          batchSize,
          sessionsAffected: metrics?.sessions_affected ?? 0,
          itemsAffected: metrics?.items_affected ?? "0",
          payloadBytesAffected: metrics?.payload_bytes_affected ?? "0",
          oldestExpiredAgeSeconds: metrics?.oldest_expired_age_seconds ?? "0"
        }));
      } catch (error) {
        console.error(JSON.stringify({
          event: "bootstrap_cleanup_batch_failed",
          error: error instanceof Error ? error.message.slice(0, 1000) : "Unknown cleanup error"
        }));
        throw error;
      } finally {
        await pool.end();
      }
    })());
  }
};
