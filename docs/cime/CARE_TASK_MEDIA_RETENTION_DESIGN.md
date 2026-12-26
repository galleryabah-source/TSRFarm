# Care Task Media Retention Worker — Design and Acceptance Contract

**Status:** Proposed design; retention values require product/legal/operational approval  
**Related:** Issue #136 and Issue #134  
**Safety:** No production cleanup, data deletion, or runtime privilege change is authorized by this document.

## 1. Purpose and invariants

Define a recoverable, least-privilege lifecycle for short-lived care-task media upload intents and private Storage objects.

Non-negotiable invariants:

1. `app_runtime` must not receive DELETE on upload intents or media assets.
2. The cleanup worker must not receive broad tenant-table access or BYPASSRLS.
3. A referenced `care_task_media_assets` object must never be deleted by intent cleanup.
4. Every deletion decision must be idempotent, auditable, bounded, and recoverable.
5. Legal/operational holds override routine retention.
6. A timeout or uncertain Storage response must never be treated as proof that deletion succeeded.
7. Retention windows are policy decisions and must not be guessed by engineering.

## 2. Data lifecycle classes

The implementation must distinguish at least these classes:

| Class | Meaning | Required treatment |
|---|---|---|
| Expired, unconsumed intent | Upload capability expired and no asset was confirmed | Candidate for cleanup after approved grace period |
| Consumed intent | Intent successfully converted to an asset | Retain audit metadata according to approved policy; do not treat as orphan |
| Referenced media asset | Asset row references a Storage object | Never delete through intent-retention path |
| Unreferenced Storage object | Object exists but no matching asset or active intent references it | Quarantine/reconcile before deletion |
| Held record/object | Legal, support, investigation, or operational hold applies | Exclude from automated deletion |

No exact number of days is assigned here. Product owner, privacy/legal reviewer, and operations owner must approve the retention schedule and hold semantics before implementation is enabled.

## 3. Capability architecture

Use a dedicated cleanup capability, separate from the API runtime and CIME monitor capability.

Required role separation:

- `app_runtime`: existing application operations; no DELETE.
- `cime_monitor`: read-only monitoring only; not a cleanup identity.
- `media_retention_capability`: NOLOGIN capability role with only narrowly scoped EXECUTE permission on approved cleanup functions.
- `media_retention_worker`: separately provisioned LOGIN service identity, granted only the capability required to execute the approved job.

The capability role must not own protected tables, inherit broad grants, or have BYPASSRLS. The worker must not execute arbitrary SQL or choose arbitrary tenant IDs, table names, bucket names, or object paths.

## 4. Database function contract

Prefer narrowly scoped SECURITY DEFINER functions only where unavoidable and only after security review. Such functions must:

- set a fixed safe search_path;
- validate caller capability;
- enforce bounded batch size;
- select only eligible expired unconsumed intents;
- exclude held records;
- exclude any intent referenced by a media asset;
- claim work atomically with row locking and SKIP LOCKED;
- issue a lease owner and monotonically increasing lease generation;
- reject stale lease completion;
- write an append-only audit event;
- return opaque job identifiers and minimum required metadata only.

The function must not expose a generic delete-by-ID or delete-by-path primitive.

## 5. Worker execution protocol

1. Claim a bounded batch of eligible work.
2. Persist lease owner, lease generation, attempt count, and lease expiry.
3. Re-check that no media asset references the object before Storage deletion.
4. Request idempotent Storage deletion using a server-derived bucket/path.
5. Treat a confirmed not-found response as an idempotent terminal outcome only after verifying the object identity and ownership.
6. On timeout or ambiguous response, retain the job as uncertain and reconcile before retrying.
7. Complete metadata cleanup only with the current lease generation.
8. Record outcome, attempt, error class, timestamps, and correlation ID.
9. Release or expire leases safely after worker crash.

A stale worker must never complete or delete work after a newer lease generation has been issued.

## 6. Crash windows and recovery

Tests must simulate crashes:

- after claim but before Storage call;
- during Storage request;
- after Storage deletes object but before database acknowledgement;
- after object deletion but before metadata cleanup;
- after lease expiry while the original worker is still running;
- during retry and concurrent claim.

The system must converge without deleting referenced assets, losing audit evidence, or permanently stranding eligible cleanup work.

## 7. Retention policy decisions required before activation

The following values remain intentionally unresolved:

- grace period for expired unconsumed intents;
- retention period for consumed intent metadata;
- retention period for audit evidence;
- orphan-object quarantine duration;
- legal/operational hold creation and release authority;
- tenant export/deletion interaction;
- recovery window and operational escalation threshold.

These decisions require explicit approval. Do not derive them from upload-token expiry or technical convenience.

## 8. Required tests

Disposable PostgreSQL and a deterministic Storage adapter must cover:

- ACL verification and absence of DELETE for `app_runtime`;
- NOLOGIN capability and worker grants;
- no BYPASSRLS and no protected-table ownership;
- tenant isolation and held-record exclusion;
- bounded batch enforcement;
- concurrent claims and SKIP LOCKED behavior;
- lease owner/generation fencing and stale worker rejection;
- referenced-asset protection;
- retention boundary conditions;
- idempotent Storage deletion and uncertain timeout recovery;
- crash windows and retries;
- audit completeness and no secret/signed-URL leakage.

## 9. Activation gate

The worker remains disabled until:

1. retention and hold policy is approved;
2. capability SQL and threat model are reviewed;
3. disposable database ACL/concurrency tests pass;
4. Storage failure and crash-window tests pass;
5. exact-head CI is green;
6. staging rehearsal and restore/reconciliation runbook are approved;
7. production rollout is explicitly authorized.

This document is a design contract only. It does not create roles, grant privileges, delete data, schedule jobs, close Issues #134/#136, or authorize production activation.
