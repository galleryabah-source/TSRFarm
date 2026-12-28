import test from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../src/app.js";
import { Pool } from "pg";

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


test("published crop profile lookup uses the public route and parameterized code", async () => {
  const profile = {
    crop_id: "id-rice",
    code: "rice",
    name: "Padi",
    accepted_scientific_name: "Oryza sativa L.",
    sources: [{ title: "Reviewed source", url: "https://example.test/source" }]
  };
  const { pool, calls } = fakePool([profile]);
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/api/v1/crops/rice" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().data, profile);
  assert.match(calls[0].text, /FROM published_crop_encyclopedia/);
  assert.match(calls[0].text, /WHERE code = \$1/);
  assert.deepEqual(calls[0].values, ["rice"]);
  await app.close();
});


const runtimeDatabaseUrl = process.env.DATABASE_URL_RUNTIME;

test("published crop search and detail routes read the real PostgreSQL publication view under the restricted runtime login", {
  skip: !runtimeDatabaseUrl
}, async () => {
  const pool = new Pool({
    connectionString: runtimeDatabaseUrl,
    max: 1,
    application_name: "tsrfarm-crops-route-runtime-ci"
  });
  const app = buildApp(pool);
  try {
    const search = await app.inject({
      method: "GET",
      url: "/api/v1/crops?query=padi&group=cereal&limit=5"
    });
    assert.equal(search.statusCode, 200, search.body);
    assert.ok(search.json().data.some((crop: { code: string }) => crop.code === "rice"));
    assert.ok(search.json().pagination.total >= 1);
    assert.equal(search.json().pagination.limit, 5);
    assert.equal(search.json().pagination.offset, 0);

    const detail = await app.inject({
      method: "GET",
      url: "/api/v1/crops/rice"
    });
    assert.equal(detail.statusCode, 200, detail.body);
    assert.equal(detail.json().data.code, "rice");
    assert.equal(detail.json().data.name, "Padi");
    assert.ok(Array.isArray(detail.json().data.sources));
    assert.ok(detail.json().data.sources.some(
      (source: { title: string }) => source.title === "TSRFarm API integration fixture"
    ), "only the active verified CI citation should be exposed by the published view");

    const unpublished = await app.inject({
      method: "GET",
      url: "/api/v1/crops/tomato"
    });
    assert.equal(unpublished.statusCode, 404);
    assert.equal(unpublished.json().error.code, "CROP_NOT_FOUND");

    const runtimeView = await pool.query(
      "SELECT code FROM published_crop_encyclopedia WHERE code=$1",
      ["rice"]
    );
    assert.equal(runtimeView.rows.length, 1);
  } finally {
    await app.close();
    await pool.end();
  }
});
