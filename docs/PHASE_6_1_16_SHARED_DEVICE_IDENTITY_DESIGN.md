# Phase 6.1.16 — Shared Tenant-Owned Device Identity Design

**Status:** owner policy decision accepted; schema and API implementation in isolated feature branch, pending CI review.  
**Branch:** `feature/phase-6-1-15-abuse-observability`  
**Implementation status:** migrations 0014–0016, owner/admin device lifecycle routes, OIDC+device authentication for sync push/bootstrap/pull, and browser transport contract are implemented on the review branch only. Bootstrap sessions are now bound to their creating verified device. The owner/admin lifecycle-role policy is implemented as a conservative default pending explicit owner acceptance. No production migration, device record, merge, or deployment has been applied.

## 1. Accepted policy

TSRFARM field devices are **owned by a tenant**, not permanently owned by an individual user. A device may optionally be assigned to one active tenant user.

Examples:
- A shared tablet used by field workers: `assigned_membership_id = NULL`.
- A tablet issued to a particular agronomist: `assigned_membership_id = <active tenant membership>`.
- An ESP32 irrigation/monitoring controller: tenant-owned device, normally unassigned to a human user. Its record may be registered, but activation is blocked until a separate machine-authentication flow is approved.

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
- Device is active and its credential is active and not expired or otherwise blocked.
- The request body cannot override the resolved tenant, device, or actor identity.

For machine-only telemetry, define a separate device-to-service authorization path rather than fabricating a human actor. That path must be designed before ESP32 credentials are enabled.

## 3. Implemented logical data model

The following reflects migrations 0014–0016 on the review branch. It is not applied to production.

### `sync_devices`

| Field | Purpose |
|---|---|
| `id` | Server-generated UUID, public identifier only |
| `tenant_id` | Owning tenant |
| `device_code` | Human-readable tenant-unique label, e.g. `FIELD-TABLET-01` |
| `display_name` | Operational name |
| `device_type` | Controlled type: `shared_mobile`, `shared_tablet`, `esp32`, `other` |
| `status` | `pending`, `active`, `revoked` (suspended state is not implemented) |
| `assigned_membership_id` | Nullable assignment to one exact tenant membership |
| `created_by_membership_id` | Tenant membership that enrolled the device |
| `created_at`, `updated_at` | Audit timestamps |
| `last_seen_at` | Last successful authenticated use |
| `revoked_at`, `revoked_by_membership_id`, `revoked_reason` | Revocation evidence |

Required constraints:
- Composite unique key `(tenant_id, id)` for tenant-safe references.
- Unique `(tenant_id, device_code)`.
- Composite FK `(tenant_id, assigned_membership_id)` to `tenant_memberships(tenant_id, id)`. The current schema already has `UNIQUE (tenant_id, id)` on memberships; this pins assignment to the exact tenant membership, not merely a global user ID.
- Use the membership's `user_id` to compare with the OIDC actor. Verify `tenant_memberships.status = 'active'` and `app_users.status = 'active'` at authorization time; a foreign key alone cannot enforce active lifecycle state.
- Status constrained to `pending`, `active`, or `revoked`.
- Revoked devices cannot transition back to active; replacement enrollment is preferred.

### `sync_device_credentials`

Separate credentials from the device record to support rotation and revocation without changing the device identity. Migration 0014 implements the following fields:

| Field | Purpose |
|---|---|
| `id` | Credential record UUID |
| `tenant_id`, `device_id` | Composite tenant-safe device reference |
| `secret_hash` | SHA-256 verifier of a uniformly random 256-bit secret; never plaintext |
| `status` | `active`, `revoked` |
| `created_at`, `expires_at`, `last_used_at` | Lifecycle metadata |
| `revoked_at`, `revoked_by_membership_id` | Revocation evidence |

Credential rules:
- Generate a cryptographically random secret with at least 256 bits of entropy.
- Show the secret once at enrollment/rotation; never store or log plaintext.
- Store only SHA-256 of the uniformly random 256-bit secret. This is selected because the secret has high entropy; SHA-256 is not suitable for human passwords or PINs. A pepper/KDF decision is not silently substituted.
- Support one active credential per device; credential history remains available for audit.
- Credential expiry is currently nullable and therefore credentials do not expire automatically; lifetime/rotation cadence remains an owner decision.
- Rotation revokes the old credential and activates the replacement atomically.
- Rate-limit credential verification and return generic authentication failures.
- Never put credentials in URLs, telemetry payloads, client-visible logs, or analytics.

## 4. Enrollment and lifecycle

