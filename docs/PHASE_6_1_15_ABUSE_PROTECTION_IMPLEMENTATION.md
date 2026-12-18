# Phase 6.1.15 — API Abuse Protection and Safe Observability

**Implementation slice:** request correlation, process-local rate limiting and safe error telemetry.
**Status:** implemented in isolated review branch; commit `ab61e7f` passed API, database and disposable staging workflows. Additional Phase 6.1.16 integration assertions are being revalidated.
**Scope boundary:** no distributed rate-limit claim and no proxy trust is enabled.

## Implemented controls

- Fastify generates a cryptographically random request ID for every request. Caller-supplied `X-Request-ID` is not trusted.
- `X-Request-ID` is returned on success and error responses.
- API route classes have separate fixed-window quotas: identity (30/minute), writes (60/minute), reads (180/minute).
- Liveness/readiness probes are excluded from application quotas; network-edge protection remains required if exposed publicly.
- Client identity for this limiter is Fastify's socket-derived `request.ip`. `trustProxy` remains disabled; forwarded headers are not trusted.
- 429 responses include `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`.
- Pino redaction covers authorization, cookies, set-cookie and common credential fields.
- Error logging emits safe metadata only; raw error objects, request bodies and token material are not logged by the global handler.

## Rate-limit topology and limitations

The implementation uses an in-memory fixed-window map. Its enforcement scope is **one Node.js process**. It resets on process restart, does not coordinate multiple replicas, and must not be described as a global quota. The map has a bounded entry count and periodic expiry pruning.

Before multi-instance/public deployment, choose and approve a shared limiter store or enforce equivalent limits at a trusted edge. Until then this code is defence-in-depth only. No Redis, paid dependency, or external telemetry vendor is introduced.\n\n**Reverse-proxy caveat:** because proxy trust is deliberately disabled, every request arriving through the same tunnel/reverse-proxy socket may share one `request.ip` bucket. This avoids spoofed forwarded-IP bypass but can aggregate unrelated users and cause false throttling. Do not enable this policy unchanged behind Cloudflare Tunnel or another proxy for production traffic. First approve exact trusted proxy hops and a separate, spoof-resistant client-key design, or enforce per-client quotas at the trusted edge.

## Acceptance checklist

- [ ] API TypeScript build and unit tests pass.
- [ ] Request ID exists on 2xx, 4xx, 429 and 5xx responses.
- [ ] Spoofed `X-Forwarded-For` does not change the socket-derived client identity with proxy trust disabled.
- [ ] Burst tests verify deterministic 429 and reset behavior.
- [ ] Log capture proves no Authorization, Cookie, token, secret or raw body leakage.
- [ ] PostgreSQL integration and browser/offline-sync E2E remain green.
- [ ] Deployment topology explicitly approves a shared limiter or accepts edge-only distributed protection.

## Follow-on work

Phase 6.1.16 resource authorization matrix and Phase 6.1.17 identity lifecycle runbooks proceed in parallel, but are independently gated. Phase 6.1.18 production exposure remains blocked until all gates and owner approval are complete.
