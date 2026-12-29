# TSRFARM — Tenant-owned PostgreSQL RLS Inventory Audit

- **Date:** 2026-12-29
- **Repository:** `galleryabah-source/TSRFarm`
- **Reviewed branch:** `security/runtime-delete-privilege-hardening`
- **Reviewed source:** `database/tests/tenant_rls_smoke.sql`
- **Reviewed source blob:** `b1c3925f36862288c1f3d832b84d9dcaa158abe0`
- **Runtime privilege smoke blob:** `44d7b493a4fd55df46842ce5d06ed343c527a02e`
- **Decision:** Existing RLS smoke proves important foundational cases, but does not by itself prove schema-wide tenant-table RLS/forced-RLS coverage.

## 1. What the existing smoke test proves

The current `database/tests/tenant_rls_smoke.sql`:
- Creates Alpha and Beta tenant fixtures, users, owner memberships, farms and audit rows.
- Checks identity bootstrap visibility for the authenticated Alpha subject.
- Checks Alpha tenant context returns one Alpha farm and one Alpha audit row.
- Checks a cross-tenant farm insert is denied.
- Checks hard-delete denial on farms, plots and planting cycles.
- Checks audit log UPDATE and DELETE are denied and append is allowed.
- Checks missing tenant/auth context fails closed for farms, app_users and tenant_memberships.

The separate `runtime_security_smoke.sql` is executed with the actual `app_runtime_ci` login and checks least-privilege role attributes, membership isolation, schema/function privileges and a schema-wide no-DELETE guard.

## 2. Coverage gap to close

The reviewed `tenant_rls_smoke.sql` does not contain a catalog-driven assertion that every tenant-owned base/partition table is:
1. protected by row-level security (`relrowsecurity`);
2. configured with FORCE ROW LEVEL SECURITY (`relforcerowsecurity`), where required by the project's policy;
3. covered by an applicable tenant-scoped policy for SELECT and each permitted write operation;
4. tested for fail-closed behavior without tenant context; and
5. tested for Alpha/Beta isolation through the actual restricted runtime login.

Its direct data-level RLS probes are concentrated on `farms` and `audit_logs`, with identity bootstrap checks for `app_users`, `tenant_memberships` and `tenants`. The file does not enumerate every tenant-owned table such as plots, planting cycles, observations, care tasks, devices, inventory, stock lots, costing, evidence/media and synchronization records.

This is a **test-coverage gap**, not proof that those tables currently lack RLS. The migrations may already configure RLS correctly; the missing piece is a complete executable inventory/verification contract.

## 3. Required implementation in the next security change

### A. Build a canonical table inventory

Generate the tenant-owned table list from the current migrated schema, not a manually guessed list. For each relation record:
- schema and relation name;
- relation kind (ordinary/partitioned/partition);
- presence of `tenant_id`;
- RLS enabled and forced flags;
- policy names and command scope;
- whether SELECT/INSERT/UPDATE/DELETE is expected or intentionally absent;
- applicable runtime role;
- route/domain integration test references.

Keep global reference/catalog tables and identity bootstrap tables explicitly classified rather than silently excluding them.

### B. Add catalog-driven regression assertions

After all migrations in the disposable PostgreSQL database, assert for each tenant-owned relation that RLS is enabled and forced as required. Fail closed if a new tenant_id-bearing table appears without an inventory classification and policy.

A starting catalog query for review (not yet committed as executable SQL):

```sql
SELECT
  n.nspname,
  c.relname,
  c.relkind,
  c.relrowsecurity,
  c.relforcerowsecurity,
  EXISTS (
    SELECT 1
    FROM pg_attribute a
    WHERE a.attrelid = c.oid
      AND a.attname = 'tenant_id'
      AND a.attnum > 0
      AND NOT a.attisdropped
  ) AS has_tenant_id
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'tsrfarm'
  AND c.relkind IN ('r', 'p')
ORDER BY c.relname;
```

The implementation must distinguish direct tenant-owned tables from child partitions and must verify effective policies and privileges, not only column presence.

### C. Add representative runtime adversarial probes

For every domain family, use Alpha/Beta fixtures and the real `app_runtime_ci` login:
- farms and plots;
- planting cycles, observations and care tasks;
- plant-health and soil-health evidence;
- devices and IoT readings;
- inventory items, stock lots and stock movements;
- costing policies, costing runs and ledger/economic evidence;
- media/evidence and synchronization/outbox records.

Assert both non-disclosure and no side effects for denied cross-tenant writes. For nested objects, test mismatched parent/child identifiers.

### D. Pool context isolation

Use the same pooled connection sequentially across:
- Alpha tenant transaction;
- transaction end;
- Beta tenant transaction;
- no-context transaction.

Verify transaction-local tenant context is cleared and no prior tenant's rows are visible after reuse.

## 4. Acceptance and release boundary

- Do not mark the RLS inventory complete until the canonical table inventory is generated from a clean migrated database and reviewed.
- Do not infer forced-RLS coverage from policy existence alone.
- Do not promote mocked API tests to PostgreSQL runtime evidence.
- Require disposable PostgreSQL from an empty database and exact-head API, Database and staging workflow success.
- Keep the work on an isolated feature branch. No merge to main, production migration, production configuration change or deployment is authorized.

**Conclusion:** existing smoke coverage is valuable but partial. The next implementation should add a schema-derived tenant-table inventory and dynamic RLS/FORCE-RLS assertions, then fill per-domain cross-tenant runtime probes without changing production behavior.
