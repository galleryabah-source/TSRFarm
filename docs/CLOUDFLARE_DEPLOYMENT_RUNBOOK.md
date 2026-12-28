# TSRFARM Cloudflare Deployment Runbook

## Scope and status

This runbook prepares an isolated Cloudflare Workers staging deployment. It does not authorize a production deployment, DNS change, database migration against production, or paid resource creation.

Current deployment targets:
- Web: Next.js 15 through the Cloudflare OpenNext adapter.
- API: Cloudflare Worker edge proxy plus a Cloudflare Container running the existing Node.js 22 + Fastify Docker image.
- PostgreSQL: a dedicated TSRFARM Supabase project, reached from the API Container through its private server-side `DATABASE_URL` connection string. The scheduled weather Worker uses a separate Hyperdrive binding.
- Weather/CIME worker: a separate scheduled Worker or a private container runtime; the existing long-running Node process is not deployed directly to a request-driven Worker.

The placeholder Hyperdrive IDs in `apps/api/wrangler.jsonc` and `apps/api/weather-worker.wrangler.jsonc` are local-preview-only. Replace them with actual staging Hyperdrive IDs before any remote preview or deployment. Never use a placeholder for a real deploy.

## Web preview

From `apps/web`:

1. Install dependencies with Node.js 22.
2. Copy `.env.local.example` to `.env.local` and set the dedicated TSRFARM staging Supabase URL and publishable key; these values are embedded during the Next.js build.
3. Copy `.dev.vars.example` to `.dev.vars` and set `TSRFARM_API_URL` to the local API staging URL for Worker runtime.
4. Run `npm run cf:preview`.
5. Verify login, tenant selection, private pages, API proxy, MapLibre, error handling and responsive behavior.

CI runs `npm run cf:build` and `wrangler deploy --dry-run`. This validates the Worker artifact only; it does not upload a Worker.

## API preview

Fastify cannot run directly inside Workers: its `find-my-way` router uses dynamic code generation (`new Function`), which the Workers runtime blocks. A local runtime smoke test reproduced the failure. The API therefore runs in the existing Docker image inside a Cloudflare Container; the Worker only proxies requests after the container passes `/healthz`. The web adapter is pinned to `@opennextjs/cloudflare 1.21.2` and Next.js `15.5.31` to satisfy its peer range.

The API Worker uses a `pg.Pool` with `maxUses: 1` so checked-out client sockets are not reused across separate Worker request checkouts; Hyperdrive owns upstream pooling. Validate this behavior with concurrent request and transaction tests before staging acceptance.

Hyperdrive is available on Cloudflare Workers Free with a documented allowance of 100,000 database statements per day; exceeding the daily limit blocks further statements until reset. Cloudflare Containers are not available on Free: they require Workers Paid (minimum USD 5/month) and bill active CPU, memory and disk beyond included usage. The published Workers Paid container allowance is 25 GiB-hours memory, 375 vCPU-minutes and 200 GB-hours disk per month; a `basic` 1 GiB instance consumes 1 GiB-hour for each active hour, so an always-on API will exceed the included memory allotment. Containers also do not currently provide built-in autoscaling. For a staging API Container configured as `basic` (1 GiB memory, 4 GB disk), an illustrative 30-day continuously-running month uses 720 GiB-hours of memory and 2,880 GB-hours of disk. After the included 25 GiB-hours and 200 GB-hours, those two dimensions alone are approximately USD 6.93 in overage (USD 6.26 memory + USD 0.67 disk), in addition to the USD 5 plan fee. CPU is billed on active CPU time and cannot be estimated without measured workload; request/Worker, Durable Object, logs and any additional egress/usage may add cost. With the configured 10-minute inactivity timeout, actual runtime may be lower, but traffic arriving more frequently than the timeout can keep the container awake. This is a planning estimate, not a Cloudflare quote.


