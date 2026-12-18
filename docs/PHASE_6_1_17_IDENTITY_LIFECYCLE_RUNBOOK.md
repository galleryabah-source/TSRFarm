# Phase 6.1.17 — Identity Lifecycle Operations Runbook

**Status:** controlled operational design; platform-level audit schema is proposed but not migrated; no identity rows or memberships have been changed.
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

## 8. Post-operation verification

- [ ] Ticket and approver recorded.
- [ ] Exact issuer/subject pair verified.
- [ ] Exactly intended user and membership rows changed.
- [ ] No email-only linking or automatic role restoration.
- [ ] Audit evidence committed atomically.
- [ ] API identity endpoint reflects expected active state.
- [ ] Cross-tenant access remains denied.
- [ ] No credentials or tokens appear in logs or ticket attachments.
- [ ] Rollback/recovery procedure is documented before execution.

**Production posture:** no provisioning, relinking, disablement or membership update is authorized by this runbook alone. Each operation needs explicit owner approval and a confirmed target database.
