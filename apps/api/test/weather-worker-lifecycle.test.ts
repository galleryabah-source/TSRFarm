import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import { runWeatherIngestionBatch } from "../src/workers/weather-ingestion-core.js";

const options = { batchSize: 1, leaseSeconds: 120, refreshSeconds: 600 };

test("an already-aborted weather worker does not claim leases", async () => {
  let connections = 0;
  const pool = {
    connect: async () => {
      connections += 1;
      throw new Error("pool must not be touched after shutdown");
    }
  } as unknown as Pool;
  const controller = new AbortController();
  controller.abort();

  const result = await runWeatherIngestionBatch(pool, options, controller.signal);
  assert.deepEqual(result, { claimed: 0, processed: 0 });
  assert.equal(connections, 0);
});

test("shutdown during weather provider I/O leaves the CIME lease unacknowledged", async () => {
  const calls: string[] = [];
  const claim = {
    queue_id: "81000000-0000-4000-8000-000000000001",
    tenant_id: "81000000-0000-4000-8000-000000000002",
    location_id: "81000000-0000-4000-8000-000000000003",
    location_revision: 1,
    latitude: -6.7,
    longitude: 107.1,
    timezone: "Asia/Jakarta",
    membership_id: "81000000-0000-4000-8000-000000000004",
    attempt: 1,
    lease_generation: 1,
    lease_until: new Date(Date.now() + 120_000)
  };
  const client = {
    query: async (sql: string) => {
      calls.push(sql);
      if (sql.includes("cime_claim_weather_locations")) {
        return { rows: [claim], rowCount: 1 };
      }
      if (sql.includes("FROM weather_locations")) {
        return {
          rows: [{
            id: claim.location_id,
            location_revision: 1,
            latitude: claim.latitude,
            longitude: claim.longitude,
            timezone: claim.timezone,
            is_active: true
          }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => undefined
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const originalFetch = globalThis.fetch;
  let markFetchStarted!: () => void;
  const fetchStarted = new Promise<void>(resolve => { markFetchStarted = resolve; });
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    markFetchStarted();
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      signal?.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      }, { once: true });
    });
  }) as typeof fetch;

  const controller = new AbortController();
  try {
    const batch = runWeatherIngestionBatch(pool, options, controller.signal);
    await fetchStarted;
    controller.abort(new Error("test shutdown"));
    const result = await batch;

    assert.deepEqual(result, { claimed: 1, processed: 0 },
      "a lease interrupted during provider I/O is claimed but not counted as processed");
    assert.ok(calls.some(sql => sql === "BEGIN"));
    assert.ok(calls.some(sql => sql === "COMMIT"));
    assert.equal(calls.some(sql => sql.includes("cime_ack_weather_location")), false,
      "shutdown must not acknowledge an interrupted lease");
    assert.equal(calls.some(sql => sql.includes("cime_fail_weather_location")), false,
      "shutdown must not turn an interrupted provider fetch into a retryable failure");
    assert.equal(calls.some(sql => sql.includes("weather_observation_snapshots")), false,
      "shutdown during provider I/O must not persist weather evidence");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
