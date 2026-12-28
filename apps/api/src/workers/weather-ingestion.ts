import "dotenv/config";
import { Pool, type PoolClient } from "pg";
import {
  persistWeatherContext,
  recordWeatherProviderFailure,
  type WeatherLocationRecord
} from "../integrations/weather/postgres.js";
import { getWeatherContext } from "../integrations/weather/open-meteo.js";

type ClaimedWeatherLocation = {
  queue_id: string;
  tenant_id: string;
  location_id: string;
  location_revision: string | number;
  latitude: string | number;
  longitude: string | number;
  timezone: string;
  membership_id: string;
  attempt: number;
  lease_generation: string | number;
  lease_until: Date | string;
};

const connectionString = process.env.DATABASE_URL_WEATHER_WORKER;
if (!connectionString) {
  throw new Error("DATABASE_URL_WEATHER_WORKER wajib diatur untuk worker cuaca.");
}

const batchSize = Number(process.env.WEATHER_WORKER_BATCH_SIZE ?? "5");
const leaseSeconds = Number(process.env.WEATHER_WORKER_LEASE_SECONDS ?? "120");
const pollMs = Number(process.env.WEATHER_WORKER_POLL_MS ?? "5000");
const refreshSeconds = Number(process.env.WEATHER_WORKER_REFRESH_SECONDS ?? "600");
for (const [name, value, min, max] of [
  ["WEATHER_WORKER_BATCH_SIZE", batchSize, 1, 20],
  ["WEATHER_WORKER_LEASE_SECONDS", leaseSeconds, 30, 900],
  ["WEATHER_WORKER_POLL_MS", pollMs, 1000, 60000],
  ["WEATHER_WORKER_REFRESH_SECONDS", refreshSeconds, 60, 86400]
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
let active = false;

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function errorMetadata(error: unknown): { code: string; summary: string } {
  const candidate = error as { code?: unknown; message?: unknown } | null;
  const rawCode = typeof candidate?.code === "string" ? candidate.code : "WEATHER_WORKER_FAILURE";
  const code = /^[A-Z0-9_.-]{1,120}$/.test(rawCode)
    ? rawCode
    : "WEATHER_WORKER_FAILURE";
  const summary = typeof candidate?.message === "string"
    ? candidate.message.slice(0, 1000)
    : "Weather worker failed without a readable error message.";
  return { code, summary };
}

async function failClaim(
  client: PoolClient,
  claim: ClaimedWeatherLocation,
  error: unknown,
  retryable = true
): Promise<void> {
  const metadata = errorMetadata(error);
  await client.query(
    "SELECT tsrfarm.cime_fail_weather_location($1,$2,$3,$4,$5)",
    [
      claim.queue_id,
      claim.lease_generation,
      metadata.code,
      metadata.summary,
      retryable
    ]
  );
}

async function processClaim(claim: ClaimedWeatherLocation): Promise<void> {
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [claim.tenant_id]);

    const locationResult = await client.query<{
      id: string;
      location_revision: string | number;
      latitude: string | number;
      longitude: string | number;
      timezone: string;
      is_active: boolean;
    }>(
      `SELECT id,location_revision,latitude,longitude,timezone,is_active
       FROM weather_locations
       WHERE tenant_id=$1 AND id=$2
       LIMIT 1`,
      [claim.tenant_id, claim.location_id]
    );
    const row = locationResult.rows[0];
    if (!row || !row.is_active ||
        Number(row.location_revision) !== Number(claim.location_revision)) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      await client.query(
        "SELECT tsrfarm.cime_fail_weather_location($1,$2,$3,$4,false)",
        [
          claim.queue_id,
          claim.lease_generation,
          !row || !row.is_active ? "WEATHER_LOCATION_INACTIVE" : "WEATHER_LOCATION_REVISION_SUPERSEDED",
          !row || !row.is_active
            ? "Weather location is missing or inactive; ingestion is not retryable."
            : "Weather location revision changed after this queue item was created."
        ]
      );
      return;
    }

    const location: WeatherLocationRecord = {
      id: row.id,
      locationRevision: Number(row.location_revision),
      latitude: Number(row.latitude),
      longitude: Number(row.longitude)
    };
    const weather = await getWeatherContext(
      location.latitude,
      location.longitude,
      row.timezone,
      fetch,
      { forceRefresh: true }
    );

    // SIGTERM during provider I/O must leave the lease unacknowledged.
    // CIME will reclaim it after expiry; persistence remains idempotent.
    if (stopping) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return;
    }

    if (weather.status === "available") {
      await persistWeatherContext(
        client, claim.tenant_id, location, claim.membership_id, weather,
        claim.attempt
      );
    } else {
      await recordWeatherProviderFailure(
        client, claim.tenant_id, location, claim.membership_id,
        weather.status, weather.reason,
        Math.min(21600, 60 * (2 ** Math.min(Math.max(claim.attempt - 1, 0), 8))),
        claim.attempt
      );
    }

    await client.query("COMMIT");
    transactionOpen = false;

    // A shutdown can arrive while the persistence transaction is committing.
    // Never acknowledge a lease after shutdown has begun.
    if (stopping) return;

    if (weather.status === "available") {
      const ack = await client.query<{ accepted: boolean }>(
        "SELECT tsrfarm.cime_ack_weather_location($1,$2,$3) AS accepted",
        [claim.queue_id, claim.lease_generation, refreshSeconds]
      );
      if (ack.rows[0]?.accepted !== true) {
        console.warn(JSON.stringify({
          event: "weather_lease_ack_rejected",
          queueId: claim.queue_id,
          leaseGeneration: claim.lease_generation
        }));
      }
    } else {
      await failClaim(client, claim, {
        code: weather.status === "invalid_response"
          ? "WEATHER_PROVIDER_INVALID_RESPONSE"
          : "WEATHER_PROVIDER_UNAVAILABLE",
        message: weather.reason || "Provider did not return fresh weather."
      });
    }
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    if (stopping) {
      console.info(JSON.stringify({
        event: "weather_ingestion_interrupted_for_shutdown",
        queueId: claim.queue_id
      }));
      return;
    }
    try {
      await failClaim(client, claim, error);
    } catch (leaseError) {
      console.error(JSON.stringify({
        event: "weather_lease_failure_recording_failed",
        queueId: claim.queue_id,
        error: errorMetadata(leaseError)
      }));
    }
    console.error(JSON.stringify({
      event: "weather_ingestion_failed",
      queueId: claim.queue_id,
      tenantId: claim.tenant_id,
      locationId: claim.location_id,
      error: errorMetadata(error)
    }));
  } finally {
    client.release();
  }
}

