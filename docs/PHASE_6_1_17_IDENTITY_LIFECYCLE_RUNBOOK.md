# Phase 6.1.17 — Identity Lifecycle Operations Runbook

**Status:** controlled operational design; platform-level audit schema is proposed but not migrated. No production user, membership, device, or credential records have been changed.
**Identity key:** exact OIDC `(auth_issuer, auth_subject)`.
**Security boundary:** no self-provisioning, no email-based account linking, no public administrative endpoint.

## 1. Core rules

- The provider issuer and subject must come from a trusted provider-side identity record or verified authentication event.
- Email and display name are metadata, not proof of identity ownership.
- Unknown external identities remain unprovisioned and receive no tenant access.
- Provisioning, relinking, disabling and membership changes require an approved ticket, named operator and separate approver.
- Use a dedicated maintenance identity, never the API runtime role.
- Never request, paste, store or log bearer tokens, passwords, refresh tokens or private keys in a ticket.
- State change and its audit evidence must be atomic. If the current schema cannot represent the required platform-level audit event, stop and raise a schema design task; do not silently omit audit evidence.

## 2. Provision a new local identity

Preconditions:
1. Approved onboarding ticket and tenant owner approval.
2. Canonical HTTPS issuer and exact subject verified from trusted provider evidence.
3. Tenant exists and is active; role is selected from the allowlisted role set.
4. Operator confirms no existing row already owns the issuer/subject pair.

Execution outline (maintenance session; placeholders must be substituted only from the approved ticket):

```sql
BEGIN;

SELECT id, auth_issuer, auth_subject, status
FROM tsrfarm.app_users
WHERE auth_issuer = '<verified-issuer>'
  AND auth_subject = '<verified-subject>'
FOR UPDATE;

-- Stop if a row already exists. Do not create a duplicate identity.

INSERT INTO tsrfarm.app_users
  (auth_issuer, auth_subject, email, display_name, status)
VALUES
  ('<verified-issuer>', '<verified-subject>',
   '<metadata-email-or-null>', '<display-name-or-null>', 'active')
RETURNING id;

-- Create membership only after the tenant owner and role are approved.
INSERT INTO tsrfarm.tenant_memberships (tenant_id, user_id, role, status)
VALUES ('<approved-tenant-uuid>', '<returned-user-uuid>',
        '<approved-role>', 'active');

-- Commit only after independent verification of both rows and audit evidence.
COMMIT;
```

The example is a controlled maintenance outline, not an instruction to run against a live database. Confirm schema grants, RLS bypass authority and audit transaction requirements before execution.

## 3. Legacy issuer relinking

Use `docs/LEGACY_IDENTITY_RELINK_RUNBOOK.md`. One row per approved ticket; exact existing subject and verified issuer required. Never bulk-backfill NULL issuers or change a subject to force a match.

## 4. Disable user / suspend access

Required semantics:
- Set `app_users.status = 'disabled'`.
- Set active memberships to `suspended` (or the separately approved terminal state).
- Record before/after state, reason code, ticket, actor, approver and timestamp.
- Apply changes in one transaction and verify that the next API request is denied.
- Do not hard-delete user, membership, audit or cultivation history.

If audit evidence cannot be written atomically, stop. The proposed platform-level event contract is documented in `PHASE_6_1_17_PLATFORM_IDENTITY_AUDIT_DESIGN.md`; it is not yet migrated or approved.

## 5. Restore access

Reactivation requires a new approval and a fresh review of tenant memberships. Do not automatically restore prior roles. Re-enable only the specifically approved membership rows and verify the resulting access matrix.

## 6. Token revocation semantics

Local user disable or membership suspension blocks authorization on the next API request because the API rechecks local status and membership. A self-contained JWT can remain cryptographically valid until expiry. Immediate invalidation of already-issued tokens requires provider introspection, a controlled denylist/session version, or provider-side revocation plus bounded token lifetime; none is claimed by the current implementation.

## 7. Emergency provider compromise

