# TSRFARM Implementation Status — 2026-12-28

This status records repository evidence only. A draft PR, planned design, queued workflow or successful isolated test is not a production-readiness claim.

## Architecture decisions recorded

- Core farm operations remain usable without IoT devices/MQTT, AI cloud, local/Offline AI, weather providers, basemap tiles or external GIS services.
- PostgreSQL/PostGIS is the durable canonical store for operational data, approved agricultural knowledge, weather evidence and authoritative spatial records.
- AI-assisted extraction/generation creates candidate knowledge only. Provenance, normalization, deduplication, applicability and required review gates precede publication.
- Data and knowledge ingestion/maintenance continue during development and after production launch.
- Weather provider current conditions, forecasts, manual field observations and physical IoT sensor measurements are distinct evidence classes.
- MapLibre is a presentation layer; PostGIS remains authoritative for geometry and spatial queries.
- External weather/GIS adapters must fail independently and never block core transactions.

See:
- [ADR-0057 — Location-aware weather and GIS intelligence](ADR-0057-LOCATION-AWARE-WEATHER-GIS-INTELLIGENCE.md)
- [Product Blueprint](PRODUCT_BLUEPRINT.md)
- [System Architecture](SAD.md)
- [Database Design](DATABASE_DESIGN.md)
- [Roadmap](ROADMAP.md)

## Existing weather and GIS baseline

- Open-Meteo adapter provides provider-current conditions and a three-day forecast.
- The Open-Meteo adapter retains a bounded process cache, while draft PR #222 connects the authorized decision-support route to durable PostgreSQL snapshots and last-known fallback.
- Draft migrations 0057/0058 add tenant-scoped locations, provider observations, forecast runs/periods, ingestion attempts and provider health; evidence is frozen to its coordinate revision.
- The API path persists normalized provider data when available and reads a PostgreSQL snapshot as `stale` when the provider fails, with a 24-hour maximum age.
- Draft migration 0059 adds a forced-RLS CIME queue (only the SECURITY DEFINER control owner policy can access it) with `SKIP LOCKED` claiming, lease-generation fencing, retry backoff and dead-letter handling.
- A separate worker entrypoint processes the queue using a dedicated `weather_ingestion_runtime` role plus the CIME function-only capability. It has no HTTP listener and no access to general farm tables.
- [Weather Worker Operations](WEATHER_WORKER_OPERATIONS.md) documents the least-privilege principal and private-container execution model.
- These changes remain unmerged and undeployed; production history is not populated until the reviewed migrations are approved and deployed.
- Decision-support evidence resolves coordinates from the authorized tenant farm linked to the planting cycle.
- MapLibre farm map and PostGIS plot boundaries/revisions are present.
- Draft PR #223 adds a farm-center weather point marker and freshness card to MapLibre; governed layer registry, multi-source GIS layers and provider-supported spatial overlays remain open.
- Point-only forecasts must remain point/context information; no synthetic spatial raster may be implied.

## Active review slices

