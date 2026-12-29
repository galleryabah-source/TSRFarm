# TSRFARM — Route Acceptance Evidence Reconciliation

- **Date:** 2026-12-29
- **Repository:** `galleryabah-source/TSRFarm`
- **Evidence branch:** `security/runtime-delete-privilege-hardening`
- **Reviewed PR:** [#197](https://github.com/galleryabah-source/TSRFarm/pull/197)
- **Reviewed code head:** `419be65e74eaba86898892ef5014da61e79efb00`
- **Decision:** Route-runtime evidence ledger reconciled; overall security sign-off remains OPEN.

## 1. Corrected route-runtime ledger

The current `docs/ROUTE_RUNTIME_TEST_MATRIX_2026-12-26.json` contains 91 route entries for the 91-route authorization manifest.

A programmatic structural check of the committed JSON on the reviewed branch found:

- Manifest route count: 91.
- Matrix entries: 91.
- Entries marked `route_runtime_accepted`: 91.
- Entries missing `runtime_acceptance` evidence: 0.
- Every accepted entry includes a named integration test, exact code-head SHA, CI run ID, CI job and route-specific assertions.

Therefore the current matrix supports **91/91 route-runtime evidence entries**, not the older 40 accepted / 1 handler-contract / 50 candidate-only snapshot repeated in earlier implementation-status prose.

This reconciliation does not rewrite historical evidence records or imply that every route was tested on the current PR head. Each matrix entry retains the exact code head and CI run on which its route-specific evidence was established.

## 2. Exact-head CI for current PR #197 head

The current PR #197 head is `419be65e74eaba86898892ef5014da61e79efb00`.

The following GitHub Actions runs were retrieved for that exact head:

| Workflow | Run ID | Jobs | Result |
|---|---:|---|---|
| API checks | 52226205129 | api-build-and-test; api-postgres-integration; browser-sync-e2e; container-image-build | PASS |
| Database checks | 52226205114 | postgres-migration-and-rls; postgis-capability-smoke | PASS |
| Local staging rehearsal | 52226205073 | disposable-postgres-rehearsal | PASS |

All listed jobs completed successfully.

## 3. Runtime hard-delete regression check already present

The reviewed branch's `database/tests/runtime_security_smoke.sql` already contains the schema-wide catalog-driven `$runtime_no_hard_delete$` assertion at the end of the file.

It iterates relations in schema `tsrfarm` with relkinds `r`, `p`, `v`, `m` and `f`, and rejects effective DELETE privilege for `current_user`. The test is executed by the Database workflow using the actual `app_runtime_ci` login.

Do not add a duplicate assertion. Future changes should preserve this existing guard and confirm that it remains after all migrations in both CI and local staging rehearsal.

## 4. Why overall security sign-off remains OPEN

Route-runtime evidence completion is not equivalent to final authorization sign-off. The source audit and governance issue still require:

1. Human review of the manifest's effective permission semantics against the intended product/business policy.
2. Confirmation that every additional guard is appropriate, including conditional permission, role, device-credential and owner-only behavior.
3. Review of denied-write side-effect coverage across domain records, audit, ledger, sync receipts, outbox and media effects; route evidence does not automatically prove every subsystem for every route.
4. Staging acceptance with the intended production OIDC issuer, audience, JWKS, database runtime login and storage policy.
5. Revalidation of exact-head CI after any subsequent code change.

Issue [#126](https://github.com/galleryabah-source/TSRFarm/issues/126) remains the governance record for these acceptance criteria.

## 5. Release boundary

- PR #197 remains Draft and unmerged.
- No production migration was applied.
- No production deployment was performed.
- No DNS, Cloudflare, Storage or production identity configuration was changed.
- No production security sign-off is granted by this reconciliation.

**Conclusion:** record route-runtime evidence as 91/91 accepted, preserve the overall security status as OPEN, and continue the remaining human policy review and production-like staging acceptance independently.
