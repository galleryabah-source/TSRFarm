import test from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../src/app.js";
import type { Pool } from "pg";

function fakePool(rows: Record<string, unknown>[] = []) {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const pool = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      return { rows, rowCount: rows.length };
    }
  } as unknown as Pool;
  return { pool, calls };
}

test("health endpoint does not depend on AI credentials", async () => {
  const { pool } = fakePool();
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/healthz" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: "ok", service: "tsrfarm-api" });
  await app.close();
});

test("crop search uses only the published PostgreSQL view and parameterized SQL", async () => {
  const { pool, calls } = fakePool([{
    crop_id: "id-1",
    code: "rice",
    name: "Padi",
    accepted_scientific_name: "Oryza sativa L.",
    sources: [],
    total: 1,
    rank: 0.8
  }]);
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/api/v1/crops?query=padi&limit=5" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().data[0].code, "rice");
  assert.equal(response.json().pagination.total, 1);
  assert.match(calls[0].text, /published_crop_encyclopedia/);
  assert.deepEqual(calls[0].values, ["padi", "%padi%", null, 5, 0]);
  assert.doesNotMatch(calls[0].text, /AI|LLM|embedding/i);
  await app.close();
});

test("invalid crop group is rejected before database access", async () => {
  const { pool, calls } = fakePool();
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/api/v1/crops?group=unknown" });
  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0);
  await app.close();
});

test("unpublished or missing crop profile returns 404", async () => {
  const { pool } = fakePool();
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/api/v1/crops/not-found" });
  assert.equal(response.statusCode, 404);
  await app.close();
});