1. An owner/admin creates a pending device record for a tenant.
2. The API issues a 256-bit random, 10-minute, single-use enrollment code and stores only its SHA-256 hash in `sync_device_enrollment_challenges`. An expired code can be replaced with the owner/admin reissue endpoint.
3. An owner/admin submits the code to the activation endpoint. The endpoint consumes it atomically, generates a 256-bit device secret, stores only its SHA-256 verifier, and returns `credentialId.secret` once to the administrator for protected provisioning.
4. The device is activated only after this admin-mediated exchange. The current flow proves possession of the enrollment code by the administrator; it does not yet implement a device-originated cryptographic challenge/attestation.
5. The host application must store the secret in approved protected storage; the browser sync controller does not persist it. ESP32 activation is rejected with `MACHINE_DEVICE_FLOW_NOT_AVAILABLE` until a separate secure machine provisioning flow is reviewed.
6. Optional assignment may be set at enrollment or later by an authorized owner/admin. Device management uses the dedicated `device:manage` permission, currently assigned only to `owner` and `admin` roles as a conservative default.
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

Implemented additive transition:
- Keep legacy `device_id` values unchanged for historical evidence.
- Add nullable `verified_device_id` to `sync_operations`.
- Add composite FK `(tenant_id, verified_device_id)` to `sync_devices(tenant_id, id)`.
- New requests resolve device identity from credential verification and write that server-resolved ID to `verified_device_id`; retain `device_id` only as a compatibility mirror during transition.
- Migration 0015 replaces the old unique constraint with separate partial unique indexes: legacy `(tenant_id, device_id, operation_id) WHERE verified_device_id IS NULL`; verified `(tenant_id, verified_device_id, operation_id) WHERE verified_device_id IS NOT NULL`.
- Update all lookups and `ON CONFLICT` targets to use the corresponding partial-index predicate. Verify PostgreSQL conflict-target inference in migration tests before rollout.

There is a second collision domain: `observations.client_mutation_id` is currently unique tenant-wide, while sync sets it equal to the client `operationId`. Two different devices can therefore collide even when their sync receipt keys differ. Once a verified device identity exists, derive a deterministic UUID for the observation mutation key from `(tenant_id, verified_device_id, operation_id)` using a fixed domain-separated SHA-256 construction encoded as a UUIDv8 value. Do not use raw string concatenation or a client-supplied UUID as proof of identity. Keep the original operation ID in the receipt for replay lookup and audit.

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
- Runtime role receives only column-scoped INSERT/UPDATE privileges for device lifecycle operations; tenant RLS remains the database boundary and owner/admin authorization is enforced in the API. The runtime DB credential is server-only and must never be exposed to clients.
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
- Enroll, activate, reissue an expired enrollment code, assign, unassign, rotate, revoke, and lost-device recovery rehearsal.
- Offline queue replay after reconnect.
- Verify audit evidence and tenant isolation.
- Attach exact commit SHA and workflow run URLs to release evidence.

## 9. Decisions intentionally not inferred

The accepted shared-device policy does not yet decide:
- Bootstrap active-session quota per tenant.
- Maximum snapshot items/bytes and concurrent bootstrap creation.
- Cleanup schedule and retention policy.
- Machine-only ESP32 authentication and provisioning protocol.
- Credential lifetime and rotation interval (current credentials have no automatic expiry).
- Whether a future `suspended` lifecycle state is required.

These remain design gates. Do not choose arbitrary production limits or apply a migration until capacity and operational evidence are reviewed.

## 10. Implementation sequence

1. Schema reconciliation and tenant-composite FKs are implemented in migrations 0014–0016, including verified-device binding for bootstrap sessions.
2. Admin-mediated enrollment, credential issuance/rotation/revocation, assignment, and audit events are implemented in the API.
3. OIDC actor + device credential verification is enforced for sync push, bootstrap, and change-feed routes; a per-device row lock serializes requests against rotation, reassignment, and revocation. Membership and user status are checked at request authorization; an already in-flight request may complete if the membership is disabled concurrently, while subsequent requests fail closed.
4. The browser sync client obtains credentials from host-managed storage and sends them in `X-Device-Credential` for every push/bootstrap/pull request; its local IndexedDB ID remains a lease/outbox key only.
5. API integration tests cover enrollment, wrong code, assigned-membership mismatch, replay/conflict, credential rotation, revocation, and device-gated bootstrap/change-feed.
6. CI, database smoke tests, API PostgreSQL integration, browser sync tests, and disposable staging rehearsal must pass on the final branch head.
7. Machine-only ESP32 flow, credential expiry policy, bootstrap quotas/cleanup, and production migration/rollback plan remain separate gates.
8. Request explicit owner review before any merge or deployment.

**Disposition:** shared tenant-owned device model accepted. Schema and API implementation are present on the isolated review branch; acceptance remains blocked on final CI evidence, machine identity design, credential lifetime decision, bootstrap capacity policy, and owner review. No production migration or deployment is authorized.