async function run(): Promise<void> {
  console.info(JSON.stringify({
    event: "weather_worker_started",
    batchSize,
    leaseSeconds,
    pollMs,
    refreshSeconds
  }));

  while (!stopping) {
    if (active) {
      await wait(pollMs);
      continue;
    }
    active = true;
    try {
      const client = await pool.connect();
      let claims: ClaimedWeatherLocation[] = [];
      try {
        const result = await client.query<ClaimedWeatherLocation>(
          "SELECT * FROM tsrfarm.cime_claim_weather_locations($1,$2)",
          [batchSize, leaseSeconds]
        );
        claims = result.rows;
      } finally {
        client.release();
      }

      if (claims.length === 0) {
        await wait(pollMs);
      } else {
        for (const claim of claims) {
          if (stopping) break;
          await processClaim(claim);
        }
      }
    } catch (error) {
      console.error(JSON.stringify({
        event: "weather_worker_poll_failed",
        error: errorMetadata(error)
      }));
      await wait(pollMs);
    } finally {
      active = false;
    }
  }
}

const shutdown = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  console.info(JSON.stringify({ event: "weather_worker_stopping", signal }));
  // In-flight provider I/O has a 4.5-second timeout. processClaim checks this
  // flag before persistence and before acknowledgement; an interrupted lease
  // is deliberately left for CIME to reclaim after expiry. The run() finally
  // block owns pool shutdown so pg.Pool.end() is invoked exactly once.
};

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await run();
} finally {
  await pool.end();
}
