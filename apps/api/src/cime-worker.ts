import "dotenv/config";
import { Pool } from "pg";

type OutboxEvent = {
  event_id: string;
  event_type: string;
  schema_version: number;
  aggregate_type: string;
  aggregate_id: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  attempt: number;
  max_attempts: number;
  lease_generation: string | number;
};

const connectionString = process.env.DATABASE_URL;
const deliveryUrl = process.env.CIME_OUTBOX_DELIVERY_URL;
const deliveryToken = process.env.CIME_OUTBOX_DELIVERY_TOKEN;
const pollMs = Number(process.env.CIME_OUTBOX_POLL_MS ?? "2000");
const batchSize = Number(process.env.CIME_OUTBOX_BATCH_SIZE ?? "5");
const requestTimeoutMs = Number(process.env.CIME_OUTBOX_REQUEST_TIMEOUT_MS ?? "15000");
const leaseSeconds = Number(process.env.CIME_OUTBOX_LEASE_SECONDS ?? "600");
const oldestQueuedWarnSeconds = Number(process.env.CIME_OUTBOX_OLDEST_QUEUED_WARN_SECONDS ?? "300");
const deadLetterWarnCount = Number(process.env.CIME_OUTBOX_DEAD_LETTER_WARN_COUNT ?? "1");
const expiredLeaseWarnCount = Number(process.env.CIME_OUTBOX_EXPIRED_LEASE_WARN_COUNT ?? "1");

if (!connectionString) throw new Error("DATABASE_URL wajib diatur untuk CIME worker.");
if (!deliveryUrl) throw new Error("CIME_OUTBOX_DELIVERY_URL wajib diatur.");
if (!deliveryToken || deliveryToken.length < 32) throw new Error("CIME_OUTBOX_DELIVERY_TOKEN minimal 32 karakter wajib diatur.");
const endpoint = new URL(deliveryUrl);
const allowPrivateHttpForDisposableStaging =
  process.env.NODE_ENV !== "production" &&
  process.env.CIME_ALLOW_PRIVATE_HTTP_FOR_STAGING === "true" &&
  endpoint.protocol === "http:" &&
  (endpoint.hostname === "cime-consumer" || endpoint.hostname === "127.0.0.1");
if (endpoint.protocol !== "https:" && !allowPrivateHttpForDisposableStaging) {
  throw new Error("CIME delivery endpoint wajib HTTPS; HTTP hanya boleh diaktifkan eksplisit untuk disposable staging.");
}
if (!Number.isInteger(pollMs) || pollMs < 250 || pollMs > 60_000) throw new Error("CIME_OUTBOX_POLL_MS tidak valid.");
if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10) throw new Error("CIME_OUTBOX_BATCH_SIZE harus 1–10.");
if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1000 || requestTimeoutMs > 60_000) throw new Error("CIME_OUTBOX_REQUEST_TIMEOUT_MS tidak valid.");
if (!Number.isInteger(leaseSeconds) || leaseSeconds < 15 || leaseSeconds > 3600) throw new Error("CIME_OUTBOX_LEASE_SECONDS harus 15–3600.");
if (!Number.isInteger(oldestQueuedWarnSeconds) || oldestQueuedWarnSeconds < 1 || oldestQueuedWarnSeconds > 86_400) throw new Error("CIME_OUTBOX_OLDEST_QUEUED_WARN_SECONDS harus 1–86400.");
if (!Number.isInteger(deadLetterWarnCount) || deadLetterWarnCount < 1 || deadLetterWarnCount > 1_000_000) throw new Error("CIME_OUTBOX_DEAD_LETTER_WARN_COUNT tidak valid.");
if (!Number.isInteger(expiredLeaseWarnCount) || expiredLeaseWarnCount < 1 || expiredLeaseWarnCount > 1_000_000) throw new Error("CIME_OUTBOX_EXPIRED_LEASE_WARN_COUNT tidak valid.");
// Keep the worst-case sequential batch below half the configured lease so ACKs do not routinely race lease expiry.
if (batchSize * requestTimeoutMs > leaseSeconds * 500) throw new Error("CIME batch × request timeout harus maksimal setengah lease.");

