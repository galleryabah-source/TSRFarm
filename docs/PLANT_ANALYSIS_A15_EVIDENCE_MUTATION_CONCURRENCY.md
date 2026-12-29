# A15 — Evidence Mutation Concurrency Fence

**Status:** draft engineering gate.  
**Version:** `plant-analysis-a15-evidence-concurrency-v1`

## Threat addressed

A13 makes metric evidence immutable after an evaluation is visible. Without a shared lock protocol, a metric mutation and evaluation insert could race: each transaction might check before the other commits.

## Lock protocol

- Evaluation creation locks its baseline and follow-up observation parent rows in stable UUID order before reading metric evidence.
- Metric INSERT locks the referenced observation parent row before checking for an existing evaluation.
- Metric DELETE locks the old observation parent row before checking for an existing evaluation.
- Metric UPDATE locks both old and new observation parent rows in deterministic tenant/observation order before checking both source and destination.
- The existing append-only guard remains the final rejection boundary after the lock is acquired.

This makes evaluation creation and metric mutation serialize on the same canonical observation rows. If evaluation creation wins, the waiting metric write sees the committed evaluation and fails with SQLSTATE `55000`. If the metric write wins, evaluation creation reads the committed metric state and hashes that state.

## Verification

- Migration `0063` replaces the existing metric immutability trigger function; it adds no new runtime function or permission.
- Database smoke test verifies the trigger's deterministic parent-row locking contract.
- PostgreSQL integration test holds the observation parent lock, starts a concurrent metric update, observes the lock wait, commits the evaluation-side transaction and asserts the writer is rejected.
- API build/unit, PostgreSQL integration, route inventory, database migration/RLS and disposable PostgreSQL staging rehearsal are required.

## Safety

No new write API, no automatic mutation or repair, no diagnosis, no treatment efficacy inference, and no production migration/deployment. This migration is additive and remains isolated in a draft PR pending exact-head CI and owner approval.
