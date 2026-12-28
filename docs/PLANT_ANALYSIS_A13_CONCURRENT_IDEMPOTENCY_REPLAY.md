# A13 — Concurrent Evaluation Idempotency Replay

**Status:** draft engineering gate.  
**Version:** `plant-analysis-a13-concurrent-idempotency-v1`

## Finding

A12 serializes revision creation by tenant/advisory/follow-up identity. The route also performs an idempotency lookup before acquiring that lock. Two identical requests can both miss the initial lookup; after the first commits, the second sees a newer revision and may return a stale-revision conflict instead of replaying the immutable result.

This violates the expected idempotency contract for retrying clients even though the database revision chain remains intact.

## Change

Before the first idempotency lookup, the API acquires a transaction-scoped advisory lock keyed by `(tenant_id, client_mutation_id)`. This serializes reuse of a key even across different advisory/follow-up pairs. The A8 per-pair revision lock is then acquired before reading the latest revision, followed by a second idempotency lookup as a defensive serialization check.

- Existing key + identical canonical request hash: return the original immutable evaluation with `replayed=true`.
- Existing key + different request hash: return HTTP 409 `A7_IDEMPOTENCY_CONFLICT`, including when a caller races the same tenant key across different resource pairs.
- No existing key: continue the A8 latest-revision/supersession validation and append path.

The initial pre-lock lookup remains as a fast path. The post-lock lookup is the serialization boundary for concurrent retries.

## Acceptance

Using two independent PostgreSQL connections and the same follow-up revision pair:

1. Submit two simultaneous requests with the same `clientMutationId` and identical payload.
2. Exactly one request creates the immutable revision and returns HTTP 201.
3. The competing request returns HTTP 200 with `replayed=true` and the exact same evaluation ID, revision number, evidence hash and provenance.
4. Evaluation history contains one new revision only.
5. Concurrent reuse of the same tenant mutation key across two different follow-up pairs produces one HTTP 201 and one HTTP 409 `A7_IDEMPOTENCY_CONFLICT`.
6. Existing A12 distinct-key race remains unchanged: one append succeeds and the stale competing correction returns HTTP 409.
7. Reusing the same mutation key with a different canonical payload returns HTTP 409.

## Safety

No schema migration, mutable ledger update/delete, diagnosis confirmation, treatment execution, production deployment or merge to main. The database append-only and consecutive-revision trigger remains the final integrity authority.
