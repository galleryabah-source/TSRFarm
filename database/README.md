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


## Knowledge and maintenance migrations

- `0002_agricultural_knowledge_foundation.sql`: platform-managed sources, document versions, crop knowledge topics/claims, evidence links, immutable revision records, reviews, ingestion runs, derived chunks, maintenance jobs/findings/approvals and maintenance audit events.
- `0003_knowledge_publication_guard.sql`: database trigger that blocks publication without a qualifying revision review, approved claims and source evidence; high-risk claims require R4 approval.
- `0004_close_knowledge_publication_insert_bypass.sql`: applies the publication guard to both INSERT and UPDATE paths, closing direct-insert bypass.
- `tests/knowledge_maintenance_schema_smoke.sql`: verifies required tables and publication guard behavior.

Knowledge tables are global platform-managed reference data, not tenant-owned operational records. Ingestion workers must write to candidate/quarantine states. Production retrieval must select only published, non-withdrawn revisions. Do not grant ingestion workers publication privileges. The application must additionally enforce reviewer roles, jurisdictional applicability and regulatory freshness.

The migration workflow applies all migrations in lexical order from an empty PostgreSQL 16 database and runs schema/publication checks. Production migrations remain human-approved and must be rehearsed against a production-like copy.
