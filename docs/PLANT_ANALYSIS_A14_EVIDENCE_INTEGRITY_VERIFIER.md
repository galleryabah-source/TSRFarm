# A14 — Evidence Integrity Verification Engine

**Status:** draft engineering gate.  
**Version:** `plant-analysis-a14-integrity-verifier-v1`

## Objective

Provide a tenant-scoped, read-only verification operation that rechecks a stored plant-analysis follow-up evaluation against its canonical source records. A13 prevents forged fingerprints and freezes source metric/time evidence; A14 makes integrity independently inspectable after persistence.

## Endpoint

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations/:evaluationId/integrity`

Requires `plant_health:read`. The API resolves all records inside the authenticated tenant context and returns 404 for an evaluation outside the requested tenant/cycle/advisory/run scope.

## Verification checks

- Baseline and follow-up observation still resolve within the evaluation's tenant and cycle.
- Follow-up link points to the same follow-up observation, advisory and cycle.
- Advisory points to the same analysis run.
- Baseline observation ID exists in the immutable A1 evidence snapshot used by the run.
- Stored baseline/follow-up timestamps equal current canonical observation timestamps.
- Follow-up chronology is later than baseline.
- Metric comparison JSON is independently reconstructed from canonical observation metric records and compared to the stored payload.
- SHA-256 is independently recomputed from schema version, observation IDs, canonical timestamps and reconstructed metric payload.

## Result states

- `verified`: every applicable check passes.
- `integrity_mismatch`: at least one canonical relationship, timestamp, metric payload or digest check fails.
- `incomplete_provenance`: a required source cannot be resolved or recomputation is unavailable.
- `legacy_unverifiable`: pre-A9 legacy records have no hash; retained as legacy, never falsely labelled corrupt.
- `unsupported_schema`: record uses an unrecognized evidence schema version.

Each result includes stable check codes and pass/fail/unknown/not-applicable status. No private media paths or unrelated tenant records are returned.

## Safety boundaries

- Read-only; no automatic repair, mutation, deletion or rewriting of historical evidence.
- No diagnosis, causal treatment-efficacy inference, recommendation or care-task creation.
- RLS and tenant context remain authoritative.
- Verification is an inspection at request time, not a guarantee against privileged database-owner tampering. Database backups, audit logs and operational controls remain necessary.

## Acceptance

API PostgreSQL integration must prove a valid evaluation verifies, tenant/cycle scope is enforced, and unsupported/legacy states are explicit. Exact-head API build/unit, PostgreSQL integration, browser E2E, migration/RLS and disposable PostgreSQL rehearsal are required before the PR can be accepted.
