# ADR 0001: Shared-schema PostgreSQL tenancy with Row-Level Security

- **Status:** Proposed baseline
- **Date:** 2026-12-09
- **Decision owners:** Product owner and engineering owner

## Context

Smart Tani AI is a commercial multi-tenant SaaS. A user may belong to multiple organizations, and operational records such as farms, plots, crop cycles, and observations must not leak across tenant boundaries. The product needs a relational source of truth with strong referential integrity and manageable operational cost for an initial product.

## Decision

Use one PostgreSQL database and shared schema initially. Tenant-owned rows carry `tenant_id`. Use composite foreign keys for tenant-consistent relationships and PostgreSQL Row-Level Security (RLS) as defense in depth.

The backend must derive tenant context from the authenticated user's active membership and set it transaction-locally for each operation. Runtime connections must use a non-owner role without BYPASSRLS. Platform catalog data (crops, varieties, growth stages, metric definitions) is global and separately governed.

## Consequences

**Positive**
- Lower operational complexity than database-per-tenant.
- Strong relational constraints and transactional workflows.
- RLS can reduce accidental cross-tenant reads/writes.
- One canonical catalog can support multiple tenant workspaces.

**Trade-offs**
- Tenant context and connection-pool handling must be correct.
- RLS policies require integration tests for every tenant-owned table.
- Large enterprise tenants may later require isolation tiers or separate databases.
- Custom GUC-based RLS is not an authentication boundary against arbitrary SQL execution by the runtime role; application authorization and SQL injection prevention remain mandatory.

## Revisit when

- Contractual or regulatory isolation requirements demand dedicated databases.
- A tenant's workload materially affects other tenants.
- Operational scaling or regional data residency justifies a different tenancy topology.