Do not upgrade plans or enable billable services without explicit approval. See [Hyperdrive pricing](https://developers.cloudflare.com/hyperdrive/platform/pricing/) and [Containers pricing](https://developers.cloudflare.com/containers/platform/pricing/).

Before remote preview:

1. Copy `apps/api/.dev.vars.example` to `apps/api/.dev.vars` for local-only Auth/storage placeholders. Separately export `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_WEATHER_HYPERDRIVE`, and `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_BOOTSTRAP_HYPERDRIVE` in the shell for Wrangler local database emulation. The committed example contains placeholders, not credentials.
2. Create a dedicated TSRFARM staging PostgreSQL project. Do not reuse any other application's Supabase project.
3. Apply reviewed migrations only to that staging database.
4. Provision a least-privilege API runtime login and verify RLS with two tenants.
5. Set the dedicated staging `DATABASE_URL` and `DATABASE_SSL=true` as Wrangler secrets; use the Supabase pooler endpoint if direct database connectivity is not IPv4-compatible.
6. Set server-only secrets using Wrangler secret management: `AUTH_ISSUER`, `AUTH_AUDIENCE`, `AUTH_JWKS_URL`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` only if a server route actually requires it.
7. Set the exact issuer, audience and JWKS URL from the staging Supabase Auth project; verify against a real access token.
8. Run local Worker + Container preview against a disposable database before any remote staging deployment.
9. Create a separate Hyperdrive configuration for `WEATHER_HYPERDRIVE` using the dedicated `weather_ingestion_runtime` login; replace the placeholder ID in `apps/api/weather-worker.wrangler.jsonc` before running the scheduled weather worker remotely.
10. Create a separate Hyperdrive configuration for `BOOTSTRAP_HYPERDRIVE` using a dedicated LOGIN principal that is granted membership in `bootstrap_cleanup_worker`; the role itself is NOLOGIN/NOBYPASSRLS. The connection options set `role=bootstrap_cleanup_worker`, which receives EXECUTE on one SECURITY DEFINER cleanup function and no direct table access. Replace the placeholder ID in `apps/api/bootstrap-cleanup.wrangler.jsonc` only after reviewing the dedicated login and retention policy.

Do not place credentials in Git, `.dev.vars.example`, browser variables, build logs or CI artifacts.

## API compatibility gates

- Container image build, Worker-to-Container startup, `/healthz`, graceful stop, restart and cold-start behavior must pass.
- PostgreSQL transactions, `SET LOCAL app.tenant_id`, RLS and composite-FK checks must pass against the dedicated Supabase staging project.
- The API Container has a single staging instance; production must use a tested fixed instance pool and explicit request routing/health strategy because Containers do not currently autoscale.
- The rate limiter currently lives in process memory. The Fastify API runs inside a Container, but production must still configure Cloudflare edge rate-limiting rules or a shared rate-limit service. Do not treat one container's in-process limiter as a global limit.
- Health checks must distinguish process health from PostgreSQL readiness.
- Worker concurrency and Hyperdrive connection limits must be tested.

## CIME and weather

A separate bootstrap cleanup scheduled Worker (`src/workers/bootstrap-cleanup-scheduled.ts`) runs every 15 minutes with a maximum 100-session default batch (database function allows 1–500). It deletes only sessions whose persisted `expires_at` has passed; completed and invalidated sessions remain retained until that same expiry. Its config is deliberately `BOOTSTRAP_CLEANUP_ENABLED=false` and `BOOTSTRAP_CLEANUP_DRY_RUN=true`: deployment or Cron activation does not delete data. It first reports eligible session/item/byte counts. Actual deletion requires an explicit configuration change to enable the worker and disable dry-run after retention approval, plus a dedicated Hyperdrive login assigned to `bootstrap_cleanup_worker`. The database function owner is NOLOGIN/NOBYPASSRLS and has only SELECT/DELETE on bootstrap sessions with RLS policies restricted to expired rows for SELECT, row locking and DELETE, with only UPDATE(id) for PostgreSQL row-lock acquisition; API runtime has no DELETE grant. CI verifies dry-run, bounded deletion, cascade behavior, and the active-session safety boundary.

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
