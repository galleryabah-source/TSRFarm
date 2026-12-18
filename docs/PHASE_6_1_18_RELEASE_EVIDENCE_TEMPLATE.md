# Phase 6.1.18 — Production Security Release Evidence Template

**Status:** Template only; not evidence of a passed gate.  
**Release decision:** BLOCKED until every applicable section is completed and reviewed.

This record is completed for one exact candidate commit. Do not reuse evidence across commits unless the reviewer verifies that the tested tree is identical.

## 1. Candidate identity

| Field | Value |
|---|---|
| Repository | `galleryabah-source/TSRFarm` |
| PR | #24 (draft; review only) |
| Candidate branch | `<branch>` |
| Commit SHA | `<full-sha>` |
| Base branch / SHA | `<branch> / <full-sha>` |
| Evidence captured at (UTC) | `<timestamp>` |
| Reviewer | `<name/role>` |
| Decision owner | `<name/role>` |

## 2. CI and test evidence

Record exact run URLs and conclusions. A queued, skipped, cancelled, stale, or missing workflow is not a pass.

| Check | Run URL | Tested SHA | Conclusion | Notes |
|---|---|---|---|---|
| API build / unit / integration | `<url>` | `<sha>` | PENDING | |
| Browser / offline-sync E2E | `<url>` | `<sha>` | PENDING | |
| PostgreSQL migration / RLS | `<url>` | `<sha>` | PENDING | |
| Disposable staging rehearsal | `<url>` | `<sha>` | PENDING | |
| Dependency / secret scan | `<url>` | `<sha>` | PENDING | |

## 3. Authorization and database controls

- [ ] Every tenant-owned table is listed in the authorization matrix.
- [ ] Every route and sync mutation has an explicit tenant/resource authorization path.
- [ ] Tests cover missing tenant context, inactive membership, unknown role and cross-tenant IDs.
- [ ] Parent/child identifiers are checked together; mismatched parent IDs fail closed.
- [ ] Denied writes cause no domain mutation and no misleading success audit event.
- [ ] RLS tests run under the actual non-owner runtime role.
- [ ] Runtime role cannot bypass RLS, own protected tables, or rewrite/delete immutable audit records.
- [ ] Migration and runtime credentials are separate.
- [ ] Connection-pool reuse is tested after both commit and rollback.

Attach test URLs, SQL role evidence and migration rehearsal logs:
- Evidence: `<links>`
- Exceptions: `<none or documented exception with owner and expiry>`

## 4. Identity and abuse controls

- [ ] OIDC issuer, audience and JWKS destinations are deployment-controlled and validated.
- [ ] JWKS redirects and outbound network access cannot reach untrusted or private destinations.
- [ ] Identity key is issuer + subject; email is not used as proof of account ownership.
- [ ] Disabled users and suspended memberships are denied on the next API authorization.
- [ ] Identity lifecycle mutations have an approved immutable platform audit design and atomic audit writes.
- [ ] Request IDs are server-generated and present on success and error responses.
- [ ] Logs redact credentials, tokens, cookies, secrets and sensitive request content.
- [ ] Rate-limit storage scope matches the deployment topology; process-local limits are not described as global.
- [ ] Trusted proxy hops and client-IP derivation are explicitly documented and tested.

## 5. Deployment and operations

- [ ] Deployment topology, TLS termination, trusted proxy and CORS allowlist are reviewed.
- [ ] Required secrets are managed outside source control and client bundles.
- [ ] Health/readiness checks and actionable alert thresholds are configured.
- [ ] Incident, provider-compromise, credential-rotation and recovery runbooks have owners.
- [ ] Backup schedule, retention, RPO and RTO are approved.
- [ ] Restore rehearsal completed against an isolated target; record duration and integrity checks.
- [ ] Capacity, connection-pool and rate-limit assumptions are tested for the intended deployment.
- [ ] No unrelated Supabase project, production dataset or personal workstation is used as an implicit deployment target.

## 6. Risk register

| ID | Severity | Finding / impact | Mitigation | Owner | Expiry / retest |
|---|---|---|---|---|---|
| R-001 | `<P0–P3>` | `<finding>` | `<mitigation>` | `<owner>` | `<date>` |

No P0/P1 finding may remain open for release. Any accepted exception must include an accountable owner, expiry date and compensating control.

## 7. Explicit approvals

| Decision | Approver | Evidence / timestamp |
|---|---|---|
| Farm assignment semantics | PENDING | |
| Platform identity audit schema and key/retention policy | PENDING | |
| Proxy topology and rate-limit enforcement model | PENDING | |
| Production infrastructure and secrets handling | PENDING | |
| Merge to `main` | NOT AUTHORIZED | |
| Production deployment | NOT AUTHORIZED | |

Merge approval and deployment approval are separate decisions. A green CI result does not grant either approval.

## 8. Final disposition

Select exactly one after review:

- `BLOCKED` — missing evidence, unresolved policy, failed checks or unmitigated risk.
- `REVIEW-READY` — evidence complete for independent review; no release authorization implied.
- `APPROVED FOR MERGE` — explicit owner approval recorded; deployment still not authorized.
- `APPROVED FOR DEPLOYMENT` — separate deployment approval and all production prerequisites recorded.

**Current disposition: BLOCKED.**
