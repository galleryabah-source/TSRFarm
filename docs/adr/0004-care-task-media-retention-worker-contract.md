# ADR 0004 — Care Task Media Retention Worker Contract

**Status:** Proposed design; not approved for implementation or production rollout  
**Date:** 2026-12-24  
**Scope:** Expired care-task upload-intent metadata and strictly unreferenced private Storage objects  
**Related:** Issue #134, Issue #136, ADR 0003, migrations 0035–0036

## 1. Decision sought

Define a dedicated, least-privilege CIME capability for eventual cleanup of expired Care Task Media upload intents. This ADR is a design contract only. It does not create a migration, grant a role, delete metadata or objects, provision credentials, or schedule a worker.

The API runtime remains unable to DELETE from either media table. The existing monitor capability is not reused. A human owner must approve the retention periods and rollout before implementation.

## 2. Verified baseline and constraints

Migration 0035 creates `care_task_media_assets` with tenant RLS enabled and forced. `app_runtime` has SELECT/INSERT only; UPDATE and DELETE are revoked. Assets are immutable through the API runtime.

Migration 0036 creates `care_task_media_upload_intents` with tenant RLS enabled and forced. `app_runtime` has SELECT/INSERT and column-limited UPDATE(`consumed_at`); DELETE, TRUNCATE, REFERENCES and TRIGGER are revoked.

Both tables bind rows to tenant, planting cycle and care task through composite foreign keys. Storage paths encode tenant, cycle, task and intent/asset UUID. The asset and intent identifiers are intentionally aligned by the confirm route, but there is no database foreign key from an asset to an intent. Cleanup must therefore perform an explicit anti-reference check against `care_task_media_assets`.

