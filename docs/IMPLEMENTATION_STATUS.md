# Smart Tani AI — Implementation Status

**Updated:** 2026-12-09  
**Foundation PR:** [#1 — PostgreSQL foundation](https://github.com/galleryabah-source/TSRFarm/pull/1)  
**CIME PR:** [#2 — CIME and offline encyclopedia](https://github.com/galleryabah-source/TSRFarm/pull/2)  
**API PR:** [#3 — AI-independent crop encyclopedia API](https://github.com/galleryabah-source/TSRFarm/pull/3)  
**Working branch:** `feature/phase-2-offline-encyclopedia-api`

## Status summary

| Work item | Status | Evidence |
|---|---|---|
| Product blueprint and architecture baseline | Draft complete | `docs/PRD.md`, `docs/SAD.md` |
| PostgreSQL core schema and initial RLS | Implemented; further hardening added | Migrations 0001 and 0007 |
| CIME governance and knowledge publication guard | Implemented in Draft PR | PR #2 |
| Offline encyclopedia starter data | 26 candidate profiles; not published | E1/E2 seeds |
| Published encyclopedia read model | Implemented | Migrations 0005–0006 |
| Tenant identity bootstrap and audit append-only controls | Implemented and CI validated | Migration 0007 and expanded RLS smoke test |
| Public crop search/detail API | Implemented as draft slice | `apps/api`; published-only PostgreSQL view |
| API TypeScript build and unit tests | Passing | API checks workflow |
| External authentication integration | Not implemented | Requires provider and token verification |
| Backend membership/role authorization | Not implemented | Must set trusted context after identity verification |
| Farm/plot CRUD API | Not implemented | Depends on authenticated tenant authorization |
| Web and Android clients | Not implemented | Later roadmap phases |
| AI, weather and IoT adapters | Not implemented | Later roadmap phases |

## Database validation

- E1/E2 seed and PostgreSQL 16 migration checks previously passed.
- Migration 0006 adds verified source citations to the public read view.
- Migration 0007 adds self-scoped RLS on `app_users`, pre-tenant active-membership discovery, membership-scoped tenant visibility and append-only audit privileges for the runtime role.
- Database CI run [48249238453](https://github.com/galleryabah-source/TSRFarm/actions/runs/48249238453) passed migrations 0001–0007, runtime role provisioning, membership bootstrap/RLS checks, publication guard, E1/E2 seeds and citation-view smoke tests.
- API CI run [48249238451](https://github.com/galleryabah-source/TSRFarm/actions/runs/48249238451) passed the TypeScript build, unit tests and PostgreSQL-backed API integration with no AI provider credentials.

## API slice

The Node.js 22 / TypeScript / Fastify package in `apps/api` exposes:
- `GET /healthz` — process liveness.
- `GET /readyz` — PostgreSQL readiness.
- `GET /api/v1/crops` — deterministic search and pagination.
- `GET /api/v1/crops/:code` — published crop profile and verified citations.

The API reads only `published_crop_encyclopedia`. It has no AI SDK, model-provider key or model call in the lookup path. The public read-only API is not yet deployed and is not the authenticated tenant API.

## Remaining security and delivery gates

1. Integrate an external authentication provider and verify access tokens server-side.
2. Set `app.auth_subject` from the verified identity and resolve active memberships inside a transaction.
3. After tenant selection, set `app.tenant_id` transaction-locally; never accept either setting from client input.
4. Implement role/permission and farm/plot resource-scope checks in the backend.
5. Define separate least-privilege roles for public read API, tenant runtime, migration owner and workers.
6. Expand RLS tests across every tenant-owned table and CRUD path, including pooled-connection reuse.
7. Add authenticated tenant API integration tests, rate limiting, request tracing and production observability.
8. Confirm dedicated TSRFarm database target, backup/restore and deployment secrets before deployment.

## Deployment posture

No dedicated TSRFarm production database has been confirmed. Do not deploy against unrelated Supabase projects, do not use migration-owner credentials for API traffic, and do not expose the API publicly until CI, authentication, runtime privileges, TLS, rate limiting, monitoring, backups and security review are complete.

**Current posture: implementation under review; no merge to `main` or production deployment is authorized.**
