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