The API now requests a signed Storage upload token before inserting an intent (PR #135). Failed Storage issuance does not create an intent; a failed intent INSERT does not return the token/URL.

CIME ADR 0003 defines the canonical `maintenance_jobs` registry and a fenced monitor capability, but it does not establish a generic tenant-data worker runtime, separately provisioned LOGIN identities, or a media-retention capability. This ADR must extend that model rather than introduce another queue or reuse monitor privileges.

## 3. Proposed retention schedule — owner approval required

These are conservative engineering defaults for review, not active policy:

| Record/object class | Proposed eligibility | Proposed action |
|---|---|---|
| Expired, unconsumed upload intent | `expires_at + 7 days` | Delete the backing object if present, then delete the intent row after rechecking no asset references the same tenant/bucket/path or identifier. |
| Consumed upload intent | `consumed_at + 365 days` | Delete only the intent metadata row; never delete the corresponding asset or object through this worker. Preserve the independent audit evidence. |
| Unreferenced object associated with a known expired intent | Object older than `expires_at + 7 days` | Idempotent object deletion, only after the database confirms there is no asset reference and no active/unexpired intent. |
| Object with no corresponding intent row | Not eligible in the first implementation | Inventory/quarantine only. No automatic deletion until a separate reconciliation contract proves ownership, age and non-reference. |
| Care-task media asset | Not in scope | Never delete or rewrite asset metadata or referenced Storage objects in this capability. |

The owner must explicitly approve or replace the 7-day and 365-day values. Retention must not be activated by merging this design document.

### 3.1 Holds and exceptions

- A legal, investigation, incident-response or operational hold overrides ordinary retention.
- Holds must be represented by an explicit, auditable hold record with scope (tenant, care task, asset/intent or object), reason code, requester, approver, effective time and release event.
- The worker must fail closed when hold state cannot be read or is ambiguous.
- Hold creation/release requires an authorized human action and immutable audit evidence; a cleanup worker cannot create, approve or release a hold.
- Do not copy captions, image bytes, signed URLs, bearer tokens or Storage service credentials into CIME job payloads or audit records.

### 3.2 Audit evidence

Before deletion, write a bounded audit event containing the tenant identifier, intent identifier, storage object digest or opaque path reference, retention policy version, eligibility timestamp, hold-check result, worker identity, job/correlation ID and outcome. Do not retain signed URLs, upload tokens, image bytes or unnecessary captions.

Audit evidence is independent of the upload-intent row and must survive intent metadata deletion under the separately approved audit-retention policy. A failed object deletion must retain the intent row and record a retryable outcome. A successful object deletion followed by a failed metadata transaction must be safely retryable.

## 4. Capability and identity model

Create a dedicated `cime_media_retention_worker` NOLOGIN capability role. It must not inherit `cime_monitor_worker`, `app_runtime`, migration-owner or other business capabilities.

Provision a separate LOGIN service principal outside application migrations and outside source control. The LOGIN identity may inherit only the media-retention capability. Provisioning and secret rotation are deployment/operator responsibilities and require a separate approval gate.

The worker receives EXECUTE on narrowly scoped functions only. It receives no direct table DELETE/UPDATE grants on tenant business tables, no schema CREATE, no ownership, no SUPERUSER, no CREATEDB, no CREATEROLE and no BYPASSRLS. `app_runtime` remains without DELETE.

### 4.1 Allowed job contract

Use the existing `maintenance_jobs` registry. Introduce one allowlisted job type, for example `care_task_media_retention`, only after confirming the registry's current constraints and adding a reviewed schema migration.

A job scope contains only bounded identifiers and policy metadata:
- tenant ID;
- upload-intent ID;
- operation class (`expired_unconsumed_intent` or `consumed_intent_metadata`);
- immutable policy version and eligibility timestamp;
- correlation ID and canonical input hash.

No free-form SQL, bucket-wide command, arbitrary Storage path, URL, token, credential, raw image data or caller-supplied table name is accepted. The database derives and validates the canonical bucket/path from the intent row; the worker never trusts a path from the job payload.

### 4.2 Fenced execution protocol

- Claim is atomic and bounded (`1..25` jobs per batch), using the canonical CIME lease-owner and monotonically increasing lease-generation contract.
- The claim function enforces the exact job-type allowlist in PostgreSQL.
- Heartbeat, completion and failure require the current LOGIN `session_user`, job ID and lease generation; stale generations affect zero rows.
- Retryable Storage/network failures use bounded exponential backoff with jitter and a finite attempt budget. Validation, authorization, hold and policy failures are not blindly retried.
- Exhaustion moves the job to dead-letter with redacted failure metadata and an operator-visible audit event.
- No worker may self-approve a retention policy, hold release, job replay or production rollout.

## 5. Tenant isolation and database function boundary

Tenant data remains protected by FORCE RLS. There is no blanket BYPASSRLS role and no platform-wide tenant scan in the cleanup execution path.

The database capability function must:
1. Verify the current LOGIN service identity and current fenced job lease.
2. Derive tenant and object identity from the claimed job and canonical intent row, not arbitrary function arguments.
3. Bind transaction-local `app.tenant_id` before touching tenant-owned rows.
4. Execute only the narrowly scoped eligibility, hold, anti-reference and metadata-delete operations.
5. Record audit evidence in the same transaction as the metadata state transition.
6. Reject missing tenant context, cross-tenant identifiers, wrong cycle/task relationships, stale lease generations and policy-version drift.

Any SECURITY DEFINER function must have a dedicated NOLOGIN owner, pinned `search_path = pg_catalog, tsrfarm, pg_temp`, PUBLIC EXECUTE revoked, exact EXECUTE grants, and catalog assertions. The function owner must not have SUPERUSER or BYPASSRLS; FORCE RLS must remain effective for the tenant tables. Avoid direct table privileges for the LOGIN principal.

A schema migration must be additive and separately reviewed. It must not weaken existing RLS, FK constraints, grants, asset immutability or API runtime restrictions.

## 6. Storage deletion protocol and crash windows

Storage deletion is an external side effect and cannot be made atomic with PostgreSQL. Treat the operation as at-least-once and idempotent.

For an expired, unconsumed intent:
1. Claim and validate the fenced cleanup job.
2. Read the intent under the correct tenant context; require `consumed_at IS NULL`, `expires_at <= now() - 7 days`, and an approved policy version.
3. Confirm no legal/operational hold applies.
4. Confirm no `care_task_media_assets` row references the same tenant, bucket, path or identifier. Any reference blocks deletion.
5. Derive the Storage path from the canonical row. Never accept a caller-provided path.
6. Delete the exact object only. Treat Storage 404/not-found as successful idempotent deletion; treat timeout, 429 and 5xx as retryable; treat authorization/configuration errors as fail-closed and alertable.
7. In a new bounded database transaction, re-read and revalidate the intent, hold and anti-reference predicates under the same tenant context and current job fencing token; write audit evidence and delete only the eligible intent row.
8. Acknowledge the job only with the current lease generation.

Crash-window behavior:
- Crash before Storage deletion: retry performs the same exact-object delete.
- Storage deletion succeeds, then worker crashes before metadata deletion: retry treats 404 as already deleted and completes the guarded metadata step.
- Metadata transaction fails: rollback preserves the intent row; retry is safe.
- Lease expires during an operation: stale worker cannot mutate metadata or acknowledge; a new generation owns the retry.
- Asset reference or hold appears at recheck: do not delete metadata; record a blocked outcome for operator review.

Consumed intent metadata cleanup is a separate operation: after the approved age and hold check, delete only the intent row. It must never call Storage DELETE. Confirm that the corresponding asset row remains present and its object is untouched.

## 7. Orphan-object discovery boundary

The first implementation must be registry-led: candidates originate from eligible intent rows and the worker deletes only the exact path derived from that row.

Objects with no intent row are not automatically deletable in the first release. A later read-only inventory/reconciliation stage may compare a bounded Storage inventory with canonical database references, but it must quarantine candidates and produce evidence before any deletion capability is considered. No bucket-wide recursive delete, wildcard path, tenant-prefix delete or guessed object identity is allowed.

## 8. Required tests and release gates

All tests run against disposable PostgreSQL and a deterministic fake Storage service. No production credentials or production data are used.

### Database and ACL
- `app_runtime` cannot DELETE/TRUNCATE assets or intents; cannot update asset rows; can update only `consumed_at` on intents.
- LOGIN worker inherits only the dedicated NOLOGIN capability; capability and function owner have no SUPERUSER/BYPASSRLS/CREATEDB/CREATEROLE.
- Worker has no direct tenant-table DELETE/UPDATE and cannot read or mutate CIME job rows directly.
- Function EXECUTE grants are exact; PUBLIC and unrelated roles are denied.
- FORCE RLS remains enabled; missing tenant context and cross-tenant IDs fail closed.

### Eligibility and isolation
- Before/at/after each retention boundary, including timezone and clock precision edges.
- Consumed vs unconsumed intent classification.
- Asset with same ID, same path, alternate path or same tenant/bucket reference blocks object deletion.
- Cross-tenant and wrong-cycle/task IDs cannot be inspected or deleted.
- Legal/operational holds block both object and metadata deletion.
- Policy-version drift and unapproved policy are rejected.

### Concurrency and CIME
- Concurrent claims yield one current lease per job.
- Lease reclaim increments generation; stale heartbeat, failure, completion and metadata deletion are rejected.
- Batch bounds, job-type allowlist, retry budget, backoff and dead-letter are enforced in PostgreSQL.
- Duplicate delivery is idempotent and preserves audit lineage.

### Storage and crash recovery
- Storage 404 is treated as already deleted; 429/5xx/timeouts retry; malformed responses and authorization failures fail closed.
- Crash before delete, after object delete, before metadata delete, during metadata transaction and before acknowledgement.
- Object deletion never occurs for an asset reference, hold, unexpired intent or ambiguous candidate.
- Consumed metadata cleanup never invokes Storage DELETE.

### Operational
- Metrics for queue age, eligible backlog, deletion success/failure, retry count, dead-letter, holds and blocked anti-reference checks.
- Alerts for repeated Storage authorization failures, stale leases, dead-letter growth and policy drift.
- Dry-run mode emits candidate evidence without side effects.
- Retention policy changes, LOGIN credential provisioning, scheduler enablement and production rollout each require separate human approval and rollback plan.

## 9. Implementation sequence — gated

1. Owner reviews and approves or edits the proposed retention windows, audit retention and hold model.
2. Inventory current CIME constraints, job-type checks, ACLs, migration ordering and target database role provisioning.
3. Add disposable PostgreSQL catalog/ACL tests before writing any production migration.
4. Implement additive schema and narrow capability functions in an isolated branch; no service LOGIN secret in migrations.
5. Implement worker adapter with fake Storage and dry-run default.
6. Prove all database, concurrency, tenant-isolation, Storage and crash-window tests.
7. Run staging rehearsal with deletion disabled, then a separately approved controlled test using disposable objects.
8. Production provisioning, scheduler enablement and actual retention deletion remain separate approval gates.

## 10. Explicit non-goals

- No DELETE grant to `app_runtime`.
- No reuse or expansion of `cime_monitor_worker`.
- No production data/object deletion.
- No production scheduler, service credential or worker deployment.
- No deletion of `care_task_media_assets` or referenced Storage objects.
- No automatic deletion of unregistered/orphan objects in the first release.
- No approval of the proposed retention windows by this ADR alone.

**Acceptance status:** Design proposal only. Issue #136 remains open until the owner approves the policy and the implementation evidence passes its gates.
