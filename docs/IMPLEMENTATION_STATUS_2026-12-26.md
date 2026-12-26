# TSRFarm — Verified Implementation Status

**Evidence date:** 2026-12-26  
**Repository:** `galleryabah-source/TSRFarm`  
**Purpose:** Evidence ledger for the current implementation work. This document supplements `PRODUCT_BLUEPRINT.md` and `ROADMAP.md`; it does not replace the roadmap baseline or authorize merge/deployment.

## 1. Executive status

TSRFarm has substantial working vertical slices in tenant identity and authorization, crop-cycle operations, offline synchronization, PostGIS plot boundaries, plant/soil health evidence, care execution, harvest traceability and cycle economics. The remaining release risk is no longer primarily feature count: it is end-to-end acceptance, runtime authorization evidence, hosted infrastructure proof, browser UAT, agronomy review and operational readiness.

No production deployment is evidenced by this status. No merge to `main` is authorized by this document.

## 2. Active implementation pull requests

| Workstream | PR | Exact head checked | State | Verified CI evidence | Remaining acceptance |
|---|---:|---|---|---|---|
| MapLibre + PostGIS GIS | [#195](https://github.com/galleryabah-source/TSRFarm/pull/195) | `b0821642ec7a66ae733392122a293f41a52e086e` | Open, Draft, not merged | Web checks, PostGIS capability smoke, PostgreSQL migration/RLS all successful | Browser visual UAT; select and validate production basemap/style provider, attribution, availability and service terms; set HTTPS `NEXT_PUBLIC_TSRFARM_MAP_STYLE_URL` in the intended environment |
| Offline boundary synchronization | [#196](https://github.com/galleryabah-source/TSRFarm/pull/196) | `221cdbb5e9744fdab041f2f83185267e7961623c` | Open, Draft, not merged | API build/test, PostgreSQL integration, browser sync E2E, disposable PostgreSQL rehearsal, database and PostGIS checks successful | Field-device/browser UAT under real intermittent connectivity; verify recovery and conflict-resolution usability |
| Route authorization and Plant Health security | [#197](https://github.com/galleryabah-source/TSRFarm/pull/197) | Branch head `ef610301da59a45dbe9d6b6d925ce8e28491539a` (docs-only after code head `af13a57f90849db488b519f029b315583a84728a`) | Open, Draft, not merged | Code head `af13a57...`: API, Database and Local staging push + PR all green. Latest docs-only head `ef610301...`: Database push run `51916445852` and API/Database/Local staging PR runs `51916450697`, `51916450724`, `51916450709` all successful. | Reproducible dependency lock still open; expand adversarial runtime coverage across all critical route families and roles; human review of permission semantics |

CI statements above apply only to the exact commit SHAs shown. For PR #197, the code validation remains tied to `af13a57...`; the current `ef610301...` head adds documentation only and has fresh successful workflow results recorded above. A later code commit requires fresh checks.

| CI branch-filter hardening | [#198](https://github.com/galleryabah-source/TSRFarm/pull/198) | `2d1908e03f3325dbbef745a61eb79e06a69334ee` | Open, Draft, not merged | API and Database checks successful on both push and pull_request events (exact head `2d1908e03f3325dbbef745f029b315583a84728a`) | Must be accepted into the `sync/**` target branch before PR #195 can inherit its corrected API PR-event filter; no merge performed |

## 3. Security work completed in PR #197

- Static route authorization inventory is aligned with registered handlers and the source-parity test checks the canonical permission contract.
- Parser handles statically enumerable permission branches and fails closed on unsupported dynamic expressions.
- Runtime hard-delete privileges are revoked from the application role by migration; a catalog-driven assertion now checks effective DELETE denial across all current application relations (`r/p/v/m/f`) under the actual runtime login. The assertion runs in Database CI and the disposable local staging rehearsal.
- API workflow PR filters now include GIS/sync target branches and Docker/staging path changes on PR #197; PR #198 carries the corresponding fix for the sync integration base used by PR #195.
- Plant Health integration coverage now exercises viewer denial without writes, field-worker creation, agronomist expert review, cross-tenant nested resource rejection, idempotent follow-up replay/conflict, closed-case restrictions, and rollback when audit insertion is deliberately failed.
- Exact-head CI for code commit `af13a57f90849db488b519f029b315583a84728a` is green on both push and pull_request events: API checks, Database checks, and Local staging rehearsal.

Static source parity and CI are necessary but not sufficient proof that every business authorization decision is correct. Continue runtime tests for all six tenant roles against critical permission families. Denied operations must leave domain rows, audit records, ledger entries, sync receipts and outbox state unchanged.

## 4. Architecture and domain slices already represented in the repository

- Tenant-scoped identity, membership, role/permission model, transaction-local tenant context, RLS and composite tenant foreign keys.
- Planting-cycle lifecycle, observations, measurement validation, media references and offline synchronization primitives.
- Versioned care templates, task assignment/completion evidence, treatment records and care outcome evaluations.
- Plant-health cases, assessments, execution links and append-only effectiveness follow-ups.
- Soil health samples and approved agronomic interpretation evidence.
- MapLibre plot boundary editing backed by PostGIS, revision history and mutation receipts.
- Boundary offline queue, conflict review and atomic replacement operation.
- Harvest quantity reconciliation, stock movement/sales traceability, input inventory and ledger-backed cycle profitability.
- Read-only Recovery Timeline, Recovery Intelligence and Agricultural Decision-Support evidence aggregation.
- Continuous Intelligence & Maintenance Engine (CIME) governance, leases, fenced outbox processing and worker tests.
- Curated crop encyclopedia records stored in PostgreSQL; the published catalog is designed to remain available without an AI provider.

These are code/CI-backed slices, not a claim that every product workflow has completed browser or field acceptance.

## 5. Cloudflare + Supabase deployment gate

The accepted target direction remains documented in ADR 0001. It is not yet a deployed environment.

Required evidence before staging or production:
1. Dedicated TSRFarm Supabase staging project; never reuse unrelated application projects.
2. Real Supabase Auth access-token issuer, audience and JWKS verification.
3. Migrations applied from an empty database using a migration identity separate from the least-privilege runtime role.
4. RLS and two-tenant isolation tests against the actual staging service configuration.
5. Private media upload/download authorization and tenant-boundary tests.
6. A supported Fastify API compute/connectivity proof for Cloudflare and Supabase PostgreSQL. Cloudflare edge routing alone does not host the Fastify API.
7. Web login, tenant selection, offline capture, retry, conflict, logout and session-expiry browser acceptance.
8. Backups, restore rehearsal, observability, rate limits, retention policy and incident runbooks.
9. Explicit owner approval for production provisioning, deployment and release.

No credentials, secrets, production DNS changes, project provisioning or production migrations are included in the current work.

## 6. Release blockers and next sequence

### P0 — Close security acceptance
- Add role/permission runtime probes for high-risk mutations and read surfaces.
- Verify foreign nested IDs are rejected consistently.
- Prove denied mutations do not create side effects.
- Test pooled connection tenant-context cleanup and cross-request isolation.
- Review every exception in the route authorization manifest with a human owner.

### P1 — Complete GIS and offline field UAT
- Select a basemap provider with a clear production usage/attribution policy.
- Validate boundary editing, revisions, conflict resolution and offline recovery in supported browsers/devices.
- Confirm accessible controls, error states and performance for large/multipart boundaries.

### P1 — Prove hosted architecture in staging
- Create only a dedicated staging environment after explicit provisioning approval.
- Validate Supabase Auth and PostgreSQL connectivity.
- Demonstrate a deployable API runtime; do not assume Cloudflare Workers can run the current Fastify service without a compatibility proof.

### P2 — Product and agronomy acceptance
- Complete real farmer/agronomist workflow review.
- Validate crop profiles, growth stages, metric units, care templates and plant-health language with qualified agronomy reviewers.
- Complete Android/mobile strategy and device testing; browser IndexedDB sync does not by itself constitute an Android release.

### P2 — Commercial and operational readiness
- Subscription/entitlement and usage metering.
- Tenant export/deletion lifecycle and privacy controls.
- Backup restore, observability, support and incident runbooks.
- Pilot baseline and measurable acceptance report.

## 7. Progress measurement

Progress is reported by workstream, not as a single misleading whole-product percentage. Percentages below are engineering estimates based on implementation and automated evidence; they are not production-readiness scores.

| Workstream | Estimated implementation progress | Qualification |
|---|---:|---|
| Core field operations and lifecycle | 82% | Strong API/database slices; end-user workflow acceptance remains |
| GIS + PostGIS | 90% | Core map/boundary slice and CI present; provider and visual UAT open |
| Offline sync, including boundaries | 90% | Queue, retry, conflict and E2E coverage; field-device acceptance open |
| Security + tenant isolation | 88% | Static parity and selected runtime tests green; broader adversarial coverage remains |
| Cloudflare/Supabase hosting | 25% | Target architecture recorded; hosted staging and API runtime proof not completed |
| Product release readiness | 45% | Many domain slices exist; pilot, agronomy review, mobile and operations gates remain |

Do not average these figures into a production-readiness percentage. Hosting, field UAT and operational gates are release-critical even when feature implementation is advanced.

## 8. Change-control boundary

- Keep PRs Draft until their acceptance evidence is reviewed.
- Do not merge to `main`, provision hosted infrastructure, change production DNS, apply production migrations or deploy without explicit owner approval.
- Preserve the canonical roadmap baseline. Record progress as dated evidence rather than silently rewriting phase commitments.
