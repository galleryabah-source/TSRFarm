# A12 — A8 Revision Concurrency Guard

**Status:** draft engineering gate.  
**Version:** `plant-analysis-a12-revision-concurrency-v1`

## Finding addressed

The A8 database trigger already serialized inserts using a transaction-scoped PostgreSQL advisory lock. The API, however, read the latest revision before the trigger acquired that lock. Under concurrent correction requests, two requests could both observe the same latest revision; the database would reject one insert, but the route-level caller could receive a generic tenant request failure instead of a deterministic lifecycle conflict.

## Change

The A7 evaluation route now acquires the same transaction-scoped advisory lock used by the database revision trigger **before** reading the latest revision. The database trigger remains the final integrity authority and independently rechecks consecutive revision number and exact supersession target.

Lock identity is scoped to:
`tenant_id : advisory_id : followup_observation_id`.

This keeps unrelated tenants, advisories and follow-up observations independent.

## Acceptance

Using two independent PostgreSQL connections:
- Two simultaneous requests attempt to supersede the same latest revision.
- Exactly one request appends the next revision and returns HTTP 201.
- The competing stale request sees the newly committed latest revision and returns HTTP 409 `A8_REVISION_CHAIN_CONFLICT`.
- Revision history remains contiguous; no duplicate revision number or broken supersession link is created.
- Evidence hash and evidence schema version remain unchanged across revisions unless a new follow-up observation is linked.

## Safety

No mutable update/delete is introduced. The lock is transaction-scoped and released automatically on commit/rollback. Database append-only guards remain enabled. No production migration, deployment, merge or diagnosis/treatment activation is included.
