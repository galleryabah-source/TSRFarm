# Smart Tani AI — Implementation Status

**Updated:** 2026-12-18  
**Foundation PR:** [#1 — PostgreSQL foundation](https://github.com/galleryabah-source/TSRFarm/pull/1)  
**CIME PR:** [#2 — CIME and offline encyclopedia](https://github.com/galleryabah-source/TSRFarm/pull/2)  
**Current review slice:** Coordinated security hardening plan — Phases 6.1.15–6.1.18  
**Working branch:** `feature/phase-6-1-15-18-security-hardening`

## Status summary

| Work item | Status | Evidence |
|---|---|---|
| Product blueprint and architecture baseline | Draft complete | `docs/PRD.md`, `docs/SAD.md` |
| PostgreSQL core schema and initial RLS | Implemented; further hardening added | `database/migrations/0001`–`0010` |
| CIME governance and knowledge publication guard | Implemented in review slices | CIME docs and migration/test gates |
| Offline encyclopedia starter data | 26 candidate profiles; publication governed | E1/E2 seeds and publication guard |
| Published encyclopedia read model | Implemented | Migrations 0005–0006 |
| Tenant identity bootstrap and audit append-only controls | Implemented baseline | Migration 0007 and RLS smoke tests |
| Issuer-aware OIDC identity key | Implemented in PR #22; CI green on latest documented head | Migration 0011, issuer/subject RLS policy and duplicate-subject integration test |
| Public crop search/detail API | Implemented | `apps/api`; published-only PostgreSQL view |
| OIDC/JWT verification | Implemented baseline; deployment egress hardening remains | `apps/api/src/auth/oidc.ts`, OIDC tests |
| Local identity and membership discovery | Implemented baseline | `GET /api/v1/identity/me` |
| Tenant context and backend RBAC | Implemented baseline | `apps/api/src/auth/tenant-context.ts` |
| Farm/plot API | Implemented baseline; farm assignment policy review remains | Tenant routes and PostgreSQL integration tests |
| Cultivation/observation API | Implemented baseline | Cultivation routes and integration tests |
| Cross-tenant/object-level authorization tests | Implemented baseline; full route/table matrix remains | Tenant integration tests |
| Phases 6.1.15–6.1.18 security hardening | Architecture and acceptance plan added; implementation not yet accepted | `docs/SECURITY_HARDENING_PHASES_6_1_15_TO_6_1_18.md` |
| Web and Android clients | Not implemented | Later roadmap phases |
| AI, weather and IoT adapters | Not implemented | Later roadmap phases |

## Database and API validation

- Database migrations are maintained under `database/migrations`.
- Migration 0007 enables self-scoped identity lookup, pre-tenant active-membership discovery and append-only audit privileges for the runtime role.
- The API is Node.js 22 / TypeScript / Fastify and validates OIDC access tokens server-side.
- Tenant API operations use one checked-out database connection and one transaction for authorization, tenant context, resource work and audit writes.
- Existing integration tests cover tenant membership denial, role denial, object-level cross-tenant access, pooled connection reuse and audit writes.
- PR #21 remains Draft and unmerged.
- PR #22's latest head `8f53e33514392da8b2215bbf2d43bbd68869e341` has Database checks #634, API checks #344 and Local staging rehearsal #46 completed successfully.

## Active security hardening

1. Phase 6.1.15 — API abuse protection, request correlation, safe structured security events, rate-limit policy and proxy trust.
2. Phase 6.1.16 — complete tenant-owned resource inventory, object-level authorization matrix, farm/plot assignment policy and RLS negative tests.
3. Phase 6.1.17 — audited identity provisioning, controlled relinking, disable/deprovision and access revocation workflows.
4. Phase 6.1.18 — production security gate covering TLS, trusted proxy, JWKS egress/redirect policy, least-privilege runtime DB, backup/restore, observability and release evidence.

The detailed scope and acceptance criteria are maintained in `docs/SECURITY_HARDENING_PHASES_6_1_15_TO_6_1_18.md`.

## Explicit blockers and decision gates

- Legacy identity relinking is documented but not executed; do not infer issuer provenance or bulk-backfill.
- Farm assignment semantics (tenant-wide role vs explicit farm assignment) require product-owner decision.
- Rate-limit implementation must match actual deployment topology; a process-local limiter must not be represented as cluster-wide protection.
- Trusted proxy addresses, JWKS egress allowlist, backup/restore target and production deployment environment are not approved.
- No production database, external identity provider, paid telemetry service or deployment is authorized.

## Deployment posture

No dedicated TSRFARM production database has been confirmed. Do not deploy against unrelated Supabase projects, do not use migration-owner credentials for API traffic, and do not expose the API publicly until all security phases, CI, authentication, runtime privileges, TLS, rate limiting, monitoring, backups and owner approval are complete.

**Current posture: security hardening under review; no merge to `main` or production deployment is authorized.**