| PR | Branch | Scope | State |
|---|---|---|---|
| [#215](https://github.com/galleryabah-source/TSRFarm/pull/215) | tenant composite FK | Bootstrap session/item tenant integrity | Draft; unmerged |
| [#216](https://github.com/galleryabah-source/TSRFarm/pull/216) | crop search PostgreSQL acceptance | Published crop search runtime evidence | Draft; unmerged |
| [#217](https://github.com/galleryabah-source/TSRFarm/pull/217) | care outcome PostgreSQL acceptance | Care, media, operations and ledger route evidence | Draft; unmerged |
| [#219](https://github.com/galleryabah-source/TSRFarm/pull/219) | location weather GIS intelligence | ADR, blueprint, SAD, database design and roadmap updates | Draft; unmerged |
| [#220](https://github.com/galleryabah-source/TSRFarm/pull/220) | stale weather fallback | Bounded process-cache fallback and stale UI state | Draft; unmerged |
| [#221](https://github.com/galleryabah-source/TSRFarm/pull/221) | weather PostgreSQL persistence | Tenant-scoped durable schema, RLS and provenance | Draft; unmerged |
| [#222](https://github.com/galleryabah-source/TSRFarm/pull/222) | weather durable read path + CIME worker | PostgreSQL evidence, durable queue, lease-fenced worker and retry | Draft; unmerged |
| [#223](https://github.com/galleryabah-source/TSRFarm/pull/223) | GIS weather context layer | Cycle-bound farm point, freshness state and attribution | Draft; unmerged |

## Verified CI evidence

- PR #217 code head `c2c97e19280d299f799056efd8a26e5e29f3c843`: API build/unit, browser sync E2E, container image build and PostgreSQL API integration passed. Disposable PostgreSQL staging rehearsal also passed. These results apply to that exact code head.
- The route runtime matrix subsequently records acceptance for routes 40, 53 and 54 using the successful PostgreSQL integration job and staging run. The matrix-only follow-up commit is undergoing its own CI.
- PR #219's original documentation head passed database checks; later documentation updates have triggered fresh checks.
- PR #221 exact code head `e38eeaaa81c28ea8836aa994d743944eaaa1b11d`: API build/unit, PostgreSQL API integration, browser sync E2E, container image, database migration/RLS and disposable staging passed.
- PR #222 exact head `5ce7496fa5087b92f579418d5396554683da5b7a`: API build/unit, PostgreSQL API integration, browser sync E2E, container image, database migration/RLS, PostGIS smoke and disposable staging all passed.
- Migration 0059 CIME weather queue checks passed, including forced RLS, tenant-bound enqueue, coordinate-revision supersession, function-only ACL, stale lease rejection, current lease acknowledgement and retry backoff.
- The worker TypeScript entrypoint and container image compile successfully. Production worker process/replica soak and provider failure injection remain pending; no production worker is enabled.
- PR #223 exact head `9a0a96c5f20eb62948ce62c9368f8e86026134d4`: Web Application Checks (web tests, TypeScript lint, Next build and dependency audit) and Database checks passed. Browser acceptance for GIS weather marker states and responsive behavior remains pending.
- These are isolated CI/staging results only. PRs remain draft and no production database has been changed.

## Not yet production-ready

- Production worker soak tests: process termination during fetch, concurrent replicas, lease reclaim, provider outage, coordinate change during an active lease and dead-letter recovery.
- Production retention/partitioning policy, backup/restore coverage and operational freshness/coverage dashboards.
- Governed GIS layer registry, multi-source layer controls and provider-supported spatial overlays.
- End-to-end mode tests with IoT, AI, Offline AI, weather provider and map tile adapters disabled.
- Continuous data/knowledge ingestion pipeline implementation beyond existing knowledge governance foundations.
- Full release gates, backup/restore rehearsal, operational monitoring and approved deployment.

## Change-control boundaries

No merge to `main`, production migration, production deployment, paid weather/tile provider commitment or IoT procurement is authorized by this status document. Continue on isolated review branches and require exact-head CI plus staging evidence before acceptance.

## Cloudflare deployment preparation — 2026-12-28

This section records a staging deployment proof-of-concept on draft PR #223. It does not authorize a remote deployment.

### Runtime decisions

- Web: Next.js 15.5.31 using @opennextjs/cloudflare 1.21.2, Wrangler 4.177.0, nodejs_compat, and a staging-only Workers configuration.
- API: Fastify cannot run directly in Workers because find-my-way requires dynamic code generation, which the Workers runtime blocks. The verified target is a Worker edge proxy plus a Cloudflare Container built from the existing root Dockerfile. The API remains full Node.js 22/Fastify and receives its database/OIDC secrets at container startup.
- Weather CIME: a bounded scheduled Worker runs one batch by default every five minutes, using a separate least-privilege Hyperdrive binding. The existing private Node.js polling process remains supported.
- No workers.dev deployment, container image upload, Hyperdrive creation, Supabase provisioning, DNS change or production migration has been performed.

### Verified CI evidence

- API/Container exact code head 2b53a848124551c6e85e8b5ecc62888005687e9d: API build/unit, PostgreSQL API integration, browser sync E2E, container image build, API Worker/Container dry-run, scheduled weather Worker dry-run and local Container /healthz smoke all passed.
- The same exact head passed PostgreSQL migration/RLS checks, PostGIS capability smoke and disposable staging rehearsal.
- Web exact web-source head 92ed2ce786bf69e7ece34934353354dcdb861164: dependency audit, offline sync tests, web tests, TypeScript validation, Next production build, OpenNext Worker build and Wrangler dry-run all passed. No web source/config changes followed this check.
- These are CI/local rehearsal results. No remote Cloudflare or dedicated Supabase staging environment has been exercised.

### Remaining external deployment gates

- Cloudflare Containers require Workers Paid (minimum USD 5/month) and usage-based Container charges. The current staging API config uses one basic instance and a 10-minute inactivity timeout. Production availability requires a separately reviewed fixed-instance pool, health/routing strategy and measured cost; Cloudflare Containers do not currently provide built-in autoscaling.
- The connected Supabase account has no dedicated TSRFARM project. Do not reuse unrelated projects. The owner must select the organization and review the quoted project cost before provisioning.
- Wrangler Hyperdrive IDs remain local-preview placeholders. A dedicated staging database and separate API/weather credentials must be created before remote use.
- Configure Cloudflare edge rate limits; the API's in-process limiter is not a global distributed limit.
- Verify real Supabase Auth issuer/audience/JWKS, two-tenant RLS, private Storage authorization, API/Container restart, Cron lease recovery, worker soak, backup/restore and production observability.
- Production deployment remains blocked pending these checks and explicit owner approval.

## Bootstrap snapshot cleanup — 2026-12-28

Migration 0061 adds a narrowly scoped cleanup capability for expired bootstrap sessions. A NOLOGIN/NOBYPASSRLS function owner can select and delete only sessions whose expires_at has passed under RLS; the worker role receives EXECUTE only and app_runtime receives no DELETE privilege. The function defaults to dry-run and caps each batch at 500.

A separate scheduled Worker runs every 15 minutes, default batch 100, but is configured disabled and dry-run by default. It emits aggregate eligibility/deletion metrics only. It does not delete completed or invalidated sessions before their existing expiry and does not implement proposed tenant quotas. Remote Cron, Hyperdrive and destructive execution remain blocked pending dedicated staging and explicit owner approval.

### Bootstrap cleanup CI acceptance — 2026-12-28

Exact code head `26e2df030d1c6a5583a0454fbb8e914be763c693` passed all three relevant workflows:
- Database checks: [run 52211233469](https://github.com/galleryabah-source/TSRFarm/actions/runs/52211233469) — PASS.
- API checks: [run 52211233443](https://github.com/galleryabah-source/TSRFarm/actions/runs/52211233443) — PASS.
- Disposable local staging rehearsal: [run 52211233467](https://github.com/galleryabah-source/TSRFarm/actions/runs/52211233467) — PASS.

The database smoke test confirms dry-run is non-destructive, explicit destructive mode removes only expired parent sessions and cascades snapshot items, and unexpired sessions survive. The Worker bundle is validated but remains disabled and dry-run by default. These are local CI/rehearsal results; no remote Cloudflare Cron or dedicated Supabase staging has been exercised.
