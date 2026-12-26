# TSRFARM — Security Authorization Verification Checkpoint

**Date:** 2026-12-26  
**Branch:** `security/runtime-delete-privilege-hardening`  
**Pull request:** [#197](https://github.com/galleryabah-source/TSRFarm/pull/197)  
**Verified head:** `af13a57f90849db488b519f029b315583a84728a`  
**Status:** CI green for this exact head; authorization audit remains OPEN.

## Exact-head CI evidence

| Workflow | Run ID | Result |
|---|---:|---|
| API checks — PR | 51916205135 | success |
| Database checks — PR | 51916205112 | success |
| Local staging rehearsal — PR | 51916205161 | success |
| API checks — push | 51916199435 | success |
| Database checks — push | 51916199421 | success |

API jobs: `api-postgres-integration`, `browser-sync-e2e`, and `api-build-and-test` all succeeded.

Database jobs: `postgis-capability-smoke` and `postgres-migration-and-rls` both succeeded.

Staging job: `disposable-postgres-rehearsal` succeeded.

## What this checkpoint establishes

- Migration `0055_revoke_runtime_hard_delete.sql` and runtime security checks passed the current database CI and disposable PostgreSQL rehearsal.
- The runtime security smoke now iterates every current `tsrfarm` relation of kind `r/p/v/m/f` and rejects effective `DELETE` privilege for the actual `app_runtime_ci` login.
- The schema-wide DELETE assertion passed both Database CI and disposable local staging rehearsal on the exact code head.
- API workflow PR filters on this branch now cover `gis/**`, `sync/**`, `Dockerfile`, `.dockerignore`, and database/staging script changes.
- The route authorization source-parity test passed after correcting manifest rows 84 and 89 to match the actual device-assignment and bootstrap-completion handlers.
- The API integration suite and browser sync E2E passed on the same PR head.
- Exact-head push and pull_request workflows are green for code head `af13a57f90849db488b519f029b315583a84728a`.
- The Docker image still uses an unlocked dependency installation; reproducible lockfile-based installation remains an open release-quality finding.
- PR #197 remains Draft and unmerged. No production migration or deployment was performed.

## Remaining acceptance work — not waived by green CI

1. Expand source analysis beyond the current base `withTenantContext` permission check. The current test confirms that the manifest base permission is present, but does not prove that every additional permission and role predicate is fully represented.
2. Validate owner/admin, agronomist, assignee, and other role guards against explicit manifest fields rather than descriptive free text alone.
3. Distinguish device credential, enrollment, bootstrap-session ownership, and tenant membership requirements as independently testable controls.
4. Add or link adversarial denial tests proving rejected mutations leave no domain, audit, ledger, sync receipt, or outbox side effects.
5. Expand nested parent/child cross-tenant identifier tests across high-risk mutation families.
6. Complete browser visual UAT for MapLibre and offline boundary conflict/reconnect flows; separately choose and validate a production basemap provider.
7. Obtain review/approval before merging any draft PR or applying production migrations.

## Decision

This is an exact-head CI verification checkpoint, not a security sign-off and not a production-readiness declaration. Keep PR #197 Draft until the remaining authorization acceptance criteria are evidenced.
