import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { buildApp } from "../src/app.js";

const databaseUrl = process.env.DATABASE_URL;

test("published crop search and profile work against PostgreSQL with no AI configuration", {
  skip: !databaseUrl
}, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const app = buildApp(pool);

  try {
    const search = await app.inject({
      method: "GET",
      url: "/api/v1/crops?query=padi&group=cereal"
    });
    assert.equal(search.statusCode, 200);
    assert.equal(search.json().data[0].code, "rice");
    assert.equal(search.json().pagination.total, 1);
    assert.equal(search.json().data[0].sources[0].title, "TSRFarm API integration fixture");

    const profile = await app.inject({
      method: "GET",
      url: "/api/v1/crops/rice"
    });
    assert.equal(profile.statusCode, 200);
    assert.equal(profile.json().data.accepted_scientific_name, "Oryza sativa L.");
    assert.equal(profile.json().data.sources.length, 1);

    const editorial = await app.inject({
      method: "GET",
      url: "/api/v1/crops/tomato"
    });
    assert.equal(editorial.statusCode, 404);
  } finally {
    await app.close();
    await pool.end();
  }
});
