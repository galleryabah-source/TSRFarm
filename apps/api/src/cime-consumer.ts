import "dotenv/config";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Pool, type PoolClient } from "pg";

type Delivery = {
  eventId: string;
  eventType: string;
  schemaVersion: number;
  aggregateType: string;
  aggregateId: string;
  idempotencyKey: string;
  payload: {
    tenantId: string;
    plantingCycleId: string;
    careTaskId: string;
    correlationId: string;
  };
};

const databaseUrl = process.env.DATABASE_URL;
const bearerToken = process.env.CIME_CONSUMER_BEARER_TOKEN;
const host = process.env.CIME_CONSUMER_HOST ?? "127.0.0.1";
const port = Number(process.env.CIME_CONSUMER_PORT ?? "8091");
if (!databaseUrl) throw new Error("DATABASE_URL wajib diatur untuk CIME consumer.");
if (!bearerToken || bearerToken.length < 32) throw new Error("CIME_CONSUMER_BEARER_TOKEN minimal 32 karakter wajib diatur.");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("CIME_CONSUMER_PORT tidak valid.");
if (process.env.NODE_ENV === "production" && host !== "0.0.0.0" && host !== "::") {
  throw new Error("CIME_CONSUMER_HOST produksi harus ditentukan secara eksplisit sebagai interface container.");
}

let testDropResponseOnce = process.env.NODE_ENV !== "production" && process.env.CIME_TEST_DROP_RESPONSE_AFTER_COMMIT_ONCE === "true";
const testResponseDelayMs = process.env.NODE_ENV !== "production" ? Number(process.env.CIME_TEST_RESPONSE_DELAY_AFTER_COMMIT_MS ?? "0") : 0;
if (!Number.isInteger(testResponseDelayMs) || testResponseDelayMs < 0 || testResponseDelayMs > 10_000) throw new Error("CIME_TEST_RESPONSE_DELAY_AFTER_COMMIT_MS tidak valid.");

const pool = new Pool({
  connectionString: databaseUrl,
  max: 4,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 10_000,
  application_name: "tsrfarm-cime-event-consumer",
  options: "-c search_path=tsrfarm",
  ...(process.env.DATABASE_SSL === "true" ? { ssl: { rejectUnauthorized: true } } : {})
});

function send(response: ServerResponse, status: number, body: Record<string, unknown>) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function authorized(request: IncomingMessage): boolean {
  const header = request.headers.authorization ?? "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  const left = Buffer.from(supplied);
  const right = Buffer.from(bearerToken!);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += part.length;
    if (size > 64 * 1024) throw new Error("BODY_TOO_LARGE");
    chunks.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new Error("INVALID_JSON");
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function validateDelivery(value: unknown, headerKey: string | undefined): Delivery | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const payload = v.payload as Record<string, unknown> | undefined;
  if (v.eventType !== "care_task.completed" || v.schemaVersion !== 1 ||
      v.aggregateType !== "care_task" || !isUuid(v.eventId) ||
      typeof v.aggregateId !== "string" || !isUuid(v.aggregateId) ||
      typeof v.idempotencyKey !== "string" || v.idempotencyKey !== headerKey ||
      !payload || !isUuid(payload.tenantId) || !isUuid(payload.plantingCycleId) ||
      !isUuid(payload.careTaskId) || payload.careTaskId !== v.aggregateId ||
      typeof payload.correlationId !== "string" || payload.correlationId.length < 1 ||
      payload.correlationId.length > 200 ||
      v.idempotencyKey !== `care_task.completed:${payload.tenantId}:${payload.careTaskId}`) return null;
  return v as unknown as Delivery;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function persistDelivery(client: PoolClient, event: Delivery): Promise<{ duplicate: boolean }> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO tsrfarm.cime_consumer_inbox
      (event_id,idempotency_key,event_type,schema_version,payload)
     VALUES ($1::uuid,$2::text,$3::text,$4::integer,$5::jsonb)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [event.eventId,event.idempotencyKey,event.eventType,event.schemaVersion,JSON.stringify(event.payload)]
  );

  if (inserted.rowCount === 0) {
    const existing = await client.query<{
      id: string; event_id: string; idempotency_key: string; event_type: string;
      schema_version: number; payload: Record<string, unknown>;
    }>(
      `SELECT id,event_id,idempotency_key,event_type,schema_version,payload
       FROM tsrfarm.cime_consumer_inbox
       WHERE event_id=$1::uuid OR idempotency_key=$2::text`,
      [event.eventId,event.idempotencyKey]
    );
    const row = existing.rows[0];
    if (!row || row.event_id !== event.eventId || row.idempotency_key !== event.idempotencyKey ||
        row.event_type !== event.eventType || row.schema_version !== event.schemaVersion ||
        canonical(row.payload) !== canonical(event.payload)) {
      throw new Error("IDEMPOTENCY_KEY_CONFLICT");
    }
    const receipt = await client.query(
      "SELECT 1 FROM tsrfarm.cime_care_task_completion_receipts WHERE inbox_id=$1::uuid AND event_id=$2::uuid AND idempotency_key=$3::text",
      [row.id,event.eventId,event.idempotencyKey]
    );
    if (receipt.rowCount !== 1) throw new Error("INBOX_RECEIPT_INVARIANT_BROKEN");
    return { duplicate: true };
  }

  await client.query(
    `INSERT INTO tsrfarm.cime_care_task_completion_receipts
      (inbox_id,event_id,idempotency_key,tenant_id,planting_cycle_id,care_task_id)
     VALUES ($1::uuid,$2::uuid,$3::text,$4::uuid,$5::uuid,$6::uuid)`,
    [inserted.rows[0]!.id,event.eventId,event.idempotencyKey,event.payload.tenantId,event.payload.plantingCycleId,event.payload.careTaskId]
  );
  return { duplicate: false };
}

