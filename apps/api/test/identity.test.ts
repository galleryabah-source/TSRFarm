import test from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../src/app.js";
import type { Pool } from "pg";

function noConnectPool() {
  let connectCalls = 0;
  const pool = { connect: async () => {
    connectCalls += 1;
    throw new Error("database should not be reached");
  } } as unknown as Pool;
  return { pool, getConnectCalls: () => connectCalls };
}

test("identity endpoint rejects missing bearer token before database access", async () => {
  const { pool, getConnectCalls } = noConnectPool();
  const app = buildApp(pool);
  const response = await app.inject({ method: "GET", url: "/api/v1/identity/me" });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "AUTHENTICATION_REQUIRED");
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers.pragma, "no-cache");
  assert.equal(getConnectCalls(), 0);
  await app.close();
});

test("identity endpoint rejects malformed authorization header", async () => {
  const { pool, getConnectCalls } = noConnectPool();
  const app = buildApp(pool);
  const response = await app.inject({
    method: "GET", url: "/api/v1/identity/me",
    headers: { authorization: "Basic abc123" }
  });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "AUTHENTICATION_REQUIRED");
  assert.equal(getConnectCalls(), 0);
  await app.close();
});
