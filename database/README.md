# Database workspace

## Migration policy

- PostgreSQL 16+ is the baseline for local development and CI.
- Apply numbered SQL migrations in lexical order.
- A migration is immutable after it has been applied to a shared environment.
- Use a dedicated migration-owner role; never run application traffic as table owner or superuser.
- Runtime role must not have SUPERUSER, BYPASSRLS, or ownership of tenant tables.
- Every tenant-owned table must have RLS enabled and a tenant-scoped policy.
- Tenant context must be set transaction-locally by trusted backend code.
- Use reviewed follow-up migrations for schema changes; do not edit an applied migration.

## Current migration

- `0001_core_foundation.sql`: tenant identity/membership, farm/plot, global crop catalog, planting cycles, observations, observation metrics, audit log, and initial RLS policies.

## Runtime role provisioning

Provision the runtime database role separately through the deployment's secret-management process. Grant only the required schema/table privileges. It must not own protected tables and must not have BYPASSRLS.

The custom setting `app.tenant_id` is an application-provided context variable. It is not an authentication mechanism: the API must derive it from the authenticated user's active membership, verify resource permissions, then set it with `SET LOCAL` or `set_config(..., true)` inside the transaction.

## Validation

Run the migration and the RLS integration test using the PostgreSQL service in GitHub Actions or a local PostgreSQL 16 instance. The integration test creates two tenants and verifies that a runtime role scoped to one tenant cannot read or write the other tenant's farm records.
