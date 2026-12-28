import "dotenv/config";
import { Pool } from "pg";
import { runWeatherIngestionBatch } from "./weather-ingestion-core.js";

const connectionString = process.env.DATABASE_URL_WEATHER_WORKER;
if (!connectionString) {
  throw new Error("DATABASE_URL_WEATHER_WORKER wajib diatur untuk worker cuaca.");
}

const options = {
  batchSize: Number(process.env.WEATHER_WORKER_BATCH_SIZE ?? "5"),
  leaseSeconds: Number(process.env.WEATHER_WORKER_LEASE_SECONDS ?? "120"),
  refreshSeconds: Number(process.env.WEATHER_WORKER_REFRESH_SECONDS ?? "600")
};
const pollMs = Number(process.env.WEATHER_WORKER_POLL_MS ?? "5000");
for (const [name, value, min, max] of [
  ["WEATHER_WORKER_BATCH_SIZE", options.batchSize, 1, 20],
  ["WEATHER_WORKER_LEASE_SECONDS", options.leaseSeconds, 30, 900],
  ["WEATHER_WORKER_REFRESH_SECONDS", options.refreshSeconds, 60, 86400],
  ["WEATHER_WORKER_POLL_MS", pollMs, 1000, 60000]
] as const) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} di luar batas yang diizinkan.`);
  }
}

const pool = new Pool({
  connectionString,
  max: 2,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000,
  application_name: "tsrfarm-weather-cime-worker",
  options: "-c search_path=tsrfarm"
});

let stopping = false;
function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function run(): Promise<void> {
  console.info(JSON.stringify({ event: "weather_worker_started", ...options, pollMs }));
  while (!stopping) {
    try {
      const result = await runWeatherIngestionBatch(pool, options);
      if (result.claimed === 0) await wait(pollMs);
    } catch (error) {
      console.error(JSON.stringify({
        event: "weather_worker_batch_failed",
        error: error instanceof Error ? error.message.slice(0, 1000) : "Unknown worker error"
      }));
      await wait(pollMs);
    }
  }
}

const shutdown = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  console.info(JSON.stringify({ event: "weather_worker_stopping", signal }));
  // Unacknowledged leases expire and are reclaimed by CIME.
  await pool.end();
};

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await run();
} finally {
  await pool.end();
}
