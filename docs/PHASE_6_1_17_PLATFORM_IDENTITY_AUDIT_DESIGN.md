# Phase 6.1.17 — Platform Identity Audit Event Design

**Status:** design proposal only; no migration or database mutation.
**Purpose:** close the audit gap for identity lifecycle operations that occur before tenant selection or affect multiple tenants.

## 1. Why the existing tenant audit table is insufficient

The current `audit_logs` table requires `tenant_id NOT NULL`. It is appropriate for tenant-scoped farm, plot, cultivation and observation events. It cannot safely represent:
- creation of a local identity before a tenant membership exists;
- a user disablement affecting several tenant memberships;
- issuer/subject relinking before tenant context is selected;
- emergency provider-key or identity-policy changes.

Do not insert a fabricated tenant ID, duplicate one global event into arbitrary tenant rows, or omit audit evidence to make a lifecycle operation succeed.

## 2. Proposed platform-level event contract

Proposed table: `platform_identity_audit_events`.

| Field | Proposed type | Purpose |
|---|---|---|
| id | bigint identity PK | Immutable event identity |
| event_id | uuid unique | Idempotency/correlation key |
| event_type | text + CHECK allowlist | provisioned, relinked, disabled, reactivated, membership_changed, provider_incident |
| actor_user_id | uuid nullable | Local operator identity, if provisioned |
| subject_user_id | uuid nullable | Affected local user |
| target_tenant_id | uuid nullable | Optional affected tenant; not mandatory |
| issuer_fingerprint | text nullable | One-way fingerprint of canonical issuer, not a token |
| subject_fingerprint | text nullable | One-way keyed fingerprint of OIDC subject; never raw token or JWT |
| ticket_reference | text | Approved change/incident reference |
| approver_reference | text | Independent approval reference |
| reason_code | text | Controlled reason code |
| before_state | jsonb | Allowlisted, minimized state snapshot |
| after_state | jsonb | Allowlisted, minimized state snapshot |
| request_id | text nullable | Request/maintenance correlation |
| occurred_at | timestamptz | Database-generated timestamp |

The final migration must define strict field lengths, event-type/reason allowlists, JSON schema/size constraints, foreign-key delete behavior, indexes and a documented retention policy. Do not store bearer tokens, refresh tokens, passwords, client secrets, private keys, raw JWT claims or unnecessary email/PII in event snapshots.

## 3. Transaction and authorization invariants

1. Identity/membership mutation and the corresponding platform audit event commit in one database transaction.
2. Any audit insert failure rolls back the entire identity/membership change.
3. A dedicated maintenance role performs lifecycle changes; the API runtime role receives no identity insert/update/delete privileges.
4. The maintenance role may append events but cannot update/delete/truncate prior events.
5. Read access is restricted to a separately authorized audit reviewer role; no public API endpoint is created.
6. Event IDs and ticket references are unique/idempotent where appropriate; duplicate retries must not repeat a mutation.
7. A platform audit event may include an optional target tenant but must not depend on tenant RLS context.
8. The migration owner remains separate from the API runtime and maintenance operator.

## 4. Suggested database controls

- Enable and FORCE RLS where compatible with the designated audit writer/reviewer roles.
- Revoke UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER from runtime and maintenance writer roles.
- Grant only INSERT to the maintenance writer; grant SELECT only to the reviewer role.
- Add an append-only trigger as defence in depth, not as a substitute for grants.
- Use a narrow SECURITY DEFINER function only if the privilege model requires it; fix its search_path, revoke PUBLIC execution and document the owner.
- Record schema/migration version and evidence in the release bundle.

## 5. Required tests before migration acceptance

- Provisioning event and user row commit together.
- Forced audit insert failure rolls back user and membership changes.
- Relinking event and issuer/subject update are atomic.
- Disablement event and all intended membership state changes are atomic.
- Duplicate event_id is safely rejected or idempotently reconciled.
- Runtime role cannot write identity rows or platform audit events.
- Maintenance writer cannot update/delete/truncate events.
- Reviewer access is limited to approved audit roles.
- No raw token, secret, email or unapproved PII appears in event data.
- Cross-tenant membership changes are represented by one platform event with an explicit affected-tenant scope.

## 6. Approval gates

Before creating a migration, owner must approve:
- final table and field contract;
- whether issuer/subject fingerprints use an environment-managed HMAC key and its rotation policy;
- maintenance and reviewer role ownership;
- retention duration and legal/operational hold requirements;
- approved ticket/approver reference format.

**Exit condition:** approved schema contract, migration review, real-role privilege tests, atomicity tests and lifecycle runbook updated to require this event. Until then, identity lifecycle mutations remain prohibited.
