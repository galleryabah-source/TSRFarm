# A17 — Immutable Verification Audit Ledger

**Status:** draft engineering gate.  
**Version:** `a17-verification-audit-v1`

## Objective

Persist an immutable record each time the canonical A14 verifier evaluates a follow-up evaluation. A14 remains the source of verification logic; A17 records the exact result returned at that point in time.

## API

- `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations/:evaluationId/verification-audits`
  - Body contains only `clientMutationId`.
  - Server re-runs A14 checks against canonical database records.
  - Client cannot submit or override verification status, check results, evidence hash, verifier version, sequence number or chain hash.
  - Idempotent replay returns the original immutable audit record.
- `GET` on the same path returns at most 50 audit events for the exact evaluation.

## Immutable record

Each event binds:
- Tenant, planting cycle, advisory, analysis run and evaluation IDs.
- Follow-up observation and evaluation revision number.
- Evidence schema and persisted evidence hash.
- Verifier version and canonical status/check array.
- Active tenant membership and verification timestamp.
- Idempotency UUID and request hash.
- Monotonic per-evaluation verification number.
- Previous audit hash and database-computed SHA-256 event hash.

## Database enforcement

Migration `0064_plant_analysis_verification_audit_ledger.sql`:
- Enables and forces RLS with tenant context policy.
- Adds validated evaluation and verifier-membership foreign keys.
- Uses transaction advisory locks to serialize audit events per evaluation.
- Derives sequence and previous hash from the latest committed event.
- Computes the hash inside a database trigger; client-supplied chain fields are ignored.
- Rejects UPDATE and DELETE; runtime has SELECT/INSERT only; no TRUNCATE or trigger privileges.
- Restricts the hash helper EXECUTE grant to `app_runtime`.

## Safety and semantics

- A17 does not change A7/A9 source evidence or rewrite old audit events.
- A later re-verification creates a new sequence; historical outcomes remain available.
- `verified` means the A14 checks passed at the recorded time; it is not a claim of agronomic correctness.
- Legacy and unsupported schemas retain explicit non-verified states.
- No automatic repair, diagnosis activation, treatment instruction or causal efficacy inference.

## Acceptance gates

- API integration: initial verification, idempotent replay, sequential hash chain, bounded history, wrong-cycle/idempotency conflict.
- Database smoke: table existence, FORCE RLS, tenant policy, validated FKs, append-only trigger, runtime SELECT/INSERT-only and helper ACL.
- Migration parity: API CI, Database CI and disposable staging apply the exact same ordered migration list.
- Exact-head API, PostgreSQL integration, Browser E2E, Web Application Checks, database/RLS and disposable staging rehearsal must pass.
