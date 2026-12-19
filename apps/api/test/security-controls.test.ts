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

test("rate limiter never evicts an active bucket when its key capacity is reached", () => {
  const limiter = new ProcessLocalRateLimiter(100);
  const policy = { name: "test", max: 1, windowMs: 10_000 };

  for (let i = 0; i < 100; i += 1) {
    assert.equal(limiter.consume(`client-${i}`, policy, 10_000).allowed, true);
  }

  assert.equal(limiter.consume("client-0", policy, 10_001).allowed, false);
  const overflow = limiter.consume("new-client", policy, 10_001);
  assert.equal(overflow.allowed, false);
  assert.equal(overflow.remaining, 0);

  // A previously limited active client must remain limited; overflow cannot reset its counter.
  assert.equal(limiter.consume("client-0", policy, 10_002).allowed, false);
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
      // A rate-limit rejection is produced before the identity route handler
      // runs and contains no identity payload; assert no-store on handler responses.
      if (response.statusCode !== 429) {
        assert.equal(response.headers["cache-control"], "no-store");
        assert.equal(response.headers.pragma, "no-cache");
      }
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

test("unhandled API failures return a fixed public error without leaking internal secrets", async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  const pool = { connect: async () => { throw new Error("database must not be reached"); } } as unknown as Pool;
  const app = buildApp(pool);
  const internalDetails = [
    "SELECT * FROM tsrfarm.sync_device_credentials",
    "Bearer eyJhbGciOiJIUzI1NiJ9.internal-secret",
    "device-verifier-sha256:deadbeef"
  ].join(" | ");

  app.get("/test/internal-failure", async () => {
    throw new Error(internalDetails);
  });

  try {
    const response = await app.inject({
      method: "GET",
      url: "/test/internal-failure",
      headers: {
        authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.internal-secret",
        "x-device-credential": "device-verifier-sha256:deadbeef",
        "x-request-id": "attacker-controlled-request-id"
      }
    });
    const body = response.body;
    assert.equal(typeof response.headers["x-request-id"], "string");
    assert.notEqual(response.headers["x-request-id"], "attacker-controlled-request-id");
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.json(), {
      error: { code: "INTERNAL_ERROR", message: "Terjadi kesalahan pada layanan." }
    });
    for (const secret of [
      "SELECT * FROM tsrfarm.sync_device_credentials",
      "eyJhbGciOiJIUzI1NiJ9.internal-secret",
      "device-verifier-sha256:deadbeef"
    ]) {
      assert.equal(body.includes(secret), false, `public response leaked ${secret}`);
    }
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});
