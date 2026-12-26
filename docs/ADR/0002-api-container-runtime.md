# ADR 0002 — Portable API container and Cloudflare runtime options

- **Status:** Accepted for implementation of the portable container artifact; production runtime selection remains gated.
- **Date:** 2026-12-26
- **Owners:** TSRFARM project owner

## Context

TSRFARM's API is implemented with Fastify, Node.js 22 and PostgreSQL (node-postgres). The API uses transaction-scoped PostgreSQL settings, pooled connections, OIDC/JWKS verification, server-side Storage calls and explicit SIGTERM shutdown. The API must preserve one canonical runtime contract across local, staging and production environments.

Cloudflare Workers now expose substantial Node.js compatibility and a Node HTTP server bridge. However, Fastify's current integration with the Workers HTTP server runtime has a documented incompatibility report: Fastify initialization/logging and asynchronous boot operations can fail in the Worker global-scope lifecycle. The Fastify issue was closed as not planned, while the Cloudflare workerd Fastify support issue remains open at the time of this decision. We must not select direct Fastify-on-Workers as a production runtime without a reproducible compatibility proof.

Cloudflare Containers are generally available and run existing Linux container images. They are available on the Workers Paid plan. Containers are managed by a Worker/Durable Object and require a readiness check before forwarding requests.

## Decision

1. Produce a portable, minimal, non-root Node.js 22 API image from the repository root using the canonical root Dockerfile.
2. Keep application code and API contracts unchanged; the image runs the existing apps/api/dist/server.js.
3. Keep secrets out of the image and repository. Supply DATABASE_URL, OIDC issuer/audience/JWKS and Storage credentials through runtime secret management.
4. The image health check uses /healthz as a process/readiness probe only. It is not evidence of database, OIDC or Storage availability.
5. Evaluate Cloudflare Containers as the preferred managed Cloudflare runtime only after confirming Workers Paid entitlement, container limits/cost, outbound TLS connectivity to the selected Supabase PostgreSQL endpoint/pooler, request routing, cold-start/readiness behavior, graceful termination and staging observability.
6. Keep self-hosted Docker behind Cloudflare Tunnel as the portable fallback if Cloudflare Containers entitlement or cost is unsuitable. Do not expose the API port publicly.
7. Do not use direct Fastify-on-Workers until a dedicated compatibility spike passes the complete API integration suite and runtime lifecycle tests.
8. Do not deploy, create Cloudflare resources, change DNS, create Hyperdrive bindings, or apply production migrations as part of this ADR.

## Runtime options

| Option | Assessment | Gate |
|---|---|---|
| Fastify directly in Workers | Not approved; runtime integration risk remains unresolved | Dedicated compatibility spike |
| Fastify in Cloudflare Containers | Preferred managed Cloudflare candidate; full Linux Node runtime | Workers Paid entitlement, network, cost and staging tests |
| Docker on controlled host + Cloudflare Tunnel | Portable fallback; user retains host/database control | Host uptime, backups, patching, tunnel and monitoring |

## Acceptance gates before production

- Reproducible image build and container health smoke in CI.
- Runtime runs as non-root and contains production dependencies only.
- No secrets, .env files, local database volumes or development artifacts are baked into the image.
- OIDC issuer, audience and JWKS verified against the intended production identity provider.
- PostgreSQL runtime login is least privilege and RLS is tested using that exact login.
- Database connection limits and pooler behavior are measured under concurrency.
- Storage access is private, bounded and tested with real staging credentials.
- /healthz remains a process probe; a separate readiness/diagnostic check reports dependency health without exposing secrets.
- Graceful SIGTERM, restart, backup/restore, logs, metrics, rate limiting and rollback are proven in isolated staging.
- Owner explicitly approves the chosen runtime and production deployment.

## References

- Cloudflare Node.js compatibility: https://developers.cloudflare.com/workers/runtime-apis/nodejs/
- Cloudflare Node HTTP server integration: https://developers.cloudflare.com/workers/runtime-apis/nodejs/http/
- Cloudflare Containers overview and plan availability: https://developers.cloudflare.com/containers/
- Cloudflare Containers deployment and staging cautions: https://developers.cloudflare.com/containers/guides/deploy/
- Fastify Cloudflare HTTP API compatibility issue: https://github.com/fastify/fastify/issues/6314
- Cloudflare workerd Fastify support issue: https://github.com/cloudflare/workerd/issues/5087