1. Open an incident and preserve evidence.
2. Identify the affected issuer, key ID and time window from safe event metadata.
3. Through a reviewed deployment change, stop accepting the compromised issuer/key material; never accept runtime-supplied issuer/JWKS URLs.
4. Rotate provider keys/secrets using the provider's documented process.
5. Verify legitimate key rotation and rejection of compromised material in staging.
6. Review affected accounts and memberships; disable only with incident authorization.
7. Record recovery evidence and owner sign-off.

## 8. Shared sync device lifecycle

The application now implements tenant-owned shared devices on the isolated review branch. This is separate from OIDC user provisioning: a device credential does not create a user, membership, or tenant permission.

Current review-branch controls:
- Device registration, activation, enrollment-code reissue, assignment, credential rotation and revocation require the dedicated `device:manage` permission. The current conservative mapping grants it only to tenant `owner` and `admin`; this role policy still requires owner acceptance.
- Enrollment codes are random, single-use and expire after 10 minutes. Reissue is permitted only for a pending device whose previous code has expired.
- The generated device secret is returned once as `credentialId.secret`. The database stores only a SHA-256 verifier of the uniformly random 256-bit secret.
- The API requires both an active OIDC tenant actor and `X-Device-Credential` for sync push, bootstrap and change-feed requests.
- An assigned device is usable only by its assigned active membership. An unassigned shared device may be used by any otherwise authorized active tenant member.
- Credential rotation revokes the previous credential before issuing the replacement. Device revocation also revokes active credentials and consumes outstanding enrollment challenges.
- Bootstrap sessions are bound to their creating verified device.
- Credential expiry is not currently configured. Until an explicit lifetime policy is approved, treat every credential as long-lived and rotate immediately after suspected exposure.
- ESP32 registration is possible for inventory, but activation and machine-only telemetry are blocked until a separate machine-authentication and provisioning design is approved.

Operational procedure:
1. Obtain a tenant owner-approved ticket identifying tenant, device purpose, device type, device code, custodian and assignment (if any).
2. Confirm the operator is an active tenant owner/admin and that the target tenant is the intended TSRFarm tenant.
3. Register the device through `POST /api/v1/tenants/:tenantId/sync/devices`. Store the one-time enrollment code only in the approved provisioning channel; never paste it into logs, chat, screenshots or ticket comments.
4. Activate the device through `POST /api/v1/tenants/:tenantId/sync/devices/:deviceId/activate`. Transfer the returned credential through an approved secure provisioning method and store it in host-managed protected storage. Do not store it in IndexedDB, localStorage, source code, or a browser-readable configuration file.
5. Verify one successful authenticated sync, then verify that a request without the device credential and a request using a revoked credential are denied.
6. For a lost or suspected-compromised device, revoke it immediately with a meaningful reason. Register and enroll a replacement device; do not reactivate the revoked identity.
7. For routine rotation, use `POST /api/v1/tenants/:tenantId/sync/devices/:deviceId/credentials/rotate`, deliver the new secret securely, update the device's protected credential store, and verify the old secret is rejected.
8. For reassignment, use the assignment endpoint and verify the previous membership is denied on its next request. Unassign explicitly with a null membership only when the device is intended to be shared across authorized tenant members.
9. Record the device ID, operator, approval ticket, purpose and action outcome in the operational record. Never record the secret, enrollment code or complete credential string.

Do not provision ESP32 credentials through this human-operated flow. The separate machine identity design must specify device key storage, secure provisioning, rotation, replay protection, network trust boundaries and recovery before machine activation is enabled.

## 9. Post-operation verification

- [ ] Ticket and approver recorded.
- [ ] Exact issuer/subject pair verified for user lifecycle operations.
- [ ] Exactly intended user and membership rows changed.
- [ ] Device owner, assignment and lifecycle state verified where applicable.
- [ ] Credential secret is stored only in approved protected storage and is absent from logs/tickets.
- [ ] No email-only linking or automatic role restoration.
- [ ] Audit evidence committed atomically.
- [ ] API identity endpoint reflects expected active state.
- [ ] Cross-tenant access remains denied.
- [ ] No credentials or tokens appear in logs or ticket attachments.
- [ ] Rollback/recovery procedure is documented before execution.

**Production posture:** no user provisioning, relinking, disablement, membership update, device enrollment or credential issuance is authorized by this runbook alone. Each operation needs explicit owner approval and a confirmed target database.
