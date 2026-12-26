# TSRFARM — Security Authorization Verification Checkpoint

**Date:** 2026-12-26  
**Branch:** `security/runtime-delete-privilege-hardening`  
**Pull request:** [#197](https://github.com/galleryabah-source/TSRFarm/pull/197)  
**Verified head:** `24a73518824c4cda6a9357e1cafbadc90bbee8de`  
**Status:** CI green for this exact head; authorization audit remains OPEN.

## Exact-head CI evidence

| Workflow | Run ID | Result |
|---|---:|---|
| API checks — PR | 51880296463 | success |
| Database checks — PR | 51880296471 | success |
| Local staging rehearsal — PR | 51880296512 | success |
| Database checks — push | 51880292140 | success |

API jobs: `api-postgres-integration`, `browser-sync-e2e`, and `api-build-and-test` all succeeded.

Database jobs: `postgis-capability-smoke` and `postgres-migration-and-rls` both succeeded.

Staging job: `disposable-postgres-rehearsal` succeeded.

## What this checkpoint establishes

- Migration `0055_revoke_runtime_hard_delete.sql` and runtime security checks passed the current database CI and disposable PostgreSQL rehearsal.
- The route authorization source-parity test passed after correcting manifest rows 84 and 89 to match the actual device-assignment and bootstrap-completion handlers.
- The API integration suite and browser sync E2E passed on the same PR head.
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