const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/healthz") {
    send(response, 200, { status: "ok", service: "tsrfarm-cime-event-consumer" });
    return;
  }
  if (request.method === "GET" && request.url === "/readyz") {
    try {
      await pool.query("SELECT 1");
      send(response, 200, { status: "ready", service: "tsrfarm-cime-event-consumer" });
    } catch {
      send(response, 503, { status: "not_ready", service: "tsrfarm-cime-event-consumer" });
    }
    return;
  }
  if (request.method !== "POST" || request.url !== "/events") {
    send(response, 404, { error: "NOT_FOUND" });
    return;
  }
  if (!authorized(request)) {
    send(response, 401, { error: "UNAUTHORIZED" });
    return;
  }
  let raw: unknown;
  try {
    raw = await readBody(request);
  } catch (error) {
    send(response, error instanceof Error && error.message === "BODY_TOO_LARGE" ? 413 : 400,
      { error: error instanceof Error ? error.message : "INVALID_REQUEST" });
    return;
  }
  const idempotencyHeader = request.headers["idempotency-key"];
  const event = validateDelivery(raw, Array.isArray(idempotencyHeader) ? idempotencyHeader[0] : idempotencyHeader);
  if (!event) {
    send(response, 400, { error: "INVALID_EVENT_CONTRACT" });
    return;
  }

  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await persistDelivery(client,event);
    await client.query("COMMIT");
    if (testDropResponseOnce) {
      testDropResponseOnce = false;
      response.destroy();
      return;
    }
    if (testResponseDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, testResponseDelayMs));
    }
    send(response, 200, {
      accepted: true,
      duplicate: result.duplicate,
      eventId: event.eventId,
      idempotencyKey: event.idempotencyKey
    });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof Error && error.message === "IDEMPOTENCY_KEY_CONFLICT") {
      send(response, 409, { error: "IDEMPOTENCY_KEY_CONFLICT" });
    } else {
      process.stderr.write(JSON.stringify({
        level: "error", service: "tsrfarm-cime-event-consumer",
        errorCode: error instanceof Error ? createHash("sha256").update(error.message).digest("hex").slice(0,12) : "unknown"
      }) + "\n");
      send(response, 503, { error: "CONSUMER_PERSISTENCE_UNAVAILABLE" });
    }
  } finally {
    client?.release();
  }
});

server.listen(port,host,() => {
  process.stdout.write(JSON.stringify({
    level:"info",service:"tsrfarm-cime-event-consumer",host,port
  }) + "\n");
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  process.stdout.write(JSON.stringify({level:"info",message:"shutdown requested",signal}) + "\n");
  server.close(async () => {
    await pool.end();
    process.exitCode = 0;
  });
  setTimeout(() => {
    process.exitCode = 1;
    process.exit();
  }, 15_000).unref();
}
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
