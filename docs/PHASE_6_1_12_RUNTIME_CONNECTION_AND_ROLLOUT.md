# Phase 6.1.12 — Runtime Connection and Rollout Contract

- **Status:** Proposed for operational review
- **Date:** 2026-12-17
- **Scope:** Production Fastify API connection contract and safe rollout prerequisites
- **Related:** ADR-0001, PR #20

## 1. Runtime architecture

The Fastify API is the only application component permitted to connect directly to PostgreSQL. Browser and mobile clients must call the Fastify API; they must not receive a PostgreSQL connection string, database password, service-role key, or elevated Supabase credential.

The API pool pins its PostgreSQL startup search path to `tsrfarm`. It deliberately excludes `public`, so a missing TSRFarm relation cannot silently resolve to a same-named object belonging to another application. PostgreSQL resolves built-in objects through `pg_catalog` implicitly.

The runtime role must inherit the restricted `app_runtime` group. It must not own application relations, bypass RLS, create schemas/objects, create roles/databases, or replicate.

## 2. Connection mode decision

Choose the connection method from the actual network location of the deployed Fastify process:

| API network | Preferred connection | Notes |
|---|---|---|
| Persistent backend with IPv6 reachability | Direct PostgreSQL | Best fit for a long-lived Node.js `pg.Pool`. |
| Persistent backend on IPv4-only network | Supabase shared pooler, session mode | Use the session-mode endpoint; it supports session-level connection settings. |
| Short-lived serverless/edge runtime | Shared pooler, transaction mode | Use only after validating transaction-pooling compatibility with the application connection lifecycle. |

Do not guess the pooler hostname, port, or credentials. Copy the exact connection details from the Supabase Dashboard **Connect** dialog for the selected mode. For the shared pooler, a custom database role uses the username form `[ROLE].[PROJECT_REF]`.

The current API uses a persistent Node.js `pg.Pool` with a maximum of 10 connections. Reassess that limit against the actual project connection budget and other applications sharing the database before production activation.

## 3. Runtime role provisioning — manual, not migration-owned

The migration owner applies the schema migrations. Runtime login credentials are provisioned separately and must never be embedded in a committed migration or CI fixture.

After confirming that `app_runtime` exists and has passed the least-privilege checks, create a dedicated login role using the SQL Editor or a trusted administrative PostgreSQL session:

```sql
CREATE ROLE tsrfarm_api_login
  LOGIN INHERIT
  NOSUPERUSER NOBYPASSRLS
  NOCREATEDB NOCREATEROLE
  NOREPLICATION;

GRANT app_runtime TO tsrfarm_api_login;
```

Set the password interactively with psql's `\\password tsrfarm_api_login` command, or through an approved secrets workflow. Do not place the password in source control, chat, SQL migration files, CI logs, or shell command arguments.

Before granting the role to an API process, verify:

- `tsrfarm_api_login` is not a superuser and has no `BYPASSRLS`, `CREATEDB`, `CREATEROLE`, or replication privilege.
- `tsrfarm_api_login` is not an owner of any object in `tsrfarm`.
- The role has `USAGE` but not `CREATE` on schema `tsrfarm`, inherited from `app_runtime`.
- `anon`, `authenticated`, and `service_role` have no `USAGE` on `tsrfarm`.
- The schema remains absent from the Supabase Data API exposed-schema list.

The login role name above is a proposed production identity, not a role that has been created in the remote project.

## 4. API environment contract

The API process receives the connection string only through its server-side secret store:

- `DATABASE_URL`: connection string for the dedicated runtime login role.
- `DATABASE_SSL=true`: TLS enabled for the remote database connection.
- `OIDC_ISSUER`, `OIDC_AUDIENCE`, and the configured JWKS source: trusted identity-verification settings.

The Fastify pool enforces `search_path=tsrfarm` in its PostgreSQL connection options. Do not override this from deployment configuration. Do not use the Supabase `service_role` key as a substitute for the PostgreSQL runtime role.

For local CI, use only ephemeral credentials and the dedicated PostgreSQL service container. The CI password in `prepare_runtime_role.sql` is test-only and must never be reused.

## 5. Rollout gates

Remote domain migrations are blocked until every item below has evidence and explicit operational approval:

1. Confirm the target project and environment. The existing `galleryabah` project is shared with other applications; schema isolation is logical, not physical.
2. Read the remote migration ledger and compare it with the exact repository migration set. Stop on any unexpected migration history or schema drift.
3. Take and verify a recoverable backup/export using the project's supported backup process.
4. Confirm schema `tsrfarm` ACL, owner, exposed-schema configuration, and absence of existing TSRFarm domain relations.
5. Apply the reviewed migration set using an administrative migration identity, never the runtime login.
6. Run post-migration assertions, RLS tests, and runtime login smoke tests.
7. Deploy the API with the dedicated runtime connection string and verify health, tenant authorization, and cross-tenant denial.
8. Record the migration IDs, commit SHA, backup reference, test evidence, deployment version, and rollback decision.

Do not treat a second schema inside `galleryabah` as a true staging environment. It shares compute, backups, administration, and failure domain with other applications. A separate Supabase project is the preferred isolated remote staging target, but it has not been created or cost-approved.

## 6. Rollback principles

- Stop deployment and disable the new API runtime if connection, authorization, or RLS checks fail.
- Do not automatically drop `tsrfarm` or reverse data migrations as a rollback shortcut.
- Restore from the verified backup only under an approved recovery procedure.
- Preserve logs and the exact migration/commit evidence for incident review.

## 7. Current state

- PR #20 remains Draft and unmerged.
- CI validates the schema-aware migrations and restricted runtime login against ephemeral PostgreSQL.
- Remote `galleryabah.tsrfarm` remains private and empty; no domain migrations, seed records, or operational data have been applied.
- No production runtime login role or credential has been created.
- No remote rollout or deployment has been performed.

## References

- [Supabase — Connect to your database](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Supabase — Connection pooling and limits](https://supabase.com/docs/guides/database/connecting-to-postgres/pooling-and-limits)
- [Supabase — Postgres roles](https://supabase.com/docs/guides/database/postgres/roles)
