# Smart Tani AI

Commercial Smart Agriculture & Crop Management Platform.

Smart Tani AI is a proposed multi-tenant, multi-crop agricultural SaaS platform combining farm management, crop-cycle monitoring, care scheduling, AI-assisted plant health screening, weather context, IoT telemetry, harvest records and farm analytics.

> Repository status: foundation, governance and the first read-only encyclopedia API are under review. This is not yet a production application.

## Product decisions
- Target: commercial SaaS for individual farmers, farmer groups, agribusinesses, companies and institutions.
- Crop coverage: multi-crop and variety-aware.
- Monitoring: hybrid (manual observations, photos/AI, weather and IoT).
- Clients: web and Android using shared APIs and domain contracts.
- Architecture: modular monolith with asynchronous workers.
- Core datastore: PostgreSQL with tenant isolation.
- Plant encyclopedia: canonical, curated PostgreSQL data; AI is optional and not required for ordinary search.

## Non-negotiable runtime principles

- Core TSRFARM workflows remain normal without IoT/MQTT, AI cloud, local/Offline AI, weather providers or external GIS tile services.
- IoT and AI are optional enrichment adapters; neither is a prerequisite for core operations.
- PostgreSQL/PostGIS is the durable source of truth for operational data, approved agricultural knowledge, weather snapshots and spatial records.
- Data and intelligence are continuously collected/imported/generated, normalized, validated, source-attributed, reviewed, versioned and maintained during development and after launch.
- AI-assisted extraction creates candidate knowledge only; approved database knowledge must be retrievable by deterministic services with AI disabled.
- Weather provider current conditions, forecasts, physical IoT measurements and manual field observations are separate evidence classes.
- GIS layers must disclose source, resolution, valid/retrieval time, units, attribution and freshness; no synthetic spatial precision from point-only forecasts.

## Current implementation
- PostgreSQL 16 core tenant/farm/crop foundation and initial RLS tests.
- CIME governance, knowledge lifecycle and publication controls.
- E1 and E2 encyclopedia starter batches (26 candidate profiles, all still under review).
- Node.js 22 + TypeScript + Fastify read-only crop API in `apps/api`.
- Deterministic PostgreSQL full-text and alias search over the published-only view.
- Verified source citation metadata in the public read model.

Migration 0007 establishes database-level membership bootstrap and append-only audit controls, but the API slice does not yet implement authentication, membership authorization, farm/plot writes, web/mobile clients or offline synchronization. Do not use it as a production deployment until the remaining security and operational gates pass.

## Documentation
| Document | Purpose |
|---|---|
| [Product Blueprint](docs/PRODUCT_BLUEPRINT.md) | Vision, personas, capabilities, business model and KPIs |
| [PRD](docs/PRD.md) | Functional/non-functional requirements and acceptance criteria |
| [System Architecture](docs/SAD.md) | Components, integrations, offline sync and deployment |
| [Database Design](docs/DATABASE_DESIGN.md) | PostgreSQL model, tenancy, integrity and RLS |
| [Roadmap](docs/ROADMAP.md) | Delivery phases, deliverables and exit gates |
| [Security](docs/SECURITY.md) | Security, privacy, audit, backup and AI/IoT boundaries |
| [Agronomy Rules](docs/AGRONOMY_RULES.md) | Evidence governance and safe recommendations |
| [Engineering Standards](docs/ENGINEERING_STANDARDS.md) | Repository structure, tests, CI and definition of done |
| [Offline Encyclopedia](docs/OFFLINE_ENCYCLOPEDIA_STRATEGY.md) | Database-backed crop knowledge independent of AI providers |
| [Implementation Status](docs/IMPLEMENTATION_STATUS.md) | Verified implementation and remaining gates |
| [Implementation Status — 2026-12-28](docs/IMPLEMENTATION_STATUS_2026-12-28.md) | Current architecture decisions, active review slices and verified CI evidence |

## API quick start

See [apps/api/README.md](apps/api/README.md). The crop directory and profile routes query PostgreSQL directly and do not call an LLM. The database must have migrations 0001–0007 applied and a least-privilege runtime role with SELECT access to `published_crop_encyclopedia`.

## Engineering principles
- Tenant context is derived and enforced server-side.
- Historical observations are append-oriented and auditable.
- AI results are advisory, versioned, traceable and reviewable.
- Measured, estimated, forecast and predicted values are distinct.
- Offline synchronization is idempotent and conflict-aware.
- Agronomy recommendations require applicable, traceable references.
- Unreviewed knowledge is never automatically published.
- No production deployment or merge to `main` without the required human approval.

See [ROADMAP.md](docs/ROADMAP.md) for delivery phases and acceptance gates.
