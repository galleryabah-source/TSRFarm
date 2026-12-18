# Phase 6.1.16 — Shared Tenant-Owned Device Identity Design

**Status:** owner policy decision accepted; detailed design proposal for review.  
**Branch:** `feature/phase-6-1-15-abuse-observability`  
**Implementation status:** documentation only. No migration, API behavior, credential, or database record has been changed.

## 1. Accepted policy

TSRFARM field devices are **owned by a tenant**, not permanently owned by an individual user. A device may optionally be assigned to one active tenant user.

Examples:
- A shared tablet used by field workers: `assigned_membership_id = NULL`.
- A tablet issued to a particular agronomist: `assigned_membership_id = <active tenant membership>`.
- An ESP32 irrigation/monitoring controller: tenant-owned device, normally unassigned to a human user.

The device UUID is an identifier only. It is never accepted as proof of device possession.

## 2. Identity and authorization model

Keep three identities distinct:

1. **Tenant** — owns the device and the data boundary.
2. **Human actor** — authenticated by the existing OIDC access-token flow and authorized by active tenant membership plus route permission.
3. **Device** — authenticated independently using a revocable device credential.

A sync write is accepted only when all checks pass:
- OIDC actor is valid and has active membership in the requested tenant.
- Actor has the required `sync:push` permission.
- Device credential proves possession and resolves server-side to an active device in that same tenant.
- If `assigned_membership_id` is non-null, the authenticated actor's active membership ID must match that assignment. If null, any active tenant member with the required sync permission may use the shared device.
- Device is not revoked, expired, suspended, or otherwise blocked.
- The request body cannot override the resolved tenant, device, or actor identity.

For machine-only telemetry, define a separate device-to-service authorization path rather than fabricating a human actor. That path must be designed before ESP32 credentials are enabled.

## 3. Proposed logical data model

This is a design contract, not executable migration SQL. Exact FK targets and column types must be reconciled with the current schema before implementation.

### `sync_devices`

| Field | Purpose |
|---|---|
| `id` | Server-generated UUID, public identifier only |
| `tenant_id` | Owning tenant |
| `device_code` | Human-readable tenant-unique label, e.g. `FIELD-TABLET-01` |
| `display_name` | Operational name |
| `device_type` | Controlled type: mobile, tablet, esp32, gateway, other |
| `status` | pending, active, suspended, revoked |
| `assigned_membership_id` | Nullable assignment to one exact tenant membership |
| `created_by_membership_id` | Tenant membership that enrolled the device |
| `created_at`, `updated_at` | Audit timestamps |
| `last_seen_at` | Last successful authenticated use |
| `revoked_at`, `revoked_by_user_id`, `revocation_reason` | Revocation evidence |

Required constraints:
- Composite unique key `(tenant_id, id)` for tenant-safe references.
- Unique `(tenant_id, device_code)`.
- Composite FK `(tenant_id, assigned_membership_id)` to `tenant_memberships(tenant_id, id)`. The current schema already has `UNIQUE (tenant_id, id)` on memberships; this pins assignment to the exact tenant membership, not merely a global user ID.
- Use the membership's `user_id` to compare with the OIDC actor. Verify `tenant_memberships.status = 'active'` and `app_users.status = 'active'` at authorization time; a foreign key alone cannot enforce active lifecycle state.
- Status constrained to the enumerated lifecycle.
- Revoked devices cannot transition back to active; replacement enrollment is preferred. A suspended device may be reactivated by an authorized administrator with an audit event.

### `sync_device_credentials`

Separate credentials from the device record to support rotation and revocation without changing the device identity.

| Field | Purpose |
|---|---|
| `id` | Credential record UUID |
| `tenant_id`, `device_id` | Composite tenant-safe device reference |
| `credential_verifier` | Password-hash verifier; never plaintext credential |
| `credential_version` | Rotation/version counter |
| `status` | active, revoked, expired |
| `created_at`, `expires_at`, `last_used_at` | Lifecycle metadata |
| `revoked_at`, `revoked_by_user_id`, `revocation_reason` | Revocation evidence |

