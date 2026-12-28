# A9 — Evaluation Evidence Provenance and Replay Integrity

**Status:** draft implementation contract; no production activation.  
**Version:** `plant-analysis-a9-evidence-provenance-v1`

## Purpose
A9 makes every new A7/A8 follow-up evaluation independently traceable to the exact canonical baseline and follow-up observation times and the metric comparison projection used when the agronomist recorded the evaluation.

## Evidence binding
Each new evaluation stores:
- Baseline observation ID and its exact canonical `observed_at`.
- Follow-up observation ID and its exact canonical `observed_at`.
- The comparison schema version.
- Canonical metric comparison records, including metric IDs, source metric record IDs, values, units, comparison status and neutral `observe_only` interpretation.
- A SHA-256 evidence fingerprint over the schema version, baseline/follow-up IDs and ISO timestamps, and deterministically ordered comparison records.

The fingerprint is an integrity identifier for the stored evidence projection; it is not a signature, scientific validation, or proof that the observations are accurate. It does not replace row-level RLS, foreign keys, or audit history.

## Database enforcement
- Migration 0061 backfills exact timestamps from canonical observations for existing evaluations without rewriting their evaluation content.
- Existing records are labeled `a7-legacy-v1` and do not claim an A9 fingerprint.
- New records must use `a9-evidence-provenance-v1` and provide a 64-character lowercase SHA-256 fingerprint.
- A trigger independently checks that the supplied baseline/follow-up timestamps exactly match the canonical observation rows.
- The existing append-only revision guard, tenant RLS and SELECT/INSERT-only runtime grants remain in force.

## API and replay
- API derives timestamps and metric values from PostgreSQL; clients cannot supply them.
- API computes the fingerprint from a stable, canonicalized evidence document.
- POST response, idempotent replay and GET history expose the evidence schema version, hash and exact timestamps.
- A correction creates a new immutable evaluation revision with a new fingerprint; earlier revisions remain intact.
- Missing/incompatible metric evidence remains explicit and is never imputed.

## Acceptance
1. Existing A7/A8 evaluations are backfilled with canonical observation timestamps and marked legacy.
2. New evaluation stores both timestamps and an A9 fingerprint.
3. Replayed mutation returns the same evidence fingerprint.
4. Database rejects timestamps that differ from canonical observations.
5. Cross-tenant/cycle references remain blocked by existing constraints and RLS.
6. Exact-head API build/unit, PostgreSQL integration, Browser E2E, Web Application Checks, database/RLS and disposable staging rehearsal pass.

## Non-goals
No digital signature, treatment efficacy claim, diagnosis confirmation, autonomous agronomic decision, treatment dosage, task execution, procurement or IoT actuation.
