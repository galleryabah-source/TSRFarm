# TSRFARM — Exact-head CI validation addendum

**Validated functional/documentation head:** `9809c7e7332cd9fd0cec8886c6758a37af0c9b48`  
**Validation date:** 2026-12-21  
**Pull request:** [#29 — Tenant Authorization and RLS Hardening](https://github.com/galleryabah-source/TSRFarm/pull/29)

## Results

All three required GitHub Actions workflows completed successfully for the exact head above:

- **API checks** — run [50707141501](https://github.com/galleryabah-source/TSRFarm/actions/runs/50707141501): API TypeScript build and unit tests PASS; PostgreSQL API integration PASS; browser sync E2E PASS.
- **Database checks** — run [50707141507](https://github.com/galleryabah-source/TSRFarm/actions/runs/50707141507): migrations from an empty database, forced-RLS coverage, runtime ACL/login, identity and sync schema checks, encyclopedia catalog guards, and schema isolation PASS.
- **Local staging rehearsal** — run [50707141509](https://github.com/galleryabah-source/TSRFarm/actions/runs/50707141509): disposable PostgreSQL staging rehearsal PASS.

The API workflow required individual job reruns after earlier cancellation. The final attempt completed all three API jobs successfully. The result is therefore PASS for this exact head, not a claim based on an earlier functional commit.

## Scope and limits

This evidence is limited to GitHub Actions and disposable PostgreSQL environments. It does **not** certify a live target/production database, prove exhaustive route × role × method × object authorization, or close all denied-write side-effect cases.

Open gates remain:
1. Complete route/object authorization matrix, including nested parent mismatches and all relevant role combinations.
2. Uniform device negative matrix for wrong tenant/device, revoked or rotated credentials, and membership mismatch.
3. Target-environment runtime ACL certification through a separately approved gate.
4. CIME worker execution protocol, lease ownership/fencing, heartbeat, retries, dead-letter handling, and transactional outbox/consumer idempotency.
5. Farm-level assignment semantics remain a product-owner decision; current authorization is tenant-wide.

## Governance

PR #29 remains Draft/Open and targets `feature/phase-6-1-19b-bootstrap-invalidation`. No merge to `main`, production deployment, production migration, or production database mutation was performed or authorized by this validation.
