# Phase 6.1.14 — Identity and Tenant Security Review

**Review baseline:** `feature/phase-6-1-13-local-staging-rehearsal`  
**Review date:** 2026-12-18  
**Scope:** OIDC/JWT verification, local identity mapping, tenant context, RBAC, RLS boundary, resource authorization and operational controls.  
**Disposition:** Findings recorded; no production approval.

## 1. Verified implementation

The reviewed branch contains the following implementation:

- OIDC verifier uses `jose` remote JWKS verification and restricts algorithms to ES256, RS256 and EdDSA.
- Issuer, audience, expiration and subject are validated.
- Local identity is provisioned explicitly; arbitrary valid external subjects are not auto-created.
- `withTenantContext` checks active local user, active tenant membership and role permission before setting transaction-local `app.tenant_id`.
- Tenant resource work and audit writes use the same checked-out PostgreSQL connection and transaction.
- Farm/plot and cultivation routes include tenant predicates and parent-resource ownership checks.
- Existing PostgreSQL integration coverage exercises membership denial, role denial, cross-tenant object access, connection reuse and audit writes.

These are implementation facts, not a declaration that the complete production security gate has passed.

## 2. Findings and required actions

### F-01 — Local identity key omits issuer

**Severity:** High before multi-issuer support or identity-provider migration.  
**Evidence:** Migration 0001 defines `app_users.auth_subject TEXT NOT NULL UNIQUE`. The verifier returns both `subject` and `issuer`, but identity and tenant middleware query `app_users` using `auth_subject = subject` only.

OIDC's stable external principal is the issuer/subject pair `(iss, sub)`. A subject value is not globally unique across issuers. Reusing a subject after changing the configured issuer could bind a new provider principal to an old local account if the values collide.

**Required action:** design a forward-only migration to store issuer explicitly and enforce uniqueness on `(auth_issuer, auth_subject)`. Define a controlled backfill/relink procedure for existing users; do not guess historical issuer provenance. Update identity lookup, tenant middleware, bootstrap RLS policy, fixtures and integration tests together. Keep multi-issuer support disabled until this gate passes.

### F-02 — RLS self-read policy follows subject only

**Severity:** High, coupled to F-01.  
**Evidence:** Migration 0007's `app_users_self_read` policy compares `auth_subject` with transaction-local `app.auth_subject` only.

**Required action:** update the trusted transaction context and RLS policy to bind both verified issuer and subject. Add negative tests proving that the same `sub` from a different issuer cannot resolve or read the existing local account.

### F-03 — JWKS and OIDC negative-path coverage is incomplete

**Severity:** Medium.  
**Evidence:** current OIDC test covers valid signature, wrong audience and expiry. The implementation uses a remote JWKS cache with timeout/cooldown/cache-age settings and rejects non-HTTPS remote URLs except loopback development.

**Required action:** test unknown `kid`, key rotation, malformed JWKS, JWKS timeout/unavailability, malformed compact JWT, missing required claims, unsupported algorithm, oversized bearer header and environment configuration changes. Confirm operational behavior distinguishes invalid credentials from identity-provider/JWKS availability failures without leaking token material.

### F-04 — Identity-provider egress trust is configuration-dependent

**Severity:** Medium.  
**Evidence:** `AUTH_JWKS_URL` is environment configuration, not request input. Production validation requires HTTPS but does not itself constrain the destination to a provider-specific host allowlist.

**Required action:** document and enforce deployment egress restrictions for the configured JWKS host; prohibit user-controlled configuration and redirects to untrusted destinations. Do not expose a runtime endpoint that can mutate OIDC configuration.

### F-05 — Operational abuse controls are not yet demonstrated

**Severity:** Medium.  
**Evidence:** reviewed route registration does not demonstrate an authentication-specific rate limit or production request tracing/metrics.

**Required action:** define limits by IP and authenticated principal with safe handling for shared NAT/mobile networks; instrument authentication failures, authorization denials, JWKS failures and tenant request latency. Never log bearer tokens or raw secrets.

### F-06 — Farm-level assignment scope is not represented in current RBAC

**Severity:** Medium; product-policy decision required before delegated access expands.  
**Evidence:** permission checks currently grant role permissions at tenant level. Resource handlers verify that a farm/plot belongs to the authorized tenant, but no per-farm membership/assignment policy is visible in the reviewed authorization model.

**Required action:** decide whether tenant roles intentionally grant access to all farms in a tenant. If not, add explicit farm/resource scopes and negative tests before exposing delegated farm access. Do not imply that tenant RBAC already provides farm-level least privilege.

## 3. Required test matrix

| Area | Positive case | Negative case |
|---|---|---|
| JWT | trusted issuer, audience, signature and expiry | wrong issuer/audience, expired, malformed, unsupported algorithm |
| JWKS | valid key and rotated key | unknown key ID, unreachable endpoint, malformed response |
| Identity | provisioned active account | unknown, disabled, same subject under another issuer |
| Membership | active member in active tenant | no membership, suspended membership, inactive tenant |
| RBAC | each allowed role/permission pair | every denied role/permission pair and unknown role |
| Resource scope | resource owned by selected tenant | guessed foreign tenant resource ID |
| RLS | tenant context on authorized transaction | absent context, wrong tenant, pooled connection reuse |
| Audit | mutation and audit append commit atomically | mutation rollback leaves no audit event; runtime cannot rewrite audit history |
| Abuse controls | normal request volume | burst traffic, repeated invalid tokens, provider outage |

## 4. Exit criteria

- [ ] Issuer-aware identity schema, controlled backfill and RLS policy are implemented.
- [ ] Same-sub/different-issuer isolation tests pass.
- [ ] OIDC/JWKS negative-path tests pass.
- [ ] All tenant-owned tables are tested with a non-owner runtime role and absent context.
- [ ] Farm-level access policy is explicitly decided and implemented or explicitly declared tenant-wide.
- [ ] Rate limiting, safe telemetry and operational runbook are reviewed.
- [ ] Database migration rehearsal and full API integration workflows pass.
- [ ] Security review has no unresolved High/Critical finding.

## 5. Change-control boundary

This review does not modify any live database, create a Supabase project, configure an identity provider, deploy an API or merge a pull request. Schema changes affecting identity keys require a dedicated migration and data-relink design. Production changes remain blocked until the exit criteria and owner approval are satisfied.
