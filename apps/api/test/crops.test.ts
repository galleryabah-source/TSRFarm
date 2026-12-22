import test from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../src/app.js";
import type { Pool } from "pg";

function fakePool(rows: Record<string, unknown>[] = [], total = rows.length) {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const pool = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      if (text.includes("count(*)::int AS total")) {
        return { rows: [{ total }], rowCount: 1 };
      }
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
    sources: []
  }], 1);
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/api/v1/crops?query=padi&limit=5" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().data[0].code, "rice");
  assert.equal(response.json().pagination.total, 1);
  assert.match(calls[0].text, /published_crop_encyclopedia/);
  assert.deepEqual(calls[0].values, ["padi", null]);
  assert.deepEqual(calls[1].values, ["padi", null, 5, 0]);
  assert.doesNotMatch(calls[0].text + calls[1].text, /openai|llm|embedding|model_provider/i);
  await app.close();
});

test("pagination total remains correct when offset is beyond last row", async () => {
  const { pool } = fakePool([], 26);
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/api/v1/crops?offset=100" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().data.length, 0);
  assert.equal(response.json().pagination.total, 26);
  await app.close();
});

test("repeated non-scalar search parameters are rejected before database access", async () => {
  const { pool, calls } = fakePool();
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/api/v1/crops?query=padi&query=rice" });
  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0);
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

test("published crop profile returns reviewed offline content and provenance", async () => {
  const profile = {
    crop_id: "id-rice",
    code: "rice",
    name: "Padi",
    accepted_scientific_name: "Oryza sativa L.",
    profile_summary: "Tanaman pangan serealia.",
    cultivation_overview: "Budidaya mengikuti kondisi agroekologi setempat.",
    offline_content: { version: 1, sections: [] },
    content_version: 3,
    reviewed_at: "2026-12-20T00:00:00.000Z",
    sources: [{ title: "Panduan budidaya", publisher: "Sumber terverifikasi" }]
  };
  const { pool, calls } = fakePool([profile]);
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/api/v1/crops/rice" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().data.code, "rice");
  assert.equal(response.json().data.content_version, 3);
  assert.deepEqual(response.json().data.offline_content, { version: 1, sections: [] });
  assert.equal(response.json().data.sources[0].title, "Panduan budidaya");
  assert.match(calls[0].text, /published_crop_encyclopedia/);
  assert.deepEqual(calls[0].values, ["rice"]);
  await app.close();
});

test("invalid crop code is rejected before database access", async () => {
  const { pool, calls } = fakePool();
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/api/v1/crops/../private" });
  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0);
  await app.close();
});

test("crop search rejects overlong query before database access", async () => {
  const { pool, calls } = fakePool();
  const app = buildApp(pool);
  const response = await app.inject({
    method: "GET",
    url: `/api/v1/crops?query=${"x".repeat(121)}`
  });
  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0);
  await app.close();
});
