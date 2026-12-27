import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { buildApp } from "../src/app.js";

const runtimeUrl = process.env.DATABASE_URL_RUNTIME;

test("crop search exposes only published PostgreSQL encyclopedia profiles", {
  skip: !runtimeUrl
}, async () => {
  const pool = new Pool({
    connectionString: runtimeUrl,
    max: 2,
    application_name: "tsrfarm-crop-search-runtime-integration"
  });
  const app = buildApp(pool);

  try {
    // The API integration fixture publishes rice and leaves the starter
    // horticulture candidates in editorial_review. Exercise the real Fastify
    // route with the restricted runtime database identity, not a mocked Pool.
    const publishedRice = await app.inject({
      method: "GET",
      url: "/api/v1/crops?query=padi&limit=10"
    });
    assert.equal(publishedRice.statusCode, 200);
    assert.ok(
      publishedRice.json().data.some((crop: { code: string }) => crop.code === "rice"),
      "the published rice profile must be discoverable by its Indonesian alias"
    );
    assert.ok(
      publishedRice.json().pagination.total >= 1,
      "search pagination total must include the published match"
    );

    const unpublishedStarter = await app.inject({
      method: "GET",
      url: "/api/v1/crops/tomato"
    });
    assert.equal(unpublishedStarter.statusCode, 404);
    assert.equal(unpublishedStarter.json().error.code, "CROP_NOT_FOUND");

    const invalidFilter = await app.inject({
      method: "GET",
      url: "/api/v1/crops?group=not-a-crop-group"
    });
    assert.equal(invalidFilter.statusCode, 400);
    assert.equal(invalidFilter.json().error.code, "INVALID_GROUP");
  } finally {
    await app.close();
    await pool.end();
  }
});
