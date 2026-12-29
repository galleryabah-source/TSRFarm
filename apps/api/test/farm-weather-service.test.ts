import test from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { refreshFarmWeather, getLatestFarmWeather } from "../src/services/farm-weather.js";

function fakeClient(handler: (sql: string, values?: unknown[]) => { rows: Record<string, unknown>[] }) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      return handler(sql, values);
    }
  } as unknown as PoolClient;
  return { client, calls };
}

const farmRow = { id: "a1000000-0000-4000-8000-000000000001", latitude: -6.8, longitude: 107.1, timezone: "Asia/Jakarta" };
const snapshotRow = {
  id: "b1000000-0000-4000-8000-000000000001",
  farm_id: farmRow.id,
  provider: "open-meteo",
  snapshot_status: "available",
  fetched_at: "2026-12-29T08:00:00.000Z",
  observed_at: "2026-12-29T07:00:00.000Z",
  forecast_generated_at: null,
  latitude: "-6.800000",
  longitude: "107.100000",
  timezone: "Asia/Jakarta",
  resolution_m: null,
  current_conditions: { temperatureC: 28 },
  forecast_daily: [{ date: "2026-12-29" }],
  payload_sha256: "a".repeat(64),
  source_uri: "https://api.open-meteo.com/v1/forecast"
};

test("weather ingestion persists normalized and raw provenance atomically in tenant transaction", async () => {
  const { client, calls } = fakeClient(sql => {
    if (sql.includes("FROM tsrfarm.farms")) return { rows: [farmRow] };
    if (sql.includes("INSERT INTO tsrfarm.farm_weather_snapshots")) return { rows: [snapshotRow] };
    return { rows: [] };
  });
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({
    timezone: "Asia/Jakarta",
    current: { time: "2026-12-29T14:00", temperature_2m: 28, relative_humidity_2m: 75, precipitation: 0, wind_speed_10m: 5 },
    daily: { time: ["2026-12-29"], temperature_2m_min: [22], temperature_2m_max: [30], precipitation_sum: [1.2] }
  }), { status: 200, headers: { "content-type": "application/json" } });

  const result = await refreshFarmWeather(client, farmRow.id, fetcher);
  assert.equal(result.status, "fresh");
  assert.equal(result.snapshot?.id, snapshotRow.id);
  const insert = calls.find(call => call.sql.includes("INSERT INTO tsrfarm.farm_weather_snapshots"));
  assert.ok(insert);
  assert.equal(insert.values?.[0], farmRow.id);
  assert.match(String(insert.values?.[9]), /temperature_2m/);
  assert.equal(String(insert.values?.[10]).length, 64);
});

test("provider outage returns last-known-good snapshot and performs no insert", async () => {
  const { client, calls } = fakeClient(sql => {
    if (sql.includes("FROM tsrfarm.farms")) return { rows: [farmRow] };
    if (sql.includes("FROM tsrfarm.farm_weather_snapshots")) return { rows: [snapshotRow] };
    return { rows: [] };
  });
  const fetcher: typeof fetch = async () => new Response("offline", { status: 503 });
  const result = await refreshFarmWeather(client, farmRow.id, fetcher);
  assert.equal(result.status, "stale");
  assert.equal(result.snapshot?.id, snapshotRow.id);
  assert.equal(calls.some(call => call.sql.includes("INSERT INTO tsrfarm.farm_weather_snapshots")), false);
});

test("latest weather read reports unavailable without fabricating a snapshot", async () => {
  const { client } = fakeClient(() => ({ rows: [] }));
  const result = await getLatestFarmWeather(client, farmRow.id);
  assert.equal(result.status, "unavailable");
  assert.equal(result.snapshot, null);
});
