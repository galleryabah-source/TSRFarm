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

export type WeatherWorkerOptions = {
  batchSize: number;
  leaseSeconds: number;
  refreshSeconds: number;
};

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
): Promise<string | null> {
  const metadata = errorMetadata(error);
  const result = await client.query<{ status: string | null }>(
    "SELECT tsrfarm.cime_fail_weather_location($1,$2,$3,$4,$5) AS status",
    [
      claim.queue_id,
      claim.lease_generation,
      metadata.code,
      metadata.summary,
      retryable
    ]
  );
  return result.rows[0]?.status ?? null;
}

async function processClaim(pool: Pool, claim: ClaimedWeatherLocation, refreshSeconds: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  const startedAt = Date.now();
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    // Resolve the tenant-owned location in a short transaction. Do not keep a
    // PostgreSQL transaction open while waiting on the external weather API.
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
      const failureStatus = await failClaim(client, claim, {
        code: !row || !row.is_active ? "WEATHER_LOCATION_INACTIVE" : "WEATHER_LOCATION_REVISION_SUPERSEDED",
        message: !row || !row.is_active
          ? "Weather location is missing or inactive; ingestion is not retryable."
          : "Weather location revision changed after this queue item was created."
      }, false);
      console.info(JSON.stringify({
        event: "weather_ingestion_claim_superseded",
        queueId: claim.queue_id,
        attempt: claim.attempt,
        queueStatus: failureStatus ?? "lease_rejected"
      }));
      return true;
    }

    const location: WeatherLocationRecord = {
      id: row.id,
      locationRevision: Number(row.location_revision),
      latitude: Number(row.latitude),
      longitude: Number(row.longitude)
    };
    const timezone = row.timezone;
    await client.query("COMMIT");
    transactionOpen = false;

    // Provider I/O is deliberately outside a DB transaction. Persistence below
    // re-checks and locks the active location revision before writing evidence.
    const weatherFetcher: typeof fetch = (input, init) => fetch(input, {
      ...init,
      ...(signal ? { signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal } : {})
    });
    const weather = await getWeatherContext(
      location.latitude,
      location.longitude,
      timezone,
      weatherFetcher,
      { forceRefresh: true }
    );

    // SIGTERM/SIGINT during provider I/O must leave the lease unacknowledged.
    // The CIME lease expires and is reclaimed; no provider failure is recorded.
    if (signal?.aborted) {
      console.info(JSON.stringify({ event: "weather_ingestion_interrupted_for_shutdown", queueId: claim.queue_id }));
      return false;
    }

    await client.query("BEGIN");
    transactionOpen = true;
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [claim.tenant_id]);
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

    if (signal?.aborted) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      console.info(JSON.stringify({ event: "weather_ingestion_interrupted_for_shutdown", queueId: claim.queue_id }));
      return false;
    }
    await client.query("COMMIT");
    transactionOpen = false;

    // A shutdown can arrive while persistence commits. Evidence may be durable,
    // but the lease must remain unacknowledged so CIME can safely retry it.
    if (signal?.aborted) {
      console.info(JSON.stringify({ event: "weather_ingestion_interrupted_for_shutdown", queueId: claim.queue_id }));
      return false;
    }

    if (weather.status === "available") {
      const ack = await client.query<{ accepted: boolean }>(
        "SELECT tsrfarm.cime_ack_weather_location($1,$2,$3) AS accepted",
        [claim.queue_id, claim.lease_generation, refreshSeconds]
      );
      if (ack.rows[0]?.accepted !== true) {
        console.warn(JSON.stringify({
          event: "weather_lease_ack_rejected",
          queueId: claim.queue_id,
          leaseGeneration: claim.lease_generation,
          durationMs: Date.now() - startedAt
        }));
      } else {
        console.info(JSON.stringify({
          event: "weather_ingestion_succeeded",
          queueId: claim.queue_id,
          tenantId: claim.tenant_id,
          locationId: claim.location_id,
          locationRevision: claim.location_revision,
          attempt: claim.attempt,
          durationMs: Date.now() - startedAt,
          nextRefreshSeconds: refreshSeconds
        }));
      }
    } else {
      const queueStatus = await failClaim(client, claim, {
        code: weather.status === "invalid_response"
          ? "WEATHER_PROVIDER_INVALID_RESPONSE"
          : "WEATHER_PROVIDER_UNAVAILABLE",
        message: weather.reason || "Provider did not return fresh weather."
      });
      console.warn(JSON.stringify({
        event: "weather_ingestion_provider_not_fresh",
        queueId: claim.queue_id,
        tenantId: claim.tenant_id,
        locationId: claim.location_id,
        status: weather.status,
        queueStatus: queueStatus ?? "lease_rejected",
        attempt: claim.attempt,
        durationMs: Date.now() - startedAt
      }));
    }
    return true;
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    if (signal?.aborted) {
      console.info(JSON.stringify({ event: "weather_ingestion_interrupted_for_shutdown", queueId: claim.queue_id }));
      return false;
    }
    try {
      const queueStatus = await failClaim(client, claim, error);
      console.warn(JSON.stringify({
        event: "weather_ingestion_retry_recorded",
        queueId: claim.queue_id,
        tenantId: claim.tenant_id,
        locationId: claim.location_id,
        attempt: claim.attempt,
        queueStatus: queueStatus ?? "lease_rejected",
        durationMs: Date.now() - startedAt
      }));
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
      attempt: claim.attempt,
      durationMs: Date.now() - startedAt,
      error: errorMetadata(error)
    }));
    return true;
  } finally {
    client.release();
  }
}

export async function runWeatherIngestionBatch(
  pool: Pool,
  options: WeatherWorkerOptions,
  signal?: AbortSignal
): Promise<{ claimed: number; processed: number }> {
  if (!Number.isInteger(options.batchSize) || options.batchSize < 1 || options.batchSize > 20 ||
      !Number.isInteger(options.leaseSeconds) || options.leaseSeconds < 30 || options.leaseSeconds > 900 ||
      !Number.isInteger(options.refreshSeconds) || options.refreshSeconds < 60 || options.refreshSeconds > 86400) {
    throw new Error("WEATHER_WORKER_OPTIONS_OUT_OF_RANGE");
  }

  if (signal?.aborted) return { claimed: 0, processed: 0 };
  const client = await pool.connect();
  let claims: ClaimedWeatherLocation[] = [];
  try {
    const result = await client.query<ClaimedWeatherLocation>(
      "SELECT * FROM tsrfarm.cime_claim_weather_locations($1,$2)",
      [options.batchSize, options.leaseSeconds]
    );
    claims = result.rows;
    console.info(JSON.stringify({ event: "weather_queue_claimed", count: claims.length }));
  } finally {
    client.release();
  }

  let processed = 0;
  for (const claim of claims) {
    if (signal?.aborted) break;
    const completed = await processClaim(pool, claim, options.refreshSeconds, signal);
    if (completed) processed += 1;
  }
  return { claimed: claims.length, processed };
}
