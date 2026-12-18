# Phase 6.1.18 — Production Security Gate and Release Evidence

**Status:** gate specification only; production remains BLOCKED.
**No deployment, DNS change, Cloudflare configuration, remote Supabase mutation or paid service is authorized.**

## Gate A — Application and identity

- [ ] Phase 6.1.14 issuer-aware identity migration reviewed and rehearsed.
- [ ] Legacy identity inventory and any required one-by-one relinking have approved evidence.
- [ ] Phase 6.1.17 platform identity audit schema contract is approved and migrated.
- [ ] Identity lifecycle mutations append immutable platform audit events atomically; maintenance/reviewer roles pass real-role privilege tests.
- [ ] OIDC issuer, audience and JWKS destination are deployment-controlled.
- [ ] JWKS redirects, DNS resolution, private/link-local destination access and TLS certificate validation are tested.
- [ ] Invalid token and JWKS outage are distinguishable in safe operational telemetry.
- [ ] Token lifetime, provider revocation and local disable semantics are documented.

## Gate B — Tenant and resource authorization

- [ ] Phase 6.1.16 route/table inventory reconciled against every migration and route.
- [ ] Farm scope policy is explicitly approved and implemented.
- [ ] Non-owner runtime role has no BYPASSRLS, ownership, DDL or audit rewrite privileges.
- [ ] RLS and object-level negative tests pass for every tenant-owned table.
- [ ] Authorization, mutation and audit write share one transaction/connection.

## Gate C — Abuse protection and observability

- [ ] Phase 6.1.15 request correlation and log redaction tests pass.
- [ ] Actual deployment topology is known.
- [ ] Multi-instance rate limiting uses an approved shared store or equivalent trusted edge enforcement.
- [ ] Process-local limits are never presented as cluster-wide protection.
- [ ] Alert thresholds, event retention and incident response ownership are documented.
- [ ] Health/readiness endpoints are not used as a substitute for monitoring.

## Gate D — Network, secrets and runtime

- [ ] TLS termination, secure headers, CORS and trusted proxy addresses reviewed.
- [ ] Forwarded headers are trusted only from explicitly approved proxy addresses.
- [ ] Database TLS and network access restrictions verified.
- [ ] Runtime, migration and worker credentials are separate.
- [ ] No secret appears in browser bundles, logs, CI output or repository history.
- [ ] Dependency, container and secret-scanning checks pass.
- [ ] CI tokens and workflow permissions follow least privilege.

## Gate E — Data resilience and operations

- [ ] Dedicated TSRFarm database target confirmed; unrelated projects are prohibited.
- [ ] Backup schedule, encryption, retention and access policy approved.
- [ ] Restore rehearsal succeeds and produces measured RPO/RTO.
- [ ] Migration forward/rollback or recovery notes reviewed.
- [ ] Incident, credential rotation, provider outage and data restoration runbooks reviewed.
- [ ] Operational owner and escalation path assigned.

## Required release evidence bundle

1. Reviewed PR URL and exact immutable commit SHA.
2. API build, unit and PostgreSQL integration results.
3. Database migration, RLS and restricted-runtime-role results.
4. Browser/offline-sync E2E results.
5. Disposable staging rehearsal transcript and cleanup evidence.
6. Security finding register with severity, owner and disposition.
7. Deployment topology, TLS, egress, proxy and secret-handling evidence.
8. Backup/restore rehearsal evidence and measured RPO/RTO.
9. Explicit approval to merge.
10. Separate explicit approval to deploy.

## Release decision

Any unchecked mandatory item is a release blocker. A green CI run does not authorize a merge, remote database mutation or deployment. Production release requires explicit owner sign-off after the evidence bundle is complete.
