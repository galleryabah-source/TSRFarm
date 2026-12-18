# Smart Tani AI — Implementation Status

**Updated:** 2026-12-18  
**Foundation PR:** [#1 — PostgreSQL foundation](https://github.com/galleryabah-source/TSRFarm/pull/1)  
**CIME PR:** [#2 — CIME and offline encyclopedia](https://github.com/galleryabah-source/TSRFarm/pull/2)  
**Current review slice:** Phase 6.1.14 — identity and tenant security hardening  
**Working branch:** `feature/phase-6-1-14-identity-security-review`

## Status summary

| Work item | Status | Evidence |
|---|---|---|
| Product blueprint and architecture baseline | Draft complete | `docs/PRD.md`, `docs/SAD.md` |
| PostgreSQL core schema and initial RLS | Implemented; further hardening added | `database/migrations/0001`–`0010` |
| CIME governance and knowledge publication guard | Implemented in review slices | CIME docs and migration/test gates |
| Offline encyclopedia starter data | 26 candidate profiles; publication governed | E1/E2 seeds and publication guard |
| Published encyclopedia read model | Implemented | Migrations 0005–0006 |
| Tenant identity bootstrap and audit append-only controls | Implemented baseline | Migration 0007 and RLS smoke tests |
| Issuer-aware OIDC identity key | Implemented in review branch; CI pending | Migration 0011, issuer/subject RLS policy and duplicate-subject integration test |
| Public crop search/detail API | Implemented | `apps/api`; published-only PostgreSQL view |
| OIDC/JWT verification | Implemented baseline; hardening remains | `apps/api/src/auth/oidc.ts`, OIDC tests |
| Local identity and membership discovery | Implemented baseline | `GET /api/v1/identity/me` |
| Tenant context and backend RBAC | Implemented baseline | `apps/api/src/auth/tenant-context.ts` |
| Farm/plot API | Implemented baseline | Tenant routes and PostgreSQL integration tests |
| Cultivation/observation API | Implemented baseline | Cultivation routes and integration tests |
| Cross-tenant/object-level authorization tests | Implemented baseline; coverage expansion remains | Tenant integration tests |
| Web and Android clients | Not implemented | Later roadmap phases |
| AI, weather and IoT adapters | Not implemented | Later roadmap phases |

## Database and API validation

- Database migrations are maintained under `database/migrations`.
- Migration 0007 enables self-scoped identity lookup, pre-tenant active-membership discovery and append-only audit privileges for the runtime role.
- The API is Node.js 22 / TypeScript / Fastify and validates OIDC access tokens server-side.
- Tenant API operations use one checked-out database connection and one transaction for authorization, tenant context, resource work and audit writes.
- Existing integration tests cover tenant membership denial, role denial, object-level cross-tenant access, pooled connection reuse and audit writes.
- PR #21's latest recorded CI evidence on commit `33d0bc05d9b0bb18034200dc9b95f5555397223e`: Database checks and isolated PostgreSQL staging rehearsal passed. PR #21 remains Draft and unmerged.

## Active security hardening

1. Rehearse migration 0011 and complete controlled account relinking for legacy rows whose `auth_issuer` is NULL. Runtime lookup now requires exact `(iss, sub)` and fails closed for legacy rows.
2. Expand OIDC negative tests for unknown key IDs, key rotation, unavailable JWKS, malformed/oversized tokens and configuration changes.
3. Verify RLS behavior for every tenant-owned table with absent context and a non-owner runtime role.
4. Review all route handlers for object-level authorization and cross-tenant foreign-key integrity.
5. Add rate limiting, request tracing, operational metrics and account deprovisioning/session-revocation procedures.
6. Complete security review and staging evidence before any production exposure.

## Deployment posture

No dedicated TSRFARM production database has been confirmed. Do not deploy against unrelated Supabase projects, do not use migration-owner credentials for API traffic, and do not expose the API publicly until CI, authentication, runtime privileges, TLS, rate limiting, monitoring, backups and security review are complete.

**Current posture: implementation under review; no merge to `main` or production deployment is authorized.**
