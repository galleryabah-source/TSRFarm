# TSRFARM Security Hardening Program — Phases 6.1.15–6.1.18

**Baseline:** Phase 6.1.14 issuer-aware identity branch  
**Execution branch:** `feature/phase-6-1-15-18-security-hardening`  
**Status:** Architecture and acceptance plan; implementation gates remain open  
**Production posture:** BLOCKED — no merge, live database mutation, provider configuration or deployment is authorized.

## Objective

Close the security gaps recorded by Phase 6.1.14 in four coordinated work packages while retaining independent review and acceptance gates. The work packages may proceed in one review train, but a later phase must not be treated as passed merely because an earlier phase is green.

## Non-negotiable controls

- Fail closed for authentication, membership, resource authorization and missing tenant context.
- Preserve transaction-local PostgreSQL context and same-connection authorization/resource/audit transactions.
- Never log bearer tokens, cookies, authorization headers, OIDC secrets, raw claims or full request bodies.
- No user-controlled OIDC issuer/JWKS configuration and no arbitrary URL fetching.
- No production migration or data backfill in this program.
- No Supabase project creation, paid dependency, external telemetry vendor or new hosting dependency.
- No merge to `main` without explicit owner approval.
- Every schema change is forward-only, has rollback/recovery notes and runs against disposable PostgreSQL in CI.
- Any rate limit must document its storage scope. An in-memory limiter is process-local and is not represented as cluster-wide protection.

## Phase 6.1.15 — API Abuse Protection and Safe Observability

### Scope
1. Establish request correlation using a server-generated request ID. Accept a caller-supplied correlation ID only after strict length/character validation, and never use it as an authentication principal.
2. Define rate-limit classes for unauthenticated endpoints, OIDC/JWKS-dependent authentication paths, tenant reads, tenant writes and offline sync.
3. Key authenticated limits by stable local user ID only after verified identity; key pre-authentication limits by normalized client network identity under an explicit trusted-proxy policy.
4. Return deterministic 429 responses and standard rate-limit metadata without disclosing internal counters or identity details.
5. Add structured security events for authentication failure, authorization denial, rate-limit rejection, JWKS availability failure and unexpected server error.
6. Ensure log redaction is tested, including thrown errors and request serialization.

### Required design decisions before implementation
- Determine whether deployment is single-instance or multi-instance. Do not use an in-memory store as a global limiter.
- If no shared datastore is approved, use conservative process-local limits only as a documented defence-in-depth layer and retain upstream edge limits as a deployment prerequisite; do not claim distributed enforcement.
- Trust forwarded IP headers only when the proxy topology and allowed proxy addresses are explicitly configured. Default to not trusting arbitrary forwarded headers.
- Keep health/readiness probes outside user-facing quotas but protect them at the network edge if publicly reachable.

### Acceptance tests
- Burst tests produce deterministic 429 and recover after the configured window.
- Caller-controlled `X-Forwarded-For` cannot bypass or poison limits when proxy trust is disabled.
- Authenticated and unauthenticated buckets are isolated.
- Correlation IDs are present on success and error responses.
- Logs contain request ID, route template, status, latency and safe event code; logs do not contain Authorization, Cookie, access token, refresh token, OIDC client secret or raw body.
- JWKS outage is distinguishable operationally from invalid credentials without leaking provider internals.
- API build, unit, PostgreSQL integration, browser/offline-sync E2E and disposable staging rehearsal pass.

## Phase 6.1.16 — Farm/Plot Resource Authorization

### Scope
- Inventory every tenant-owned table and every route that accepts tenant, farm, plot, cycle, observation, media or sync identifiers.
- Trace each resource through its parent chain and enforce tenant ownership in the same SQL statement/transaction that reads or mutates it.
- Define explicit assignment semantics for delegated users. Tenant-level role permissions must not be described as farm-level least privilege.
- Add farm assignment policy only after the product owner confirms whether roles are tenant-wide or assignment-scoped. Until then, do not expand delegated access.
- Ensure list, detail, create, update, archive, delete and sync conflict paths apply the same policy.
- Enforce parent/child tenant consistency with database constraints where structurally possible.

