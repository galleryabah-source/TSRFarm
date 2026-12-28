import { Pool } from "pg";
import { runWeatherIngestionBatch } from "./weather-ingestion-core.js";

type Env = {
  WEATHER_HYPERDRIVE?: { connectionString: string };
  WEATHER_WORKER_BATCH_SIZE?: string;
  WEATHER_WORKER_LEASE_SECONDS?: string;
  WEATHER_WORKER_REFRESH_SECONDS?: string;
};

type ScheduledContext = {
  waitUntil(promise: Promise<unknown>): void;
};

function boundedInteger(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name}_OUT_OF_RANGE`);
  }
  return parsed;
}

export default {
  scheduled(_controller: unknown, env: Env, context: ScheduledContext): void {
    const connectionString = env.WEATHER_HYPERDRIVE?.connectionString;
    if (!connectionString) {
      throw new Error("WEATHER_HYPERDRIVE binding is required for the scheduled CIME worker.");
    }

    const options = {
      // Keep scheduled invocations bounded; CIME leases provide recovery.
      batchSize: boundedInteger(env.WEATHER_WORKER_BATCH_SIZE, 1, 1, 5, "WEATHER_WORKER_BATCH_SIZE"),
      leaseSeconds: boundedInteger(env.WEATHER_WORKER_LEASE_SECONDS, 120, 30, 900, "WEATHER_WORKER_LEASE_SECONDS"),
      refreshSeconds: boundedInteger(env.WEATHER_WORKER_REFRESH_SECONDS, 600, 60, 86400, "WEATHER_WORKER_REFRESH_SECONDS")
    };
    const pool = new Pool({
      connectionString,
      max: 2,
      maxUses: 1,
      idleTimeoutMillis: 0,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 15_000,
      application_name: "tsrfarm-weather-cime-cron",
      options: "-c search_path=tsrfarm"
    });

    context.waitUntil((async () => {
      try {
        const result = await runWeatherIngestionBatch(pool, options);
        console.info(JSON.stringify({
          event: "weather_cime_scheduled_batch_complete",
          claimed: result.claimed,
          processed: result.processed
        }));
      } catch (error) {
        console.error(JSON.stringify({
          event: "weather_cime_scheduled_batch_failed",
          error: error instanceof Error ? error.message.slice(0, 1000) : "Unknown worker error"
        }));
        throw error;
      } finally {
        await pool.end();
      }
    })());
  }
};
