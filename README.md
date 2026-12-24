# Smart Tani AI

Commercial Smart Agriculture & Crop Management Platform.

Smart Tani AI is a proposed multi-tenant, multi-crop agricultural SaaS platform combining farm management, crop-cycle monitoring, care scheduling, AI-assisted plant health screening, weather context, IoT telemetry, harvest records, and farm analytics.

> Repository status: product and engineering blueprint. This is not yet a production application.

## Product decisions
- Target: commercial SaaS for individual farmers, farmer groups, agribusinesses, companies, and institutions.
- Crop coverage: multi-crop and variety-aware.
- Monitoring: hybrid (manual observations, photos/AI, weather, and IoT).
- Clients: web and Android using shared APIs and domain contracts.
- Architecture: modular monolith with asynchronous workers.
- Core datastore: PostgreSQL with tenant isolation.

## Documentation
| Document | Purpose |
|---|---|
| [Product Blueprint](docs/PRODUCT_BLUEPRINT.md) | Vision, personas, capabilities, business model, KPIs |
| [PRD](docs/PRD.md) | Functional/non-functional requirements and acceptance criteria |
| [System Architecture](docs/SAD.md) | Components, integrations, offline sync and deployment |
| [Database Design](docs/DATABASE_DESIGN.md) | PostgreSQL model, tenancy, integrity and RLS |
| [Roadmap](docs/ROADMAP.md) | 24-week phases, deliverables and exit gates |
| [Security](docs/SECURITY.md) | Security, privacy, audit, backup, AI/IoT boundaries |
| [Agronomy Rules](docs/AGRONOMY_RULES.md) | Evidence governance and safe recommendations |
| [Engineering Standards](docs/ENGINEERING_STANDARDS.md) | Repository structure, tests, CI and definition of done |
| [Consolidation & Hardening Program](docs/CONSOLIDATION_AND_HARDENING_PROGRAM.md) | Current integration baseline, workstreams, audit findings and release gates |

## Recommended sequence
1. Validate product workflows and agronomy data governance.
2. Implement tenant-safe platform foundation.
3. Implement farms, plots, crops, varieties, and planting cycles.
4. Implement observations, media, and care tasks.
5. Deliver Android offline field capture.
6. Add AI screening and curated agronomy retrieval.
7. Add weather, IoT, and analytics.
8. Complete billing, security review, pilot, and controlled launch.

## Engineering principles
- Tenant context is derived and enforced server-side.
- Historical observations are append-oriented and auditable.
- AI results are advisory, versioned, traceable, and reviewable.
- Measured, estimated, forecast, and predicted values are distinct.
- Offline synchronization is idempotent and conflict-aware.
- Agronomy recommendations require applicable, traceable references.

See [ROADMAP.md](docs/ROADMAP.md) for delivery phases and acceptance gates.