### Acceptance tests
- Build a role × permission × resource-scope matrix, including unknown roles and inactive memberships.
- Test guessed foreign farm/plot/cycle/observation IDs for reads and writes.
- Test mismatched parent IDs, tenant IDs and child references.
- Test absent/wrong tenant context under the actual non-owner runtime database role.
- Test pooled connection reuse after both commit and rollback.
- Verify denied operations create no partial mutation and no misleading success audit event.
- All route families and tenant-owned tables are enumerated; no unreviewed route remains.

### Explicit unresolved policy
Whether `farm_manager`, `agronomist` and `field_worker` roles are tenant-wide or restricted to assigned farms is a product-owner decision. No default is silently selected by this plan. Until decided, delegated farm access remains gated.

## Phase 6.1.17 — Identity Lifecycle and Access Revocation

### Scope
- Specify audited operator workflows for provisioning, verified relinking, disabling/deprovisioning and access revocation.
- Require issuer + subject pair as the external identity key; email is display/contact metadata and never sufficient proof for account linking.
- Preserve one-user-at-a-time legacy relinking with evidence, approval, before/after values and immutable audit event.
- Define immediate local account disable and membership suspension semantics.
- Define token revocation limitations: locally disabling the user/membership blocks API authorization on the next request, but a self-contained JWT may remain cryptographically valid until expiry unless introspection/denylist is explicitly implemented.
- Define emergency provider compromise procedure: stop accepting affected issuer/key material through controlled deployment configuration, rotate credentials/keys with evidence, and review affected sessions.
- No runtime endpoint may mutate issuer, audience, JWKS URL, role, or tenant membership without an explicitly authorized administrative workflow.

### Acceptance tests
- Unknown identity cannot self-provision.
- Email collision does not link accounts.
- Same subject under different issuers remains distinct.
- Disabled user and suspended membership are denied on the next API request.
- Relinking requires exact issuer/subject evidence and affects exactly one row.
- Duplicate relink, stale evidence, wrong issuer, and ambiguous target fail without mutation.
- Provision/relink/disable/revoke events are append-only and atomic with state changes.
- API responses and logs do not expose provider tokens or secret configuration.

## Phase 6.1.18 — Production Security Gate

### Required controls
- TLS termination and trusted-proxy topology documented; secure headers and CORS allowlist reviewed.
- OIDC issuer/audience/JWKS values are deployment-controlled, validated and pinned to approved provider destinations.
- Outbound egress allows only required provider destinations; redirect behavior is tested and cannot redirect JWKS retrieval to an untrusted host or private network.
- Runtime database role is non-owner, least privilege and unable to bypass RLS or rewrite audit history.
- Migration role is separate from runtime role; credentials are never embedded in client bundles or logs.
- Backup schedule, retention, restore test, RPO/RTO and responsible operator documented before production data.
- Structured logs, health/readiness, alert thresholds, incident runbooks and security event retention reviewed.
- Rate-limit topology and capacity assumptions are proven for actual deployment topology.
- Dependency and container vulnerability checks, secret scanning and CI permissions reviewed.
- No production exposure until all preceding phases and owner sign-off pass.

### Release evidence bundle
1. Exact commit SHA and reviewed PR.
2. Database checks and migration rehearsal result.
3. API build/unit/integration results.
4. Browser/offline-sync E2E result.
5. Runtime-role/RLS smoke results.
6. Security test matrix and unresolved finding register.
7. Deployment topology, TLS/egress and secrets handling evidence.
8. Backup/restore evidence and operational runbooks.
9. Explicit owner approval for merge and separate approval for deployment.

## Cross-phase execution order

| Work package | Can overlap | Hard dependency |
|---|---|---|
| 6.1.15 abuse protection | Observability and policy design | Proxy topology and limiter storage decision before claiming enforcement |
| 6.1.16 resource authorization | Route inventory and negative test design | Owner decision on tenant-wide vs farm-assignment semantics |
| 6.1.17 identity lifecycle | Runbook and test fixture design | Issuer-aware identity schema from 6.1.14 |
| 6.1.18 production gate | Evidence collection and threat-model review | 6.1.15–6.1.17 accepted; all release evidence complete |

## Current blockers

- Phase 6.1.14 PR #22 and prerequisite PR #21 remain Draft and unmerged.
- Legacy identity relinking has been documented but not executed.
- Farm assignment policy remains unresolved.
- Production proxy topology, JWKS egress policy, limiter storage topology, backup/restore target and deployment environment are not approved.
- Therefore this program is a review train, not production authorization.