Credential rules:
- Generate a cryptographically random secret with at least 256 bits of entropy.
- Show the secret once at enrollment/rotation; never store or log plaintext.
- Store a one-way verifier using a password-hashing scheme suitable for high-entropy secrets (e.g. Argon2id with deployment-approved parameters).
- Support one active credential per device initially; credential history remains available for audit.
- Rotation revokes the old credential and activates the replacement atomically.
- Rate-limit credential verification and return generic authentication failures.
- Never put credentials in URLs, telemetry payloads, client-visible logs, or analytics.

## 4. Enrollment and lifecycle

1. An owner/admin creates a pending device record for a tenant.
2. The server issues a short-lived, single-use enrollment challenge.
3. The device proves possession of the challenge and receives its device credential through a protected enrollment channel.
4. The server stores only the credential verifier and activates the device.
5. The device stores the secret in the platform's secure storage where available; ESP32 provisioning requires a separate secure provisioning review.
6. Optional assignment may be set at enrollment or later by an authorized owner/admin.
7. Lost or compromised device: revoke immediately; all subsequent sync attempts fail.
8. Reassignment: explicitly unassign or assign to another active tenant user, rotate credential, and write an audit event.
9. Decommission: revoke credentials, mark device revoked, retain minimal audit history.

A device must never be reactivated by changing a client-supplied status. Administrative lifecycle transitions require server-side authorization and audit evidence.

## 5. Offline operation and idempotency

- The client may continue collecting local observations while offline.
- On reconnect, it authenticates the device and the human actor (for human-operated clients) before pushing.
- The server resolves `tenant_id`, `device_id`, and actor from authenticated context; it ignores or rejects conflicting body values.
- Keep the operation idempotency key scoped to the resolved `(tenant_id, device_id, operation_id)`.
- Store a canonical payload hash with the operation. Same key + same hash returns the prior durable result; same key + different hash returns a stable conflict and performs no mutation.
- A revoked device cannot push queued operations after revocation. Any exceptional recovery/import must be an explicit audited administrative workflow, not a silent bypass.

### Legacy receipt compatibility and observation idempotency

The current `sync_operations` table has `UNIQUE (tenant_id, device_id, operation_id)`, where `device_id` is supplied by the client and has no enrolled-device FK. Existing rows must be treated as **legacy/unverified**; do not auto-enroll or reinterpret their UUID values as trusted devices.

Recommended additive transition:
- Keep legacy `device_id` values unchanged for historical evidence.
- Add nullable `verified_device_id` to `sync_operations`.
- Add composite FK `(tenant_id, verified_device_id)` to `sync_devices(tenant_id, id)`.
- New requests resolve device identity from credential verification and write that server-resolved ID to `verified_device_id`; retain `device_id` only as a compatibility mirror during transition.
- Replace the old unique constraint only after code/read paths are updated, with separate partial unique indexes: legacy `(tenant_id, device_id, operation_id) WHERE verified_device_id IS NULL`; verified `(tenant_id, verified_device_id, operation_id) WHERE verified_device_id IS NOT NULL`.
- Update all lookups and `ON CONFLICT` targets to use the corresponding partial-index predicate. Verify PostgreSQL conflict-target inference in migration tests before rollout.

There is a second collision domain: `observations.client_mutation_id` is currently unique tenant-wide, while sync sets it equal to the client `operationId`. Two different devices can therefore collide even when their sync receipt keys differ. Once a verified device identity exists, derive a deterministic UUID for the observation mutation key from `(tenant_id, verified_device_id, operation_id)` using a fixed application namespace (UUIDv5 or equivalent deterministic construction). Do not use raw string concatenation or a client-supplied UUID as proof of identity. Keep the original operation ID in the receipt for replay lookup and audit.

