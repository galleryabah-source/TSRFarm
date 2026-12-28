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
- These changes remain unmerged and undeployed; production history is not populated until the reviewed migrations are approved and deployed.
- Decision-support evidence resolves coordinates from the authorized tenant farm linked to the planting cycle.
- MapLibre farm map and PostGIS plot boundaries/revisions are present.
- Governed weather GIS layers and spatial forecast overlays are not yet implemented.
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
| [#222](https://github.com/galleryabah-source/TSRFarm/pull/222) | weather durable read path | Persist provider evidence, failure receipts and PostgreSQL stale fallback | Draft; unmerged |

## Verified CI evidence

- PR #217 code head `c2c97e19280d299f799056efd8a26e5e29f3c843`: API build/unit, browser sync E2E, container image build and PostgreSQL API integration passed. Disposable PostgreSQL staging rehearsal also passed. These results apply to that exact code head.
- The route runtime matrix subsequently records acceptance for routes 40, 53 and 54 using the successful PostgreSQL integration job and staging run. The matrix-only follow-up commit is undergoing its own CI.
- PR #219's original documentation head passed database checks; later documentation updates have triggered fresh checks.
- PR #221 exact code head `e38eeaaa81c28ea8836aa994d743944eaaa1b11d`: API build/unit, PostgreSQL API integration, browser sync E2E, container image, database migration/RLS and disposable staging passed.
- PR #222 exact code head `d55e9e04f7d7c733df67469329afcc21dfe62744`: API build/unit, PostgreSQL API integration (53/53 tests), browser sync E2E, container image, database migration/RLS and disposable staging passed. The weather integration test covers idempotency, tenant isolation, stale fallback, failed-attempt retry metadata and coordinate-revision invalidation.
- These are isolated CI/staging results only. Both PRs remain draft and no production database has been changed.

## Not yet production-ready

- Scheduled background ingestion worker, CIME dispatch/lease fencing and autonomous bounded retry processing; current API path records attempts and retry metadata but does not run a background worker.
- Production retention/partitioning policy, backup/restore coverage and operational freshness/coverage dashboards.
- GIS weather panel, governed layer registry and supported spatial overlays.
- End-to-end mode tests with IoT, AI, Offline AI, weather provider and map tile adapters disabled.
- Continuous data/knowledge ingestion pipeline implementation beyond existing knowledge governance foundations.
- Full release gates, backup/restore rehearsal, operational monitoring and approved deployment.

## Change-control boundaries

No merge to `main`, production migration, production deployment, paid weather/tile provider commitment or IoT procurement is authorized by this status document. Continue on isolated review branches and require exact-head CI plus staging evidence before acceptance.
