# A14 — Follow-up Link Idempotency Concurrency Guard

**Status:** draft engineering gate.  
**Version:** `plant-analysis-a14-followup-link-idempotency-v1`

## Finding

The A7 follow-up link route already locks the canonical observation row before assigning it to an advisory. That protects one observation from being linked to multiple advisories. However, two requests can still reuse the same tenant-scoped `clientMutationId` against different observations: they lock different rows, both can miss the initial idempotency lookup, and the losing insert may surface a database unique-key error instead of a deterministic HTTP 409.

## Change

Before the first lookup, acquire a transaction-scoped PostgreSQL advisory lock keyed by the tenant and follow-up-link mutation ID:

`idempotency:followup-link:<tenant_id>:<client_mutation_id>`

The existing observation row lock, append-only follow-up link ledger and unique database constraint remain in place.

- Existing key + identical canonical payload: replay the original link.
- Existing key + different canonical payload: HTTP 409 `A7_IDEMPOTENCY_CONFLICT`.
- New key: continue canonical advisory/observation validation and atomic link creation.

The link namespace is distinct from the evaluation idempotency namespace.

## Acceptance

Using two independent PostgreSQL connections:

1. Create two valid post-advisory observations in the same tenant/cycle.
2. Submit concurrent follow-up link requests with the same tenant mutation key but different observation IDs/payloads.
3. Exactly one request returns HTTP 201; the other returns HTTP 409 `A7_IDEMPOTENCY_CONFLICT`.
4. No unique-key database error is exposed as HTTP 500.
5. Existing same-observation locking, cross-tenant checks and idempotent replay remain unchanged.

## Safety

No schema migration, mutable observation history, diagnosis confirmation, treatment execution, production migration, deployment or merge to main.
