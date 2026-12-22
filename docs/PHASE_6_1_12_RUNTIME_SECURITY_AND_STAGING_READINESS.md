# Phase 6.1.12 — Runtime Security Evidence and Staging Readiness Gate

- **Status:** CI verified; remote staging rollout blocked pending explicit environment and cost approval.
- **PR:** #20 (Draft)
- **Verified commit:** `7a16074c4fc8955c1061796f65d1828fde1f752c`
- **Date:** 2026-12-18

## 1. CI evidence

The following GitHub Actions runs completed successfully for the verified commit:

| Workflow | Event | Run ID | Result |
|---|---|---:|---|
| Database checks | push | 50186026033 | success |
| Database checks | pull_request | 50186031395 | success |
| API checks | push | 50186026069 | success |
| API checks | pull_request | 50186031381 | success |

Coverage includes schema-aware migration execution, RLS smoke checks, actual restricted PostgreSQL login verification, API build/unit tests, PostgreSQL API integration, and Browser Sync Playwright E2E.

## 2. Runtime security controls verified in CI

- Actual login identity is `app_runtime_ci`; tests do not rely only on `SET ROLE`.
- Runtime login is not superuser and cannot bypass RLS, create databases, create roles, or replicate.
- Runtime role has `USAGE`, not `CREATE`, on `tsrfarm`.
- Runtime connection search path resolves application relations only through `tsrfarm`; it excludes `public`.
- Runtime login cannot access the isolated public-schema probe.
- Tenant RLS denies access when tenant context is absent.
- API authorization rejects a user without membership in the requested tenant.
- API integration verifies that Alpha cannot access Beta's tenant endpoint (403).
- API integration now also verifies object-level isolation: Alpha cannot read or write plots through Beta's farm ID while requesting Alpha's tenant path (404).
- A single-connection API pool is reused across Alpha and Beta requests to detect leaked transaction-local tenant context.
- Viewer role cannot perform farm writes.

## 3. Staging readiness checklist

### Repository and CI
- [x] Schema isolation migrations and runtime search path are implemented.
- [x] Database CI passes on the verified commit.
- [x] API CI passes on the verified commit.
- [x] Restricted runtime login smoke test passes.
- [x] Tenant membership, role authorization, RLS, and IDOR/BOLA tests pass.
- [x] Browser Sync E2E passes.
- [ ] PR #20 reviewed and explicitly approved for merge.
- [ ] PR #19 staging acceptance evidence completed before the dependent UI rollout.

### Remote environment
- [ ] User selects and approves the exact remote staging project.
- [ ] Cost for any new Supabase project is checked and explicitly accepted before project creation.
- [ ] Target project region, network reachability, connection mode, and pool budget are confirmed.
- [ ] Backup/export is created and its restore viability is verified.
- [ ] Migration ledger and schema drift are reviewed against the exact release commit.
- [ ] Runtime login is provisioned separately from migrations and secrets are stored in an approved server-side secret store.
- [ ] Post-migration role, ACL, RLS, Data API exposure, and cross-tenant tests are executed against the actual target.
- [ ] API health, authentication, tenant access denial, and sync behavior are verified in staging.

## 4. Hard blockers and safety boundaries

- Do not merge PR #20 without explicit user approval.
- Do not deploy or apply domain migrations to remote databases at this gate.
- Do not create a new Supabase project until its exact cost is known and accepted by the user.
- The existing `galleryabah.tsrfarm` schema is a private logical namespace in a shared project, not an isolated staging environment. It remains private and empty.
- Do not use `MTA DETENI` as a TSRFarm environment.
- Never put runtime passwords, service-role keys, or database connection strings in source control, browser bundles, chat, or CI logs.
- Do not use a CI credential in any remote environment.

## 5. Gate decision

**CI security gate: PASS** for commit `7a16074c4fc8955c1061796f65d1828fde1f752c`.

**Remote staging readiness: NOT YET APPROVED.** The repository evidence is ready for operational review, but remote environment selection, backup/restore evidence, credential provisioning, and explicit rollout approval remain outstanding.

This document records readiness evidence only. It does not authorize merge, remote migration, project creation, or deployment.
