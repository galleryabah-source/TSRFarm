# A11 — Plant Analysis Runtime Integrity & Security Audit

**Status:** draft engineering gate.  
**Version:** `plant-analysis-a11-runtime-integrity-v1`

## Objective

Exercise the live API boundary for the immutable A1–A9 plant-analysis lifecycle. A10 checks schema-level integrity; A11 checks runtime route binding, tenant/cycle/run consistency, idempotency and history disclosure.

## Adversarial acceptance matrix

| Attack / invariant | Expected result |
|---|---|
| Alpha tenant token + wrong planting cycle + Alpha advisory/run IDs | 404; no link/evaluation mutation |
| Correct cycle + wrong analysis run + advisory ID | 404; no resource disclosure |
| Alpha tenant path + Beta cycle ID | 404 or empty scoped history; no Beta data |
| Follow-up candidate lookup with wrong cycle | 404 |
| Reuse A7 clientMutationId with changed context payload | 409 `A7_IDEMPOTENCY_CONFLICT` |
| Reuse A7 evaluation clientMutationId with changed evaluation payload | 409 `A7_IDEMPOTENCY_CONFLICT` |
| Replay same mutation and same canonical payload | Existing immutable record returned; no duplicate |
| Follow-up observation predates advisory or baseline | 409; no link/evaluation |
| Follow-up evaluation baseline absent from immutable A1 snapshot | 422; no evaluation |
| Non-agronomist submits evaluation | 403; no evaluation |
| Stale A8 supersession target | 409; no revision |
| Evaluation history under a mismatched cycle | Empty scoped result; no cross-cycle records |

## Runtime transaction requirements

- Every route resolves tenant membership and permission through the canonical tenant context.
- Resource queries bind tenant, cycle, run and advisory identifiers together; never trust a path identifier independently.
- Mutations run inside the tenant transaction; the DB remains the final authority through composite foreign keys, RLS and append-only triggers.
- Idempotency keys are tenant-scoped and bound to canonical request hashes.
- A8 revision serialization is enforced by the database advisory transaction lock and consecutive-revision guard.
- A1 snapshot membership and canonical observation timestamps are revalidated before A7 evaluation.
- Evidence fingerprints remain descriptive provenance, not causal treatment-effect evidence.

## Scope

A11 adds adversarial integration coverage to the existing PostgreSQL-backed cultivation integration suite. It does not add a new production endpoint or schema migration. CI must run the exact PR head against disposable PostgreSQL.

## Release gates

1. API build/unit and PostgreSQL integration pass.
2. Browser sync E2E passes.
3. Database migration/RLS and disposable staging rehearsal pass.
4. Exact tested head matches PR head.
5. No merge, production deployment, migration, diagnosis activation, treatment automation or IoT actuation without explicit approval.
