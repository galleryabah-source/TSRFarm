# A13 — Database-Enforced Evidence Hash Integrity

**Status:** draft engineering gate.  
**Version:** `plant-analysis-a13-evidence-hash-v1`

## Objective

Make PostgreSQL—not the API process—the final authority for A9 follow-up evidence provenance. A SHA-256-shaped string is not sufficient: the database must independently reconstruct the evidence comparison document from canonical observations and metric records, then verify the submitted digest.

## Canonical payload

The payload is bound to:
- A9 schema version.
- Baseline observation ID and exact UTC timestamp with microsecond precision.
- Follow-up observation ID and exact UTC timestamp with microsecond precision.
- Canonically ordered metric comparisons reconstructed from `observation_metrics` and `crop_metrics`.

The database uses PostgreSQL `jsonb` canonical representation and pgcrypto SHA-256. API and database use the same database functions, so the fingerprint is reproducible and independent of JavaScript object ordering or locale.

## Enforcement

- BEFORE INSERT trigger recomputes metric comparisons and rejects any mismatch.
- The same trigger recomputes SHA-256 and rejects a forged or stale fingerprint.
- Observation rows are locked before evidence assembly.
- Once an evaluation exists, metric rows and baseline/follow-up observation timestamps used by that evaluation cannot be changed.
- Helper functions are executable by `app_runtime` only; trigger functions are not publicly executable.
- Existing evaluation, revision, tenant RLS and append-only protections remain in force.

## Tests

- Direct database insert with a forged 64-character hash must fail with SQLSTATE `23514`.
- Updating a metric row referenced by an evaluation must fail with SQLSTATE `55000`.
- Updating a referenced observation timestamp must fail with SQLSTATE `55000`.
- Runtime helper ACLs and all integrity triggers are checked by the database smoke test.
- API PostgreSQL integration, database migration/RLS and disposable PostgreSQL rehearsal must pass on the exact PR head.

## Boundaries

A13 verifies evidence integrity and observed changes only. It does not infer causal treatment efficacy, rank treatments, activate diagnosis, or automate agricultural actions. No production migration, deployment or merge is included.
