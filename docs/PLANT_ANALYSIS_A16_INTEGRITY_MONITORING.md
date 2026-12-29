# A16 — Plant Analysis Evidence Integrity Monitoring

**Status:** draft engineering gate.  
**Version:** `plant-analysis-a16-integrity-monitor-v1`

## Objective

Provide a tenant-level operational view of persisted plant-analysis follow-up evaluations and make their integrity verification discoverable. A16 is an index and presentation layer; A14 remains the authoritative verifier.

## API index

`GET /api/v1/tenants/:tenantId/plant-analysis/integrity-monitoring?limit=25`

- Requires authenticated active tenant membership and `plant_health:read`.
- Returns at most 50 recent evaluation index rows from the active tenant.
- Includes cycle and crop labels, evaluation/advisory/run identifiers, outcome, human summary, timestamp, revision, evidence schema and stored digest.
- Does not return metric payloads, private media paths, or a derived integrity status.
- Uses `Cache-Control: no-store`.
- Unchecked rows are explicitly presented as not yet verified, never as healthy or corrupt.

## Web monitoring panel

The selected tenant workspace displays the latest 25 evaluations with:
- Total indexed, checked, verified and attention-required counters.
- Per-evaluation on-demand verification through the exact A14 route.
- Individual check codes and pass/fail/unknown/not-applicable outcomes.
- Explicit legacy and unsupported-schema labels.
- Manual refresh and re-verification; no background polling or hidden repeated requests.

## Status semantics

Only the A14 response may set an integrity status. The dashboard does not infer status from the presence of a hash or from an evaluation's age. A verified result is time-stamped and can be rechecked after a later refresh.

## Safety and privacy

- Tenant filter is derived from `actor.tenantId`, never from a client-supplied tenant selector.
- Read-only; no repair, deletion, diagnosis, treatment recommendation or causal efficacy inference.
- Index is bounded and no-store.
- No automatic verification fan-out: each verification is an explicit user action.
- No database migration or additional grants.

## Acceptance

- Route inventory and authorization matrix updated.
- PostgreSQL integration test verifies the current tenant's evaluation appears and the response is no-store.
- Exact-head API build/unit, PostgreSQL integration, Browser sync E2E, database migration/RLS and disposable PostgreSQL staging rehearsal required.