Required schema relationship: `sync_operations(tenant_id, verified_device_id)` must reference `sync_devices(tenant_id, id)` using a composite FK. This prevents cross-tenant verified-device references even if an application predicate is missed.

## 6. Authorization matrix

| Actor/device condition | Expected result |
|---|---|
| Active tenant member with sync permission + active unassigned tenant device + valid credential | Allow |
| Active assigned user + matching active device + valid credential | Allow |
| Different tenant user + device assigned to someone else | Deny |
| Tenant member without sync permission | Deny |
| Unknown device UUID, even with a valid human token | Deny |
| Device UUID from another tenant | Deny |
| Missing, invalid, expired, or revoked device credential | Deny |
| Suspended or revoked device | Deny |
| Client changes body `deviceId` to another enrolled device | Ignore body identity or reject mismatch; never impersonate |
| Device-only telemetry without approved machine authorization | Deny until separate flow is implemented |

## 7. Audit requirements

Record at minimum:
- tenant, device, human actor (nullable only for a separately approved machine flow);
- request correlation ID;
- lifecycle action and reason code;
- enrollment/assignment/reassignment/revocation actor;
- outcome and timestamp;
- credential version identifier, never credential material.

Audit events must be append-only to the extent supported by the platform audit design. Never log secrets, bearer tokens, credential verifiers, or raw sensitive payloads.

## 8. Required tests and release evidence

### PostgreSQL integration
- Composite tenant FK rejects cross-tenant device references.
- Assigned user must belong to the same tenant and be active.
- Revocation and credential rotation are atomic.
- Runtime role cannot mutate device lifecycle outside approved API paths.
- RLS denies cross-tenant device and credential reads/writes.

### API and sync
- Unknown, suspended, revoked, expired, and wrong-tenant devices are denied.
- Assigned-membership mismatch is denied; unassigned shared device is allowed for authorized tenant members.
- Spoofed body `deviceId` cannot impersonate another device.
- Same operation ID + same payload is idempotent.
- Same operation ID + different payload is conflict with zero mutation.
- Concurrent duplicate pushes create one durable operation result.
- Revocation takes effect on the next authenticated request.
- No raw credential appears in logs or error responses.

### Staging
- Enroll, activate, assign, unassign, rotate, suspend, revoke, and lost-device recovery rehearsal.
- Offline queue replay after reconnect.
- Verify audit evidence and tenant isolation.
- Attach exact commit SHA and workflow run URLs to release evidence.

## 9. Decisions intentionally not inferred

The accepted shared-device policy does not yet decide:
- Bootstrap active-session quota per tenant.
- Maximum snapshot items/bytes and concurrent bootstrap creation.
- Cleanup schedule and retention policy.
- Whether machine-only ESP32 telemetry shares this registry or uses a dedicated machine identity subtype.
- Credential lifetime and rotation interval.
- Final roles allowed to enroll, assign, suspend, and revoke devices (proposal: owner/admin only).

These remain design gates. Do not choose arbitrary production limits or apply a migration until capacity and operational evidence are reviewed.

## 10. Implementation sequence

1. Reconcile proposed keys/FKs with current migrations and user/membership schema.
2. Finalize bootstrap quotas, byte/item caps, TTL, and cleanup ownership.
3. Finalize the legacy-receipt transition and deterministic observation mutation-key scheme; review all read/upsert conflict targets.
4. Produce migration plan and rollback strategy; review SQL and RLS policies.
5. Implement device enrollment and credential verification in an isolated feature branch.
6. Add composite FK, route authorization, audit transaction, and negative/concurrency tests.
7. Update offline client contract and staging rehearsal.
8. Re-run API, database, browser/offline-sync E2E, and staging workflows.
9. Request explicit owner review before any merge or deployment.

**Disposition:** shared tenant-owned device model accepted. Detailed design documented; implementation remains blocked on schema reconciliation, bootstrap capacity policy, and the remaining authorization decisions.
