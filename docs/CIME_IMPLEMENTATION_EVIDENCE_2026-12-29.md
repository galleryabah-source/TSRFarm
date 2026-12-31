# CIME Implementation Evidence — reconciled 2026-12-31

## Purpose

This evidence snapshot records the implementation state of CIME on the isolated feature branch. It does not replace the canonical product blueprint or roadmap, authorize production changes, or certify production credentials and operations.

## Verified implementation

| Capability | Evidence | Status |
|---|---|---|
| Durable maintenance outbox schema | Migrations 0023 and 0049 | Implemented and CI-tested |
| Atomic outbox claim and lease fencing | Migration 0049; `database/tests/cime_outbox_dispatcher_smoke.sql` | Implemented and CI-tested |
| ACK, bounded retry and dead-letter | Migration 0049; dispatcher smoke test | Implemented and CI-tested |
| Worker LOGIN identity and concurrent claim | `scripts/staging/test-cime-outbox-login-concurrency.sh`; `scripts/staging/test-cime-worker-login-concurrency.sh` | Implemented and CI-tested |
| Care-task transactional producer | Migration 0056; `apps/api/src/routes/operations.ts`; runtime security smoke | Implemented and CI-tested |
| Consumer inbox and completion receipt | Migration 0057; `database/tests/cime_consumer_inbox_smoke.sql` | Implemented and CI-tested |
| Producer idempotency collision guard and receipt/inbox identity binding | Migrations 0058 and 0060 | Implemented and CI-tested |
| Operational metrics capability | Migration 0059; dispatcher smoke and 20k/100k disposable query-plan benchmarks | Implemented and CI-tested |
| Worker runtime | `apps/api/src/cime-worker.ts`; package scripts; staging runtime tests | Implemented and CI-tested on the isolated branch |
| Consumer HTTP runtime | `apps/api/src/cime-consumer.ts`; HTTP contract and LOGIN tests | Implemented and CI-tested on the isolated branch |
| HTTP authentication, validation and idempotent replay | `scripts/staging/test-cime-consumer-http-contract.sh`; `scripts/staging/test-cime-consumer-http-replay.sh` | Implemented and CI-tested |
| Response-loss crash window and restart recovery | `scripts/staging/test-cime-worker-crash-window-replay.sh`; `scripts/staging/test-cime-worker-restart-recovery.sh` | Implemented and CI-tested |
| Outbox/inbox/receipt reconciliation | `database/tests/cime_event_reconciliation_smoke.sql` | Implemented and CI-tested |
| Runtime privilege boundary | Worker uses fenced capability functions; consumer uses its dedicated capability; API producer has no direct outbox table access | CI-tested |

## Branch-head CI evidence

At commit `900e10dbc955ad0b45533efd3ce98da27e4c4185`, all registered workflows completed successfully:

- Database checks: success, including PostgreSQL migration/RLS and PostGIS capability.
- API checks: success, including API build/unit tests, API/PostgreSQL integration, browser sync E2E and container image build.
- Local staging rehearsal: success, including disposable PostgreSQL worker/consumer runtime tests.

This evidence applies to the isolated branch and disposable CI environment only. The later documentation-only ADR reconciliation commit `95882a599f40c970de3915f201805523e43ccce7` also passed the database checks. Do not imply that CI for a subsequent commit has passed until its own workflow results are verified.

## Remaining acceptance and operational gaps

1. **Production readiness is not established.** Production service credentials, secret distribution/rotation, TLS endpoint configuration, deployment topology, resource limits, backups, monitoring integration and on-call ownership require separate review and approval.
2. **Event coverage is intentionally narrow.** Only the `care_task.completed` schema-version-1 event is enabled. Additional event producers and consumer side effects require their own schema, authorization, idempotency and rollback tests.
3. **Business rollback evidence remains scoped.** The producer runs in the care-task completion transaction; any expansion of transactional side effects must retain explicit rollback tests for both business state and outbox insertion.
4. **Operational SLOs are not certified.** Query-plan benchmarks are disposable measurements, not production capacity claims. Queue-age, dead-letter, retry and expired-lease thresholds require pilot telemetry and approved alert routing.
5. **Broader CIME orchestration is not complete.** Scheduler, orchestrator, knowledge, repair and approval-gated deployment adapters remain separate workstreams.
6. **Documentation parity remains to be reviewed.** `docs/CONTINUOUS_MAINTENANCE_STRATEGY.md` must be reconciled carefully with the implemented CIME scope without changing the canonical product baseline or implying autonomous production mutation.

## Required controls

- Keep production schema, credentials, data and deployment changes approval-gated.
- Preserve least-privilege LOGIN principals and capability-only database functions.
- Do not grant workers direct outbox table access.
- Keep consumer side effects idempotent and ACK only after durable persistence.
- Treat unknown event types/schema versions as non-deliverable until explicitly enabled.
- Preserve tenant isolation; platform CIME capabilities must not become a bypass around API authorization or PostgreSQL RLS.

## Scope and safety

This document records implementation evidence only. It does not create production credentials, provision production infrastructure, deploy services, mutate production data, or authorize external side effects.