const pool = new Pool({
  connectionString,
  max: 2,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 10_000,
  application_name: "tsrfarm-cime-outbox-worker",
  options: "-c search_path=tsrfarm",
  ...(process.env.DATABASE_SSL === "true" ? { ssl: { rejectUnauthorized: true } } : {})
});

// A PostgreSQL backend can disappear while a pooled client is idle (server
// restart, failover, administrator termination). node-postgres emits this on
// the Pool; without a listener an idle-client error can become unhandled.
pool.on("error", error => {
  log("warn", "Idle PostgreSQL worker connection was lost; pool will replace it.", {
    error: error instanceof Error ? error.message : "Unknown PostgreSQL pool error."
  });
});

let stopping = false;
let active = false;
let wakeTimer: NodeJS.Timeout | undefined;
let wakeResolve: (() => void) | undefined;
let lastMetricsLogAt = 0;

function log(level: "info" | "warn" | "error", message: string, fields: Record<string, unknown> = {}) {
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), level, service: "tsrfarm-cime-outbox-worker", message, ...fields }) + "\n");
}

function safeErrorCode(error: unknown): string {
  if (error instanceof DeliveryError) return error.code;
  if (error instanceof Error && error.name === "TimeoutError") return "DELIVERY_TIMEOUT";
  return "DELIVERY_NETWORK_ERROR";
}

class DeliveryError extends Error {
  constructor(readonly code: string, message: string, readonly retryable: boolean) {
    super(message);
    this.name = "DeliveryError";
  }
}

async function deliver(event: OutboxEvent): Promise<void> {
  // Only the first approved business event is enabled. Unknown event types are
  // dead-lettered rather than forwarded to an arbitrary downstream handler.
  if (event.event_type !== "care_task.completed" || event.schema_version !== 1) {
    throw new DeliveryError("UNSUPPORTED_EVENT", "Event type or schema version is not enabled.", false);
  }
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "idempotency-key": event.idempotency_key,
    "x-tsrfarm-event-id": event.event_id,
    "x-tsrfarm-event-type": event.event_type,
    "x-tsrfarm-schema-version": String(event.schema_version)
  };
  if (deliveryToken) headers.authorization = `Bearer ${deliveryToken}`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        eventId: event.event_id,
        eventType: event.event_type,
        schemaVersion: event.schema_version,
        aggregateType: event.aggregate_type,
        aggregateId: event.aggregate_id,
        idempotencyKey: event.idempotency_key,
        payload: event.payload
      }),
      signal: AbortSignal.timeout(requestTimeoutMs),
      redirect: "error"
    });
  } catch (error) {
    throw new DeliveryError(safeErrorCode(error), "Delivery endpoint request failed.", true);
  }
  const status = response.status;
  const ok = response.ok;
  // The response body is not part of the delivery contract; release the stream
  // explicitly so keep-alive sockets are not held by unread payloads.
  await response.body?.cancel().catch(() => undefined);
  if (!ok) {
    const retryable = status === 408 || status === 429 || status >= 500;
    throw new DeliveryError(`DELIVERY_HTTP_${status}`, `Delivery endpoint returned HTTP ${status}.`, retryable);
  }
}

async function processEvent(event: OutboxEvent): Promise<void> {
  try {
    await deliver(event);
    const ack = await pool.query<{ acknowledged: boolean }>(
      "SELECT tsrfarm.cime_ack_outbox_event($1::uuid, $2::bigint) AS acknowledged",
      [event.event_id, event.lease_generation]
    );
    if (ack.rows[0]?.acknowledged !== true) {
      log("warn", "ACK rejected; lease may have expired or been reclaimed.", { eventId: event.event_id, leaseGeneration: event.lease_generation });
      return;
    }
    log("info", "Event delivered and acknowledged.", { eventId: event.event_id, eventType: event.event_type, attempt: event.attempt });
  } catch (error) {
    const code = safeErrorCode(error);
    const summary = error instanceof Error ? error.message.slice(0, 500) : "Unknown delivery failure.";
    const retryable = error instanceof DeliveryError ? error.retryable : true;
    try {
      const failed = await pool.query<{ status: string | null }>(
        "SELECT tsrfarm.cime_fail_outbox_event($1::uuid, $2::bigint, $3::text, $4::text, $5::boolean) AS status",
        [event.event_id, event.lease_generation, code, summary, retryable]
      );
      log("warn", "Event delivery failed.", { eventId: event.event_id, eventType: event.event_type, failureCode: code, retryable, resultingStatus: failed.rows[0]?.status ?? "lease_lost" });
    } catch {
      log("error", "Could not persist event delivery failure; lease recovery will handle it.", { eventId: event.event_id, failureCode: code });
    }
  }
}

