export type RateLimitPolicy = { name: string; max: number; windowMs: number };
export type RateLimitDecision = { allowed: boolean; limit: number; remaining: number; resetAt: number; retryAfterSeconds: number };

type Bucket = { count: number; resetAt: number };

export class ProcessLocalRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private operations = 0;

  constructor(private readonly maxEntries = 10_000) {
    if (!Number.isInteger(maxEntries) || maxEntries < 100) {
      throw new Error("maxEntries must be an integer >= 100");
    }
  }

  consume(key: string, policy: RateLimitPolicy, now = Date.now()): RateLimitDecision {
    if (!key || !Number.isInteger(policy.max) || policy.max < 1 ||
        !Number.isInteger(policy.windowMs) || policy.windowMs < 1) {
      throw new Error("Invalid rate-limit key or policy");
    }

    this.operations += 1;
    if (this.operations % 256 === 0) this.prune(now);

    let bucket = this.buckets.get(key);
    if (bucket && bucket.resetAt <= now) {
      this.buckets.delete(key);
      bucket = undefined;
    }

    if (!bucket) {
      // Never evict a live client's counter to make room for a new key.
      // At capacity, expire stale entries first and fail closed if all slots remain active.
      if (this.buckets.size >= this.maxEntries) this.prune(now);
      if (this.buckets.size >= this.maxEntries) {
        const earliestResetAt = Math.min(...Array.from(this.buckets.values(), entry => entry.resetAt));
        return {
          allowed: false,
          limit: policy.max,
          remaining: 0,
          resetAt: earliestResetAt,
          retryAfterSeconds: Math.max(1, Math.ceil((earliestResetAt - now) / 1000))
        };
      }
      bucket = { count: 0, resetAt: now + policy.windowMs };
      this.buckets.set(key, bucket);
    }

    bucket.count += 1;
    const allowed = bucket.count <= policy.max;
    return {
      allowed,
      limit: policy.max,
      remaining: Math.max(0, policy.max - bucket.count),
      resetAt: bucket.resetAt,
      retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))
    };
  }

  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}

export function rateLimitPolicy(method: string, route: string): RateLimitPolicy | null {
  if (route === "/healthz" || route === "/readyz") return null;
  if (route === "/api/v1/identity/me") {
    return { name: "identity", max: 30, windowMs: 60_000 };
  }
  if (route.startsWith("/api/v1/") && method !== "GET" && method !== "HEAD") {
    return { name: "api-write", max: 60, windowMs: 60_000 };
  }
  if (route.startsWith("/api/v1/")) {
    return { name: "api-read", max: 180, windowMs: 60_000 };
  }
  return null;
}
