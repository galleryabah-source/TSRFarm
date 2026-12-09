# Security and Privacy Baseline

**Status:** Required design baseline

## 1. Objectives
- Prevent cross-tenant access.
- Protect accounts, images, farm locations and operational data.
- Define trust boundaries for AI and IoT integrations.
- Preserve traceability for administrative and agronomic decisions.
- Support investigation and recovery.

## 2. Identity and access
- Use secure, maintained authentication/session components.
- Require verified tenant membership.
- Enforce least privilege and scoped permissions.
- Require MFA for platform administrators; recommend it for tenant owners.
- Revoke sessions/device credentials when access is removed.
- Never trust client-supplied tenant_id, role or resource scope.

## 3. Database isolation
- Separate migration owner and runtime roles.
- Runtime role must not own protected tables or have BYPASSRLS.
- Apply RLS to tenant-owned tables.
- Resolve active memberships before selecting a tenant using a trusted, transaction-local authenticated subject context; then set tenant context transaction-locally.
- Restrict user-profile reads to the authenticated subject and deny ordinary runtime writes to identity records.
- Keep audit logs append-only for application runtime roles (SELECT/INSERT only).
- Use composite foreign keys.
- Test missing context, pooled connections, joins, exports, jobs and admin paths.
- Audit privileged support access.

## 4. API
- Validate request payloads and identifiers.
- Rate-limit by account, tenant and expensive endpoint.
- Use idempotency for retryable mutations, payment webhooks and telemetry.
- Prevent insecure direct object references.
- Protect cookie-session APIs against CSRF.
- Apply secure CORS and headers.
- Do not expose stack traces, secrets or unnecessary internal data.

## 5. Media
- Allowlist formats and validate file signatures.
- Limit size and decompression.
- Generate random object keys.
- Scan/process in isolated workers.
- Serve private media through short-lived authorized URLs.
- Strip unnecessary EXIF/location metadata according to consent and product need.
- Preserve original checksum and processing lineage.

## 6. AI and privacy
- Minimize personal/sensitive data sent to providers.
- Review provider retention and training terms.
- Scope retrieval to authorized tenant/context.
- Treat uploaded files and retrieved content as untrusted.
- Validate model output against strict schemas.
- Enforce quotas and cost controls.
- Keep necessary model lineage without retaining unnecessary prompt content.
- Prevent prompt injection from changing safety policy.
- Escalate uncertain/high-impact cases to qualified review.

## 7. IoT
- Unique device identities and credentials.
- TLS where supported.
- Credential rotation/revocation.
- Per-device topic authorization.
- Payload and rate limits.
- Replay/duplicate detection.
- Firmware update policy and physical compromise assumptions.
- No unauthenticated public broker.

## 8. Secrets and infrastructure
- Never commit secrets or production .env files.
- Use protected secret storage.
- Keep database/cache/broker/admin ports private.
- Patch dependencies and base images.
- Use non-root containers where feasible.
- Set resource limits, health checks and log redaction.

## 9. Audit and incident response
Record actor, tenant, action, target, timestamp, request/correlation ID and material before/after state for critical events. Protect audit records from routine modification. Define containment, recovery, notification and postmortem procedures.

## 10. Backup and privacy lifecycle
- Define RPO/RTO.
- Encrypt backups and restrict access.
- Test restore on a documented schedule.
- Define retention for observations, telemetry, images, AI payloads and logs.
- Support tenant export/deletion subject to applicable legal and contractual retention.
- Document data processors/subprocessors.

## 11. Release gates
- Tenant-isolation tests pass.
- Secret and dependency scanning pass.
- No unresolved critical/high vulnerability without approved exception.
- Upload validation tested.
- Webhook authentication/idempotency tested.
- Backup restore demonstrated.
## 12. Tenant API implementation status

The first authenticated farm/plot API vertical slice implements:
- OIDC/JWT signature, issuer, audience, expiry and subject verification.
- Local active-user mapping and active tenant-membership resolution.
- A fixed, fail-closed role permission matrix for farm and plot operations.
- Transaction-local `app.auth_subject` and `app.tenant_id` on the same PostgreSQL connection as protected queries.
- RLS-backed tenant reads/writes and append-only audit inserts.
- Plot archival rather than destructive deletion.
- CI integration against a restricted, non-owner runtime login role, including a one-connection pool reuse check across different tenants.

Remaining production release gates include external auth-provider configuration, MFA policy, invitation/provisioning workflows, rate limiting, secure CORS/headers, request tracing, secret/dependency scanning, backup/restore evidence and operational monitoring. The CI login role and its password are test-only fixtures and must never be reused in any deployed environment.