async function pollOnce(): Promise<void> {
  if (active || stopping) return;
  active = true;
  try {
    if (Date.now() - lastMetricsLogAt >= 60_000) {
      lastMetricsLogAt = Date.now();
      try {
        const metrics = await pool.query(
          "SELECT * FROM tsrfarm.cime_get_outbox_operational_metrics()"
        );
        if (metrics.rows[0]) {
          const snapshot = metrics.rows[0] as {
            queued_count: number | string;
            dead_letter_count: number | string;
            oldest_queued_age_seconds: number | string;
            expired_lease_count: number | string;
            [key: string]: unknown;
          };
          const queuedCount = Number(snapshot.queued_count);
          const deadLetterCount = Number(snapshot.dead_letter_count);
          const oldestQueuedAgeSeconds = Number(snapshot.oldest_queued_age_seconds);
          const expiredLeaseCount = Number(snapshot.expired_lease_count);
          log("info", "Outbox operational metrics.", snapshot);
          if (queuedCount > 0 && oldestQueuedAgeSeconds >= oldestQueuedWarnSeconds) {
            log("warn", "CIME queued event age exceeded the configured threshold.", {
              queuedCount, oldestQueuedAgeSeconds, thresholdSeconds: oldestQueuedWarnSeconds
            });
          }
          if (deadLetterCount >= deadLetterWarnCount) {
            log("warn", "CIME dead-letter count reached the configured threshold.", {
              deadLetterCount, thresholdCount: deadLetterWarnCount
            });
          }
          if (expiredLeaseCount >= expiredLeaseWarnCount) {
            log("warn", "CIME expired lease count reached the configured threshold.", {
              expiredLeaseCount, thresholdCount: expiredLeaseWarnCount
            });
          }
        }
      } catch (error) {
        // Observability must never prevent delivery or lease recovery.
        log("warn", "Could not read outbox operational metrics.", {
          error: error instanceof Error ? error.message : "Unknown metrics error."
        });
      }
    }
    const claimed = await pool.query<OutboxEvent>(
      "SELECT * FROM tsrfarm.cime_claim_outbox_events($1::integer, $2::integer)",
      [batchSize, leaseSeconds]
    );
    for (const event of claimed.rows) {
      if (stopping) break;
      await processEvent(event);
    }
  } catch (error) {
    log("error", "Outbox polling failed.", { error: error instanceof Error ? error.message : "Unknown database error." });
  } finally {
    active = false;
  }
}

async function loop(): Promise<void> {
  while (!stopping) {
    await pollOnce();
    if (!stopping) await new Promise<void>(resolve => {
      wakeResolve = resolve;
      wakeTimer = setTimeout(() => {
        wakeTimer = undefined;
        wakeResolve = undefined;
        resolve();
      }, pollMs);
    });
  }
}

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  if (wakeTimer) clearTimeout(wakeTimer);
  wakeTimer = undefined;
  const resolveWake = wakeResolve;
  wakeResolve = undefined;
  resolveWake?.();
  log("info", "Shutdown requested.", { signal });
  // A running request has a strict timeout; wait for it to settle before closing PG.
  while (active) await new Promise(resolve => setTimeout(resolve, 50));
  log("info", "Shutdown drain complete.");
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

log("info", "Worker starting.", { endpointHost: endpoint.host, pollMs, batchSize, requestTimeoutMs });
await loop();
await pool.end();
