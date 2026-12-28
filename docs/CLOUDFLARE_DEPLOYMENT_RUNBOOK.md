# TSRFARM Cloudflare Deployment Runbook

## Scope and status

This runbook prepares an isolated Cloudflare Workers staging deployment. It does not authorize a production deployment, DNS change, database migration against production, or paid resource creation.

Current deployment targets:
- Web: Next.js 15 through the Cloudflare OpenNext adapter.
- API: Fastify through Cloudflare Workers' Node.js HTTP server bridge.
- PostgreSQL: a dedicated TSRFARM Supabase project, reached from the API Worker through Cloudflare Hyperdrive.
- Weather/CIME worker: a separate scheduled Worker or a private container runtime; the existing long-running Node process is not deployed directly to a request-driven Worker.

The placeholder Hyperdrive IDs in `apps/api/wrangler.jsonc` and `apps/api/weather-worker.wrangler.jsonc` are local-preview-only. Replace them with actual staging Hyperdrive IDs before any remote preview or deployment. Never use a placeholder for a real deploy.

## Web preview

From `apps/web`:

1. Install dependencies with Node.js 22.
2. Copy `.dev.vars.example` to `.dev.vars` and provide the dedicated TSRFARM staging Supabase URL and publishable key.
3. Set `TSRFARM_API_URL` to the local API staging URL.
4. Run `npm run cf:preview`.
5. Verify login, tenant selection, private pages, API proxy, MapLibre, error handling and responsive behavior.

CI runs `npm run cf:build` and `wrangler deploy --dry-run`. This validates the Worker artifact only; it does not upload a Worker.

## API preview

The API Worker uses `httpServerHandler` with the existing Fastify server and Hyperdrive's `connectionString`. It requires Node.js compatibility and `pg >= 8.16.3` (the API dependency is declared at `^8.16.3`; the current lock resolves `8.23.1`). The web adapter is pinned to `@opennextjs/cloudflare 1.21.2` and Next.js `15.5.31` to satisfy its peer range.

The API Worker uses a `pg.Pool` with `maxUses: 1` so checked-out client sockets are not reused across separate Worker request checkouts; Hyperdrive owns upstream pooling. Validate this behavior with concurrent request and transaction tests before staging acceptance.

Hyperdrive is available on Cloudflare Workers Free with a documented allowance of 100,000 database statements per day; exceeding the daily limit blocks further statements until reset. Workers Paid currently starts at USD 5/month and increases the included usage. Do not upgrade plans or enable billable services without explicit approval. See [Hyperdrive pricing](https://developers.cloudflare.com/hyperdrive/platform/pricing/).

Before remote preview:

1. Copy `apps/api/.dev.vars.example` to `apps/api/.dev.vars` for local-only Auth/storage placeholders. Separately export `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` and `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_WEATHER_HYPERDRIVE` in the shell for Wrangler local database emulation. The committed example contains placeholders, not credentials.
2. Create a dedicated TSRFARM staging PostgreSQL project. Do not reuse any other application's Supabase project.
3. Apply reviewed migrations only to that staging database.
4. Provision a least-privilege API runtime login and verify RLS with two tenants.
5. Create a Hyperdrive configuration pointing to that staging database.
6. Replace the placeholder Hyperdrive ID in `apps/api/wrangler.jsonc`.
7. Set server-only secrets using Wrangler secret management: `AUTH_ISSUER`, `AUTH_AUDIENCE`, `AUTH_JWKS_URL`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` only if a server route actually requires it.
8. Set the exact issuer, audience and JWKS URL from the staging Supabase Auth project; verify against a real access token.
9. Run local Worker preview against a disposable database before any remote staging deployment.

Do not place credentials in Git, `.dev.vars.example`, browser variables, build logs or CI artifacts.

## API compatibility gates

- Fastify server integration through `cloudflare:node` must pass Worker runtime tests.
- PostgreSQL transactions, `SET LOCAL app.tenant_id`, RLS and composite-FK checks must pass through Hyperdrive.
- The rate limiter currently lives in process memory. Cloudflare Workers isolates are distributed; production requires Cloudflare edge rate-limiting rules or a shared rate-limit service. Do not treat the in-process limiter as a global limit.
- Health checks must distinguish process health from PostgreSQL readiness.
- Worker concurrency and Hyperdrive connection limits must be tested.

## CIME and weather

The current `start:weather-worker` remains available for a private Node.js process. A separate bounded scheduled Worker entrypoint (`src/workers/weather-ingestion-scheduled.ts`) now calls the shared `runWeatherIngestionBatch` core once per Cron Trigger (every five minutes, default batch size one). It uses a separate `WEATHER_HYPERDRIVE` binding and must authenticate as `weather_ingestion_runtime` plus `cime_monitor_worker`. The worker must retain lease fencing, retries, dead-letter handling, tenant RLS and lease expiry. CI validates the scheduled Worker bundle without uploading it; live Cron execution and failure/reclaim soak tests remain staging gates.

## Production gate

Production remains blocked until:
- All repository CI and disposable staging workflows pass on the exact candidate commit.
- Web and API Worker runtime smoke tests pass.
- Dedicated staging Supabase Auth and Hyperdrive are verified.
- Two-tenant authorization/RLS, browser login, offline sync, GIS, weather, and worker recovery tests pass.
- Rate limiting, observability, backup/restore and rollback are rehearsed.
- Product owner explicitly approves the production release.

No production deployment, DNS change, or production database mutation is performed by this runbook.
