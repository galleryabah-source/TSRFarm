# CIME canonical state-transition and porting contract

- Status: Draft integration contract; not an execution authorization
- Date: 2026-12-22
- Applies to: PR #29 canonical CIME foundation and additive capabilities proposed by PR #30
- Canonical branch: `integration/canonical-migration-ledger`

## 1. Non-negotiable identity and fencing

The canonical worker identity is the authenticated PostgreSQL `session_user` captured inside the SECURITY DEFINER function. A caller-supplied worker name is metadata only and must never authorize ownership.

Every claim/reclaim increments `lease_generation`. Heartbeat, start, completion, failure and cancellation acknowledgement must match:
- authenticated principal = current lease owner;
- job ID and current lease generation;
- status allowed by the transition;
- lease is still valid;
- cancellation state permits the requested transition.

A random lease token may be added as defense in depth, but it cannot replace principal binding or monotonic generation fencing. A stale generation must produce no state or audit side effects.

## 2. Canonical maintenance-job transition table

| Current state | Trigger | Preconditions | Next state | Required atomic effects |
|---|---|---|---|---|
| queued | worker claim | due, allowlisted type, attempts remain, no cancellation request | leased | increment generation and attempt; set owner/heartbeat/expiry; append audit |
| leased | worker start/heartbeat | matching session_user and generation; unexpired lease; no cancellation request | running | renew heartbeat/expiry; append start audit only on first transition |
| leased/running | successful completion | matching owner/generation; unexpired lease; no cancellation request | succeeded | persist result; clear lease; append audit; insert success outbox event in same transaction |
| leased/running | transient failure | matching owner/generation; unexpired lease; retry budget remains | queued | persist bounded error; clear lease; set backoff availability; append audit |
| leased/running | permanent failure | matching owner/generation; unexpired lease | failed | persist bounded error; clear lease; append audit |
| leased/running | transient failure at retry limit | matching owner/generation; unexpired lease | dead_letter | persist bounded error; clear lease; append audit |
| queued | cancellation request | authorized control-plane action | cancelled | set completion and cancellation metadata; append audit and event |
| leased/running | cancellation request | authorized control-plane action | leased/running with cancellation requested | set durable request timestamp; worker must not heartbeat/complete/fail; append audit and event |
| leased/running with cancellation requested | worker acknowledgement | matching owner/generation; unexpired lease | cancelled | clear lease; persist acknowledgement; append audit and event |
| leased/running with cancellation requested | lease expiry | recovery sweep/claim path | cancelled | clear lease; record recovery reason; append audit and event; do not reassign |
| leased/running without cancellation | lease expiry | attempts remain | leased under next generation | reclaim atomically; old generation becomes stale |
| leased/running without cancellation | lease expiry | attempts exhausted | dead_letter | clear lease; record exhaustion; append audit |

The table is a target contract, not a claim that every transition is currently implemented in the integrated branch. Each row must have a database regression test before acceptance.

## 3. Outbox canonicalization

Retain PR #29's base relation unless an approved ADR explicitly supersedes it:
- `aggregate_id text` (not UUID);
- `attempt` (not `attempt_count`);
- monotonically increasing `lease_generation`;
- `lease_owner` and `lease_until`;
- unique `idempotency_key`;
- bounded JSON payload and explicit event schema version.

PR #30 dispatcher, heartbeat, retry and inbox functions must be rewritten against those columns and constraints. Do not copy its alternative foundation or renumber its migrations mechanically.

## 4. Port order and migration ownership

| Canonical migration | Capability | Porting constraint |
|---|---|---|
| 0029 | Outbox dispatcher claim/ack/fail | Authenticated principal + generation; atomic audit; bounded retry/dead-letter |
| 0030 | Outbox heartbeat | Must reject stale generation and expired lease |
| 0031 | Idempotent maintenance enqueue | Same key + same canonical input returns same job; changed input conflicts; insert job/audit/outbox atomically |
| 0032 | Cooperative cancellation | Extend PR #29 cancellation recovery; one state machine only |
| 0033 | Single-use approval consumption | Bind approval to exact job/action and current authenticated worker generation |
| 0034 | Transactional inbox receipt | Receipt and local DB effects share caller-owned transaction; external effects remain at-least-once |

Migration numbering is controlled only by the canonical migration ledger. All migration runners must consume the same ordered manifest before the sequence is accepted.

## 5. Required adversarial tests

- Caller-supplied worker ID cannot impersonate another database principal.
- Old generation cannot heartbeat, complete, fail, or acknowledge cancellation.
- Expired lease cannot be extended or completed.
- Cancellation racing with completion has one deterministic winner and no duplicate audit/event.
- Expired cancelled job is finalized and never re-claimed.
- Concurrent dispatchers claim disjoint outbox events.
- Duplicate idempotency key with changed canonical payload conflicts.
- Approval cannot be consumed by another job, action, principal or generation.
- Inbox duplicate delivery cannot repeat committed local effects; rollback removes receipt and effects together.
- Runtime and tenant roles cannot directly read/write CIME control-plane tables or execute privileged functions.

## 6. Gate status

All transitions and ports remain **OPEN** until implemented and tested on one exact integration head. This document does not authorize a merge, shared-database migration, worker LOGIN principal, credential, deployment or production side effect.
