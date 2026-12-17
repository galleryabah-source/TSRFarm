# Phase 6.1.13 — Local Staging Environment and Migration Rehearsal

- **Status:** Implementation draft; execution evidence pending on the operator's Ubuntu workstation.
- **Base:** Phase 6.1.12 schema-isolation branch.
- **Scope:** Disposable local PostgreSQL rehearsal only.
- **Date:** 2026-12-18

## 1. Objective

Provide one repeatable command to validate the current database migration sequence, restricted runtime identity, schema isolation, RLS smoke tests, encyclopedia seed set, and API PostgreSQL integration tests against a fresh disposable PostgreSQL instance.

This is a local rehearsal, not a hosted staging deployment and not authorization to apply migrations to any shared or production database.

## 2. Implementation

Run from the repository root:

```bash
bash scripts/staging/rehearse-local-postgres.sh
```

The script:

1. Requires Docker, OpenSSL, Node.js 22+, and npm.
2. Starts a fresh `postgres:16` container with an ephemeral host port bound only to `127.0.0.1`.
3. Creates the private `tsrfarm` schema and CI-compatible Supabase role placeholders.
4. Applies migrations 0001–0006, provisions the restricted test runtime identity, then applies migrations 0007–0010 in the same order as the database CI workflow.
5. Waits for a successful SQL query against the target database (not only a `pg_isready` response), then runs lifecycle, offline-sync, tenant RLS, knowledge-maintenance, actual restricted-login security, and schema-isolation smoke tests.
6. Loads the local encyclopedia seeds and API integration fixtures, then runs the offline encyclopedia smoke test.
7. Installs API dependencies without creating or changing a package lock and runs the API test suite against the disposable database.
8. Stops and removes the container on normal exit, error, or interrupt.

The PostgreSQL password is generated for this run and is not written to repository files. The CI-only runtime password is used only inside this disposable database and must never be reused remotely.

## 3. Safety boundaries

- The script contains no Supabase URL, project reference, API key, or remote connection path.
- It does not read `.env` or `.env.local`.
- The only published database port is loopback-bound to `127.0.0.1` and selected ephemerally by Docker.
- The database container is disposable; all test data is destroyed at exit.
- No Cloudflare Tunnel is needed. Do not expose PostgreSQL through a tunnel or public interface.
- Do not point this rehearsal at `galleryabah`, `MTA DETENI`, or any remote database.
- Do not add production credentials to environment variables, shell history, CI, or source control.
- The script does not merge PR #19/#20, deploy an application, create a Supabase project, or change remote schema/data.

## 4. Preconditions and operator procedure

On the Ubuntu workstation:

```bash
docker --version
docker info
node --version
npm --version
openssl version
```

Node.js must be version 22 or newer. Ensure the Docker daemon is running and that the workstation has enough disk space to pull the PostgreSQL image and install API dependencies.

Then run the rehearsal command from the repository root. Review the complete terminal output and verify that the final success line appears. If any command fails, the script exits non-zero and removes the container; preserve the failing output for diagnosis before retrying.

To verify cleanup:

```bash
docker ps -a --filter name=tsrfarm-rehearsal
```

No matching container should remain after the script exits.

## 5. Acceptance evidence

Record the following in the PR or staging evidence log after execution:

| Evidence | Acceptance |
|---|---|
| Docker isolation | Container uses PostgreSQL 16 and loopback-only ephemeral port |
| Migration order | Migrations 0001–0010 all apply from an empty database |
| Role security | Actual `app_runtime_ci` login smoke test passes |
| Schema isolation | Application objects resolve in `tsrfarm`, not `public`; runtime has USAGE but not CREATE; Data API roles have no schema access |
| RLS | Tenant RLS and lifecycle/offline schema smoke tests pass |
| Encyclopedia | Local seeds load and encyclopedia smoke test passes |
| API integration | API test suite passes against this disposable database |
| Cleanup | Container is removed after completion |
| Remote safety | No remote database, Supabase project, or Cloudflare endpoint is contacted |

A successful local run is necessary evidence, but it does not establish remote staging readiness. Remote staging still requires an explicitly selected environment, cost approval if a new Supabase project is needed, backup/restore evidence, migration-ledger review, and explicit operational approval.

## 6. Known limits

- The script rehearses PostgreSQL migrations and API integration locally; it does not validate real Supabase Auth/OIDC configuration, hosted pooler behavior, browser login, Cloudflare routing, mobile installation, or physical IoT devices.
- The local `anon`, `authenticated`, and `service_role` roles are placeholders for schema ACL/RLS testing, not a complete Supabase Auth emulator.
- It uses the same migration ordering as the current CI workflow. Keep both lists synchronized when adding migrations, or move the canonical migration manifest into a shared script in a later hardening change.
- The container image tag defaults to `postgres:16`, matching the repository CI service image. It can be overridden with `TSRFARM_PG_IMAGE` for controlled compatibility testing.

## 7. Gate decision

**Implementation:** Draft for review.

**Execution:** Pending operator run on the Ubuntu workstation.

**Remote staging:** HOLD. This phase does not authorize remote migration, new project creation, merge, or deployment.
