# A15 — Route-Bound Follow-up Link Idempotency

**Status:** draft engineering gate.  
**Version:** `plant-analysis-a15-path-bound-idempotency-v1`

## Finding

A14 serializes tenant-scoped follow-up-link mutation keys and compares canonical request hashes. The replay lookup occurred before verifying that the requested advisory belonged to the path's tenant, cycle and analysis run. Because the original hash covered the advisory and observation IDs but not the full route identity, an identical request could replay through a different cycle/run path before the route binding was checked.

This is an integrity defect even though the tenant-scoped mutation key is correctly serialized.

## Change

- Include tenant, cycle, run and advisory identity in the canonical follow-up-link request hash.
- After acquiring the tenant-scoped mutation-key advisory lock, verify the advisory belongs to the exact tenant/cycle/run/advisory path before looking up a prior idempotency record.
- Keep the existing observation row lock, append-only link ledger, unique constraints and A14 advisory-lock namespace.
- A valid exact-path replay returns the original link.
- A changed payload or different valid route identity reusing the same tenant mutation key returns HTTP 409.
- A wrong cycle/run/advisory path returns 404 before replay lookup.

## Acceptance

Using PostgreSQL-backed API integration:

1. Create one valid follow-up link and replay it with the exact same path and payload; return 201 then 200 with the same immutable link ID.
2. Reuse the same key and body through a different cycle path; return 404, not a replay.
3. Reuse the same key and body through a different run path; return 404, not a replay.
4. Reuse the same key with changed payload on the exact path; return HTTP 409 `A7_IDEMPOTENCY_CONFLICT`.
5. Preserve A14 two-connection changed-payload conflict and identical-request replay tests.
6. No duplicate link, observation reassignment, mutable ledger update/delete or database unique-key 500.

## Safety

No schema migration. No production data repair, deployment, diagnosis confirmation, treatment execution or merge to `main`. The change only tightens route binding and idempotent replay behavior.
