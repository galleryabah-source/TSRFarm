import test from "node:test";
import assert from "node:assert/strict";
import { ProcessLocalRateLimiter, rateLimitPolicy } from "../src/security-controls.js";

test("rate limiter allows the configured burst and rejects the next request", () => {
  const limiter = new ProcessLocalRateLimiter();
  const policy = { name: "test", max: 2, windowMs: 1_000 };
  assert.equal(limiter.consume("client-a", policy, 10_000).allowed, true);
  assert.equal(limiter.consume("client-a", policy, 10_100).allowed, true);
  const rejected = limiter.consume("client-a", policy, 10_200);
  assert.equal(rejected.allowed, false);
  assert.equal(rejected.remaining, 0);
  assert.equal(rejected.retryAfterSeconds, 1);
});

test("rate limiter resets a bucket after its fixed window", () => {
  const limiter = new ProcessLocalRateLimiter();
  const policy = { name: "test", max: 1, windowMs: 1_000 };
  assert.equal(limiter.consume("client-a", policy, 10_000).allowed, true);
  assert.equal(limiter.consume("client-a", policy, 10_500).allowed, false);
  assert.equal(limiter.consume("client-a", policy, 11_000).allowed, true);
});

test("rate-limit policy separates identity, writes, reads and health probes", () => {
  assert.equal(rateLimitPolicy("GET", "/healthz"), null);
  assert.equal(rateLimitPolicy("GET", "/readyz"), null);
  assert.equal(rateLimitPolicy("GET", "/api/v1/identity/me")?.max, 30);
  assert.equal(rateLimitPolicy("POST", "/api/v1/tenants/:tenantId/farms")?.max, 60);
  assert.equal(rateLimitPolicy("GET", "/api/v1/crops")?.max, 180);
});

test("rate limiter isolates client buckets", () => {
  const limiter = new ProcessLocalRateLimiter();
  const policy = { name: "test", max: 1, windowMs: 1_000 };
  assert.equal(limiter.consume("client-a", policy, 10_000).allowed, true);
  assert.equal(limiter.consume("client-b", policy, 10_000).allowed, true);
});

import { buildApp } from "../src/app.js";
import type { Pool } from "pg";

test("API emits server-generated request IDs and throttles identity bursts", async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  const pool = { connect: async () => { throw new Error("database must not be reached"); } } as unknown as Pool;
  const app = buildApp(pool);
  try {
    const ids = new Set<string>();
    let lastStatus = 0;
    for (let i = 0; i < 31; i += 1) {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/identity/me",
        headers: { "x-request-id": "attacker-controlled-id", "x-forwarded-for": `203.0.113.${i}` }
      });
      const requestId = response.headers["x-request-id"];
      assert.equal(typeof requestId, "string");
      assert.notEqual(requestId, "attacker-controlled-id");
      ids.add(String(requestId));
      lastStatus = response.statusCode;
      if (i === 30) {
        assert.equal(response.statusCode, 429);
        assert.equal(response.json().error.code, "RATE_LIMITED");
        assert.equal(response.headers["retry-after"], "60");
      }
    }
    assert.equal(ids.size, 31);
    assert.equal(lastStatus, 429);
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});
