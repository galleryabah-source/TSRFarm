# CIME Implementation Evidence — 2026-12-29

## Purpose

This is a dated evidence snapshot. It does not replace or rewrite the canonical product blueprint or roadmap, and it does not authorize production changes.

## Verified implementation

| Capability | Evidence | Status |
|---|---|---|
| Durable maintenance outbox schema | `database/migrations/0023_cime_lease_metadata_and_transactional_outbox.sql` | Implemented |
| Outbox claim with `FOR UPDATE SKIP LOCKED` | `database/migrations/0049_cime_outbox_dispatcher_fenced.sql` | Implemented |
| Lease owner and generation fencing | Migration 0049; `database/tests/cime_outbox_dispatcher_smoke.sql` | Implemented and CI-tested |
| ACK and retry/dead-letter functions | Migration 0049; dispatcher smoke test | Implemented and CI-tested |
| Actual LOGIN identity and concurrent claim test | `scripts/staging/test-cime-outbox-login-concurrency.sh` | Implemented and CI-tested |
| Care-task transactional producer | Migration `0056_cime_care_task_completion_producer.sql`; `apps/api/src/routes/operations.ts`; `database/tests/runtime_security_smoke.sql` | Implemented; branch-head CI passed database, staging, API build/test and PostgreSQL integration gates at commit `44cce88c59c017d7a2f297af5072c00852c32855` |
| Database privilege boundary | Monitor worker has dispatcher function EXECUTE, no direct outbox SELECT/UPDATE; API runtime has producer EXECUTE only | CI-tested |

CI evidence for earlier branch head `7c013e1597325e757944fd97fb982ac7690582ce`:
- Web Application Checks: success.
- Database checks: success.
- API checks: success, including API/PostgreSQL integration, browser sync E2E, API build/unit, and container image build.
- Local staging rehearsal: success.

## Open implementation gaps

1. **Worker runtime is not evidenced.** The repository tree inspected for this review contains SQL claim/ack/fail functions and staging tests, but no concrete application service that polls, dispatches, acknowledges, and shuts down the outbox worker.
2. **Consumer idempotency is not evidenced.** The outbox schema has a unique idempotency key, but that alone does not prove a downstream consumer safely deduplicates side effects after redelivery.
3. **Documentation reconciliation remains open.** `docs/CONTINUOUS_MAINTENANCE_STRATEGY.md` still characterizes CIME as design-only. Reconcile it against the implemented database protocol and producer in a dedicated review without rewriting the canonical product baseline.

## Required acceptance evidence

Before CIME is described as end-to-end operational, implement and test:

- Rollback proof: if either business write or outbox insert fails, neither persists.
- A worker service with a dedicated least-privilege LOGIN principal inheriting only the intended capability role.
- Lease renewal/expiry handling, bounded retry, graceful shutdown, and stale-worker fencing at runtime.
- Consumer idempotency with duplicate-delivery tests and side-effect invariance across crash/retry windows.
- End-to-end integration tests from business command through outbox delivery to consumer receipt.

## Scope and safety

This snapshot records implementation evidence; it does not add a worker, database credential, production configuration, deployment, or external side effect. Production database and deployment actions remain approval-gated.
