# PR #30 CIME outbox port — schema compatibility audit

- Status: Audit finding; no migration port authorized by this document
- Date: 2026-12-22
- Canonical source: PR #29 migrations 0023–0025
- Candidate source: PR #30 original migration 0025 and its smoke test

## Executive finding

PR #30's outbox dispatcher migration cannot be copied or merely renumbered onto the canonical PR #29 branch. It contains a direct DDL collision and several semantic/type incompatibilities. A port must be rewritten against the already-created canonical relation and its authenticated-principal/generation-fencing contract.

## Confirmed hard blockers

| Area | Canonical PR #29 | PR #30 candidate | Required port action |
|---|---|---|---|
| Lease generation DDL | maintenance_outbox_events.lease_generation already exists in migration 0023 | Migration 0025 adds lease_generation again | Remove duplicate ALTER; assert existing column and constraint instead |
| Aggregate identifier | aggregate_id text | Function return type declares aggregate_id uuid | Return text; validate aggregate semantics at enqueue boundary |
| Attempt counter | attempt | Function uses attempt_count | Rewrite every claim/retry/dead-letter reference to attempt |
| Lease capability | lease_owner + lease_generation + lease_until | Adds/uses lease_token and caller-supplied worker ID | Use session_user and generation; optional token only if separately added to canonical DDL and bound to principal |
| Worker role | cime_control_owner / cime_monitor_worker in canonical monitor protocol | app_cime_outbox_executor / app_cime_outbox_dispatcher | Define dedicated NOLOGIN capability roles consistently; do not introduce inheritance |
| Audit identity | session_user in canonical worker functions | p_worker_id input in candidate functions | Derive actor identity from authenticated DB principal |
| Lease recovery | generation increments on every claim/reclaim | token replacement plus generation | Ensure expired lease reclaim increments generation and stale worker has zero side effects |
| Smoke test | canonical columns and role names | asserts attempt_count, lease_token, app_cime_outbox_dispatcher | Rewrite fixture and assertions against canonical schema and roles |

## Required function contract for migration 0029

1. Claim one due event using FOR UPDATE SKIP LOCKED.
2. Dead-letter expired events whose attempt budget is exhausted before claiming another event.
3. Set status to leased, set lease_owner = session_user, increment lease_generation and attempt, set lease_until, and write a claim audit in the same transaction.
4. Acknowledge only when event ID, session_user, generation and unexpired lease match.
5. Fail only when the same ownership/fencing predicates match; bounded retryable failures return to queued with bounded backoff, otherwise dead-letter.
6. Clear owner and expiry whenever leaving leased state.
7. Revoke PUBLIC execution and direct table access; grant only the dedicated NOLOGIN dispatcher capability.
8. Preserve at-least-once delivery semantics. Do not claim exactly-once external provider effects.

## Acceptance tests required before merge

- Fresh database applies canonical 0023–0025 and proposed 0029 without duplicate-column errors.
- Dispatcher role cannot directly SELECT/INSERT/UPDATE outbox or access maintenance jobs.
- Caller-supplied worker identity is not part of authorization.
- Same event cannot be claimed concurrently by two workers.
- Reclaim increments generation and invalidates old generation.
- Old generation cannot heartbeat, acknowledge, or fail; state and audit counts remain unchanged.
- Retry backoff and attempt exhaustion produce the expected final states.
- Claim, acknowledgement, failure and audit changes are atomic.
- API runtime, tenant roles and PUBLIC cannot execute dispatcher functions.

## Gate decision

**Port is blocked until the migration and smoke test are rewritten.** Do not apply PR #30 migration 0025 unchanged. This finding is a schema compatibility audit, not a migration execution or production approval.
