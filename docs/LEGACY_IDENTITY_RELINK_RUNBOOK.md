# Legacy OIDC Identity Relinking Runbook

**Purpose:** safely associate a pre-migration local user row with its verified OIDC issuer when `auth_issuer IS NULL`.

## Security rule

Migration 0011 deliberately leaves existing rows with `auth_issuer IS NULL`. The API will not authenticate these rows. Do not bulk-assign the currently configured issuer: the historical identity provider and subject provenance must be proven for each account.

This runbook covers only the case where the verified provider confirms the exact existing `auth_subject`. If the provider subject has changed, stop and use a separately approved account-recovery/linking process. Never overwrite `auth_subject` as part of this procedure.

## Required approvals and evidence

Before database access, record:

- Approved support/change ticket and business owner authorization.
- Local TSRFarm user UUID being relinked.
- Exact `iss` value obtained from a trusted provider-side identity record or verified authentication event.
- Exact `sub` value from the same verified identity record.
- Evidence that the requester controls the account represented by the existing local user row.
- Operator, approver and execution timestamp.

Never request or store a user's bearer token, password, refresh token or private key in the ticket or SQL transcript.

## Preflight

Use a controlled database maintenance identity, not the API runtime role. Confirm the issuer is the provider's canonical issuer URL and uses HTTPS. Do not derive it from an untrusted browser parameter or an arbitrary JWT supplied by the requester.

Read the target row and confirm its user UUID, existing subject and NULL issuer match the approved evidence:

```sql
SELECT id, auth_subject, auth_issuer, status
FROM tsrfarm.app_users
WHERE id = '<approved-user-uuid>'::uuid;
```

Stop if the row is missing, disabled, already linked, or the subject differs from the verified provider subject.

## Controlled update

Run one account at a time in a reviewed maintenance session. Substitute values only from the approved ticket:

```sql
BEGIN;

SELECT id, auth_subject, auth_issuer, status
FROM tsrfarm.app_users
WHERE id = '<approved-user-uuid>'::uuid
FOR UPDATE;

UPDATE tsrfarm.app_users
SET auth_issuer = '<exact-verified-https-issuer>',
    updated_at = now()
WHERE id = '<approved-user-uuid>'::uuid
  AND auth_subject = '<exact-verified-subject>'
  AND auth_issuer IS NULL
  AND status = 'active'
RETURNING id, auth_issuer, auth_subject, status;

-- Verify exactly one row was returned and all values match the ticket.
-- If zero or more than one row is returned, or any value differs: ROLLBACK.
COMMIT;
```

The unique index on `(auth_issuer, auth_subject)` prevents linking the same external principal to multiple local users. A uniqueness violation is a hard stop requiring investigation; do not bypass the constraint.

## Postflight

1. Re-read the row and confirm the exact issuer/subject pair.
2. Test `GET /api/v1/identity/me` using the normal sign-in flow; do not reuse a copied token from the ticket.
3. Confirm only the expected active tenant memberships are returned.
4. Confirm a tenant outside those memberships remains inaccessible.
5. Record the before/after row identifiers, ticket, operator, approver and test evidence in the approved change record.

## Prohibited actions

- No blanket `UPDATE app_users SET auth_issuer = ...`.
- No guessed issuer based solely on current environment configuration.
- No automatic linking based on email address alone.
- No changing a user's subject to force a match.
- No disabling RLS or granting runtime write access to app_users.
- No execution against a production database until the owner explicitly approves the change and the target database is confirmed.

**Rollback:** if postflight validation fails, stop sign-in testing and use the approved database change procedure to restore the previous NULL issuer for that exact row, after confirming no duplicate identity or subsequent account activity has occurred. Record the rollback and investigate before retrying.
