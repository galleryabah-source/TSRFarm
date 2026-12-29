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
| Database privilege boundary | Worker capability has function EXECUTE, no direct outbox SELECT/UPDATE | CI-tested |

CI evidence for branch head `7c013e1597325e757944fd97fb982ac7690582ce`:
- Web Application Checks: success.
- Database checks: success.
- API checks: success, including API/PostgreSQL integration, browser sync E2E, API build/unit, and container image build.
- Local staging rehearsal: success.

## Open implementation gaps

1. **Business producer is not evidenced.** The reviewed offline sync route `apps/api/src/routes/sync.ts` persists observation, metric, audit, and `sync_operations` records. The inspected route does not insert a corresponding `maintenance_outbox_events` row.
2. **Worker runtime is not evidenced.** The repository tree inspected for this review contains SQL claim/ack/fail functions and staging tests, but no concrete application service that polls, dispatches, acknowledges, and shuts down the outbox worker.
3. **Consumer idempotency is not evidenced.** The outbox schema has a unique idempotency key, but that alone does not prove a downstream consumer safely deduplicates side effects after redelivery.
4. **Documentation is inconsistent.** `docs/adr/0003-cime-durable-execution-and-outbox-security.md` describes later migration capabilities and remaining gaps, while `docs/CONTINUOUS_MAINTENANCE_STRATEGY.md` still characterizes the system as design-only. Reconcile these documents against code and tests in a dedicated documentation change.

## Required acceptance evidence

Before CIME is described as end-to-end operational, implement and test:

- A business producer that inserts an event in the same PostgreSQL transaction as the business state change.
- Rollback proof: if either business write or outbox insert fails, neither persists.
- A worker service with a dedicated least-privilege LOGIN principal inheriting only the intended capability role.
- Lease renewal/expiry handling, bounded retry, graceful shutdown, and stale-worker fencing at runtime.
- Consumer idempotency with duplicate-delivery tests and side-effect invariance across crash/retry windows.
- End-to-end integration tests from business command through outbox delivery to consumer receipt.

## Scope and safety

This snapshot is documentation only. It does not add a producer, worker, migration, database credential, production configuration, deployment, or external side effect. Production database and deployment actions remain approval-gated.
