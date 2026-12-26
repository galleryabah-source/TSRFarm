# TSRFARM — Security Authorization Verification Checkpoint

**Date:** 2026-12-26  
**Branch:** `security/runtime-delete-privilege-hardening`  
**Pull request:** [#197](https://github.com/galleryabah-source/TSRFarm/pull/197)  
**Verified head:** `992c39f9750a09b12ef337e3a64bc260a23be66d`  
**Status:** All reported required CI checks are green on this exact head; runtime authorization acceptance remains OPEN.

## Exact-head CI evidence

The following check-runs were read from the GitHub Checks API for the exact head SHA above:

| Check | Result |
|---|---|
| API build and test | success |
| API PostgreSQL integration | success |
| Browser sync E2E | success |
| Disposable PostgreSQL rehearsal | success |
| PostgreSQL migration and RLS | success |
| PostGIS capability smoke | success |

The exact-head response also contained successful duplicate push/PR checks for PostgreSQL migration/RLS and PostGIS capability smoke. No failing or in-progress check-runs were present in the retrieved response.

## What this establishes

- Migration `0055_revoke_runtime_hard_delete.sql` and its runtime privilege assertions pass the current database checks and disposable PostgreSQL rehearsal.
- The route authorization source-parity test passes on this head.
- API integration, browser sync E2E, PostGIS smoke and migration/RLS checks pass on this head.
- PR #197 remains Draft and unmerged. No production migration or deployment was performed.

## Remaining acceptance work — not waived by green CI

1. Expand role/permission runtime probes across every critical permission family and every route where role-specific behavior changes the result.
2. Expand guessed foreign-ID and mismatched nested parent/child tests across high-risk writes, including media, soil results, costing evidence, Plant Health and bootstrap sessions.
3. For denied mutation families, prove domain rows, audit success events, ledger entries, sync receipts and outbox effects remain unchanged where applicable.
4. Verify pooled PostgreSQL tenant context cannot leak between sequential or concurrent requests.
5. Keep the manifest parser/source analyzer conservative: unknown policy forms or unrecognized permission expressions must fail CI rather than be silently ignored.
6. Complete human review of manifest semantics and retain the production security gate until staging evidence and review sign-off exist.
7. Complete browser visual UAT for MapLibre and offline boundary conflict/reconnect flows; separately choose and validate a production basemap provider.

## Decision

This is an exact-head CI verification checkpoint, not a security sign-off and not a production-readiness declaration. Keep PR #197 Draft until the remaining authorization acceptance criteria are evidenced. Do not merge to `main`, apply production migrations, or deploy production from this checkpoint.
