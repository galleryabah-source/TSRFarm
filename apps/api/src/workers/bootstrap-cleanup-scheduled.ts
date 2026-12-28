import { Pool } from "pg";

type Env = {
  BOOTSTRAP_HYPERDRIVE?: { connectionString: string };
  BOOTSTRAP_CLEANUP_BATCH_SIZE?: string;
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
    const connectionString = env.BOOTSTRAP_HYPERDRIVE?.connectionString;
    if (!connectionString) {
      throw new Error("BOOTSTRAP_HYPERDRIVE binding is required.");
    }

    const batchSize = boundedBatchSize(env.BOOTSTRAP_CLEANUP_BATCH_SIZE);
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
          sessions_deleted: number;
          items_deleted: string;
          payload_bytes_reclaimed: string;
          oldest_expired_age_seconds: string;
        }>(
          "SELECT * FROM tsrfarm.cleanup_expired_bootstrap_sessions($1)",
          [batchSize]
        );
        const metrics = result.rows[0];
        console.info(JSON.stringify({
          event: "bootstrap_cleanup_batch_complete",
          batchSize,
          sessionsDeleted: metrics?.sessions_deleted ?? 0,
          itemsDeleted: metrics?.items_deleted ?? "0",
          payloadBytesReclaimed: metrics?.payload_bytes_reclaimed ?? "0",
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
