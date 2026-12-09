# Smart Tani AI — Implementation Status

**Updated:** 2026-12-09  
**Current milestone:** Phase 1 foundation + Phase 2 encyclopedia API  
**Foundation PR:** [#1 — PostgreSQL foundation](https://github.com/galleryabah-source/TSRFarm/pull/1)  
**CIME PR:** [#2 — CIME and offline encyclopedia](https://github.com/galleryabah-source/TSRFarm/pull/2)  
**API branch:** `feature/phase-2-offline-encyclopedia-api`

## Status summary

| Work item | Status | Evidence |
|---|---|---|
| Product blueprint and architecture baseline | Draft complete | `docs/PRD.md`, `docs/SAD.md` |
| Core PostgreSQL migration and initial RLS | Implemented; limited smoke coverage | Migration 0001 and tenant RLS test |
| CIME governance and knowledge publication guard | Implemented in Draft PR | PR #2 |
| Offline encyclopedia starter data | 26 candidate profiles; not published | E1/E2 seeds |
| Published encyclopedia read model | Implemented through migration 0006 | Published-only view with verified source citations |
| Public crop search/detail API | Implemented as draft slice | `apps/api` |
| API build and unit tests | CI pending | `.github/workflows/api-check.yml` |
| Authentication and tenant membership resolution | Not implemented | Security design gate remains open |
| Farm/plot CRUD API | Not implemented | Depends on authentication and tenant authorization |
| Web and Android clients | Not implemented | Later roadmap phases |
| AI, weather and IoT adapters | Not implemented | Later roadmap phases |

## Verified database validation

- E1 baseline and E2 candidate seed validation passed on PostgreSQL 16.
- E2 run [48247026983](https://github.com/galleryabah-source/TSRFarm/actions/runs/48247026983) completed successfully.
- Migration 0006 and its source-citation contract are added on the API branch; its CI result must pass before merge.
- These tests validate schema and selected invariants. They are not a full security audit or production readiness approval.

## API slice

The Node.js 22 / TypeScript / Fastify package in `apps/api` exposes:
- `GET /healthz` — process liveness.
- `GET /readyz` — PostgreSQL readiness.
- `GET /api/v1/crops` — deterministic search and pagination.
- `GET /api/v1/crops/:code` — published crop profile and verified citations.

The API reads only `published_crop_encyclopedia`. It has no AI SDK or model-provider dependency. The public read-only API is not yet deployed and is not a substitute for the authenticated tenant API.

## Security findings and remaining gates

The Phase 1 review identified work that must be addressed before tenant CRUD is implemented:
1. Add a safe membership-resolution/bootstrap mechanism that works before `app.tenant_id` is set.
2. Protect `app_users` from unrestricted runtime access.
3. Make tenant audit records append-only for the runtime role.
4. Expand RLS tests across all tenant-owned tables and CRUD operations.
5. Define separate, least-privilege roles for public read API, tenant runtime, migration owner and background workers.
6. Implement authentication, authorization, resource scope checks and transaction-local tenant context.
7. Add integration tests for connection-pool reuse, missing context and cross-tenant access.

## Deployment posture

No dedicated TSRFarm production database has been confirmed. Do not deploy this API against unrelated Supabase projects, do not use migration-owner credentials for API traffic, and do not expose the API publicly until rate limiting, TLS, runtime privileges, monitoring, backups and security review are complete.

**Current posture: implementation under review; no merge to `main` or production deployment is authorized.**
