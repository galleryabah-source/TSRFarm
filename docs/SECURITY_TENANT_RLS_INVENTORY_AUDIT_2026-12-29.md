# TSRFARM — Tenant-owned PostgreSQL RLS Inventory Audit

- **Date:** 2026-12-29 (corrected after workflow/source reinspection)
- **Repository:** `galleryabah-source/TSRFarm`
- **Reviewed base:** `security/runtime-delete-privilege-hardening`
- **Reviewed commit:** `419be65e74eaba86898892ef5014da61e79efb00`
- **Reviewed tests:** `database/tests/tenant_rls_smoke.sql`, `database/tests/tenant_rls_catalog_smoke.sql`, `database/tests/runtime_security_smoke.sql`
- **Correction:** A catalog-driven RLS test already exists and is already wired into Database checks. The earlier draft incorrectly stated that this executable coverage was absent. This document supersedes that statement.

## 1. Existing executable coverage

### A. `tenant_rls_smoke.sql`

The foundational smoke test creates Alpha/Beta tenants and checks:
- OIDC identity bootstrap visibility for Alpha;
- Alpha tenant-context visibility for farms and audit logs;
- cross-tenant farm INSERT denial;
- hard-delete denial on farms, plots and planting cycles;
- audit log append-only behavior; and
- fail-closed behavior without tenant/auth context for farms, app_users and tenant_memberships.

It executes tenant probes using `SET LOCAL ROLE app_runtime`; it is not itself a real `app_runtime_ci` login test.

### B. `tenant_rls_catalog_smoke.sql`

The workflow runs this test after all migrations. The test already:
- checks ENABLE RLS and FORCE RLS for an explicit list of tenant-owned relations;
- checks that each listed relation exists;
- checks that permissive policies reference the tenant context, with narrowly documented identity-lock exceptions for pre-tenant membership/tenant resolution;
- separately checks ENABLE/FORCE and issuer/subject scoping for `app_users`;
- dynamically enumerates every ordinary or partitioned relation in `tsrfarm` containing a `tenant_id` column and fails if RLS/FORCE or a tenant-context policy check is missing;
- checks that runtime and identity-lock roles cannot bypass RLS and that runtime roles do not own application relations; and
- includes separate published-view inventory/security checks.

This is meaningful catalog-level regression coverage. It must not be described as missing.

### C. `runtime_security_smoke.sql`

The workflow separately connects using the actual `app_runtime_ci` login. It checks least-privilege role attributes, effective relation/sequence/function ACLs, ownership boundaries, CIME control-plane isolation, and schema-wide denial of hard DELETE.

## 2. What remains unproven

The current tests are complementary, but catalog assertions are not equivalent to complete adversarial row-level runtime coverage.

1. **Policy semantics by command and role:** the catalog test verifies that permissive policy expressions contain the tenant-context marker. It does not, by itself, prove the complete intended SELECT/INSERT/UPDATE behavior for every role and operation on every table. Expression text inspection is a regression guard, not a substitute for executing the policy.
2. **Tenant-owned classification:** dynamic discovery is based on the presence of a `tenant_id` column. The explicit allowlist covers known tenant-owned tables, but future tables whose ownership is tenant-scoped without a `tenant_id` column still require explicit classification.
3. **Domain-level adversarial data probes:** the current foundational Alpha/Beta data probes focus on farms and audit logs. Additional direct runtime probes are still needed for representative nested resources across cultivation, care, plant health, soil, IoT/device, inventory, harvest/stock, costing, media and synchronization domains.
4. **Real login row-isolation:** the catalog test runs as migration owner and the foundational tenant smoke uses `SET ROLE`. The actual `app_runtime_ci` login smoke is a distinct test. A dedicated adversarial RLS probe using the real login would provide stronger end-to-end evidence.
5. **Connection-pool context reuse:** add a test that reuses one physical connection across Alpha, Beta and no-context transactions, proving transaction-local tenant state cannot leak.
6. **Partition semantics:** if tenant-owned partitioned tables or child partitions are introduced, verify parent/child RLS behavior and include child relations in the reviewed classification. The current dynamic query scans ordinary and partitioned relations; partition-specific behavior should be explicitly tested when such relations exist.

These are evidence and coverage gaps. They do **not** establish that current production policies are missing or bypassable.

## 3. Recommended next implementation

### A. Strengthen policy catalog assertions

For each classified tenant-owned relation, record expected policy command, permissive/restrictive mode, applicable roles, USING expression and WITH CHECK expression. Assert the expected policy set rather than relying only on substring presence of `app.tenant_id`.

Keep the identity bootstrap exceptions explicit and narrow. Do not loosen them to make a generic assertion pass.

### B. Add real-login adversarial probes

Connect as `app_runtime_ci` and seed Alpha/Beta fixtures through a migration-owner setup phase. In runtime transactions:
- set Alpha context and assert only Alpha rows are visible;
- attempt cross-tenant INSERT and UPDATE and assert denial or zero-row behavior according to the contract;
- test nested parent/child identifier mismatches;
- repeat for Beta;
- run without tenant context and assert fail-closed behavior;
- verify denied operations leave domain, audit, ledger and outbox snapshots unchanged.

Start with representative tables from each domain family, then expand from route authorization evidence.

### C. Add pool context isolation

Use the same checked-out database connection sequentially:
- Alpha transaction with transaction-local tenant context;
- commit/rollback and clear transaction;
- Beta transaction;
- transaction without tenant context.

Assert no tenant context or visible row state survives connection reuse. Test the actual connection/session behavior used by the API pool.

### D. Preserve CI and release gates

The Database workflow already invokes `tenant_rls_catalog_smoke.sql`. Preserve that step and extend the existing test rather than introducing a duplicate checker. Require exact-head Database, API and staging workflow success after any code change.

## 4. Exact-head workflow evidence

For reviewed commit `419be65e74eaba86898892ef5014da61e79efb00`, GitHub Actions reports completed-successful runs for:
- Database checks;
- API checks; and
- Local staging rehearsal.

This confirms those workflows passed for that exact commit. It does not certify later commits or future changes on the audit branch.

## 5. Acceptance and release boundary

- Treat catalog RLS/FORCE coverage as **implemented**, subject to continued exact-head CI.
- Treat full per-domain adversarial row-isolation and connection-pool reuse coverage as **open** until implemented and evidenced.
- Do not infer runtime row isolation from migration text or catalog flags alone.
- Do not promote mocked API tests to PostgreSQL runtime evidence.
- Keep changes on isolated feature branches. No merge to `main`, production migration, production configuration change or deployment is authorized.

**Conclusion:** TSRFARM already has a useful catalog-driven RLS/FORCE regression test in its Database CI. The next security increment should strengthen policy-command/role assertions and add real-login, cross-domain adversarial data probes plus pool-context isolation—not recreate the existing catalog test.


## 6. Follow-up evidence — actual runtime login (2026-12-29)

A separate implementation branch, PR #293, has now added
`database/tests/tenant_rls_runtime_login_smoke.sql`. Unlike the foundational
`SET ROLE app_runtime` smoke, this test requires both `session_user` and
`current_user` to be `app_runtime_ci` and runs Alpha, Beta and no-context
transactions sequentially in the same physical psql session.

The runtime-login probe currently exercises these five tenant-owned relations:
`farms`, `audit_logs`, `plots`, `planting_cycles` and `observations`.
It checks Alpha/Beta row visibility, cross-tenant farm INSERT rejection,
cross-tenant farm UPDATE zero-row behavior, and clearing of transaction-local
tenant context after each commit. This closes the previously stated gap for
actual-login proof on these representative core relations and for single-session
context reuse.

Exact tested commit:
`3358b0a45d30cb6edeb69924dd73be6d51bc5aa7` (PR #293).

All six exact-head workflow runs completed successfully:
- [API checks — pull request](https://github.com/galleryabah-source/TSRFarm/actions/runs/52493604406)
- [Database checks — pull request](https://github.com/galleryabah-source/TSRFarm/actions/runs/52493604364)
- [Local staging rehearsal — pull request](https://github.com/galleryabah-source/TSRFarm/actions/runs/52493604309)
- [API checks — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52493597517)
- [Database checks — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52493597486)
- [Local staging rehearsal — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52493597474)

### Remaining boundary

This does **not** establish adversarial runtime row isolation for every
tenant-owned table or domain. The five-table runtime-login probe does not yet
cover care tasks/templates, health records, soil, devices/IoT, media, inventory,
harvest, costing, sync receipts, outbox, or other tenant-owned relations.
Cross-tenant write invariance is currently asserted directly for farms, not for
all these domain families. The static catalog policy contract remains a
regression check based on policy-expression inspection; it is not a semantic
proof of SQL policy behavior.

Therefore update the open items as follows:
- Actual `app_runtime_ci` login and same-session tenant-context reuse:
  **implemented and CI-verified for five representative relations**.
- Full adversarial runtime RLS matrix across tenant-owned domain families:
  **open**.
- Per-domain denied-write snapshots covering domain, audit, ledger, sync and
  outbox effects:
  **open unless separately evidenced by the route-specific integration tests**.
- Overall tenant RLS/security acceptance:
  **OPEN**; no production sign-off.

PR #293 remains Draft/Open and is not merged. Its successful CI does not
authorize merge, production migration, or deployment.

## 7. Follow-up evidence — expanded actual-login domain probes (2026-12-29)

PR #293 extended the real `app_runtime_ci` session probe beyond the original
five representative relations. The current test now also checks tenant-scoped
visibility for:
- `care_tasks`;
- `farm_input_items`;
- `production_costing_policies`;
- `sync_operations`;
- `sync_changes`;
- `sync_devices`;
- `sync_device_credentials`; and
- `sync_device_enrollment_challenges`.

For Alpha, it checks cross-tenant INSERT rejection for care tasks, inventory
items and costing policies, plus unchanged row-count snapshots after those
attempts. For both Alpha and Beta, it checks tenant-scoped reads of the sync
and device relations. The no-context transaction checks fail-closed reads
across these added domains. The same physical PostgreSQL session is reused
sequentially for Alpha, Beta and no-context transactions.

The test still does not directly assert cross-tenant write invariance for
sync/device relations. It also does not yet provide full per-table adversarial
write coverage for all health, soil, media, IoT telemetry, harvest/stock,
outbox and other tenant-owned relations. These remain explicit open items.

### Exact-head evidence

Tested PR #293 commit:
`b497eee911a371756d09d3f96832ae6958dcf0c4`

All three push workflows completed successfully for that exact commit:
- [Database checks — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52497671523)
- [API checks — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52497671471)
- [Local staging rehearsal — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52497671438)

This evidence confirms the current test suite and staging rehearsal passed on
the listed commit. It is not a blanket security acceptance or production
release approval. PR #293 remains Draft/Open/unmerged; PR #292 remains a
documentation-only Draft audit. Overall tenant RLS/security acceptance stays
**OPEN** pending broader adversarial coverage and review.


## 8. Follow-up evidence — sync cross-tenant write probes (2026-12-29)

PR #293 added two additional adversarial INSERT checks under the actual
`app_runtime_ci` login and Alpha tenant context:

- A Beta-tenant `sync_operations` row must be rejected by the tenant policy.
- A Beta-tenant `sync_changes` row must be rejected by the tenant policy.

Both probes treat `insufficient_privilege` as the expected rejection and
explicitly fail if the INSERT unexpectedly succeeds. These checks complement
the existing Alpha/Beta visibility and no-context fail-closed checks for the
sync/device relations. They do not prove all sync write paths or all tenant
tables are covered.

### Exact-head CI evidence

Tested PR #293 commit:
`294557e4d55667964f7db1f77719660712d9040c`

All six workflow runs completed successfully for this exact head:

- [Database checks — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52498050871)
- [API checks — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52498050965)
- [Local staging rehearsal — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52498051017)
- [Database checks — pull request](https://github.com/galleryabah-source/TSRFarm/actions/runs/52498059206)
- [API checks — pull request](https://github.com/galleryabah-source/TSRFarm/actions/runs/52498059204)
- [Local staging rehearsal — pull request](https://github.com/galleryabah-source/TSRFarm/actions/runs/52498059110)

PR #293 remains Draft/Open/unmerged. PR #292 remains Draft/Open and
documentation-only. The overall tenant RLS/security acceptance remains
**OPEN**: representative domain probes are stronger now, but full adversarial
coverage for all tenant-owned tables, nested-resource mismatch cases, and
domain side-effect invariance is not yet evidenced. No production sign-off
or deployment is implied.


## 9. Next-domain schema review — health, soil and media (2026-12-29)

The next runtime-probe candidates were inspected directly from migrations at
PR #293 head `294557e4d55667964f7db1f77719660712d9040c`. This is a schema and
ACL review only; no new runtime fixtures or assertions are claimed here.

### Soil domain

Migration `0031_soil_health_samples.sql` defines tenant-owned
`soil_samples` and `soil_test_results`. Both tables enable and force RLS
with tenant-context USING and WITH CHECK policies. Runtime grants are:
- `soil_samples`: SELECT, INSERT, UPDATE; no DELETE, TRUNCATE, REFERENCES
  or TRIGGER.
- `soil_test_results`: SELECT, INSERT; no UPDATE, DELETE, TRUNCATE,
  REFERENCES or TRIGGER.

The tables have composite tenant foreign keys to plots, planting cycles,
memberships and sample parents. A future runtime test should seed Alpha/Beta
samples and results, verify read isolation and no-context fail-closed behavior,
and attempt cross-tenant INSERTs. A nested mismatch case should pair Alpha
tenant_id with a Beta sample_id and prove the composite foreign key/policy
boundary rejects it. No such actual-login probe is currently claimed.

### Plant-health domain

Migration `0030_plant_health_cases.sql` defines
`plant_health_cases` and `plant_health_assessments`, both with ENABLE/FORCE
RLS and tenant-context USING/WITH CHECK policies. Runtime grants are:
- `plant_health_cases`: SELECT, INSERT, UPDATE; no DELETE, TRUNCATE,
  REFERENCES or TRIGGER.
- `plant_health_assessments`: SELECT, INSERT; no UPDATE, DELETE, TRUNCATE,
  REFERENCES or TRIGGER.

Composite tenant foreign keys bind cases to planting cycles and observations,
and assessments to cases and tenant memberships. Future probes should cover
Alpha/Beta visibility, cross-tenant case INSERT rejection, assessment-to-foreign
case mismatch, and no-context fail-closed behavior. No such actual-login probe
is currently claimed.

### Observation media domain

Migration `0029_observation_media_assets.sql` defines tenant-owned
`observation_media_assets` with ENABLE/FORCE RLS and tenant-context
USING/WITH CHECK policies. Runtime grants are SELECT and INSERT only; UPDATE,
DELETE, TRUNCATE, REFERENCES and TRIGGER are revoked. The composite foreign
key binds tenant, planting cycle and observation; the storage path check also
requires the tenant/cycle prefix. Future probes should verify Alpha/Beta
visibility, cross-tenant INSERT rejection, tenant/cycle/observation mismatch
rejection, and no-context fail-closed behavior. No such actual-login probe is
currently claimed.

### Implementation gate

Before adding these probes to PR #293, the fixture setup must seed complete
valid parent rows and satisfy every required column, check constraint, FK and
runtime column grant. The probe must catch only the expected policy/privilege
error for the specific negative case; unexpected success must raise an
exception. CI must then pass on the exact new head for Database, API and local
staging push and pull-request workflows.

This review narrows the next implementation scope but does not close any
acceptance item. Overall tenant RLS/security acceptance remains **OPEN**.

## 10. Follow-up evidence — plant health, soil and observation media runtime probes (2026-12-29)

PR #293 added actual-login fixtures and adversarial probes for five further tenant-owned relations:
- `plant_health_cases`;
- `plant_health_assessments`;
- `soil_samples`;
- `soil_test_results`; and
- `observation_media_assets`.

Under the actual `app_runtime_ci` login, the same physical PostgreSQL session checks Alpha and Beta visibility and no-context fail-closed reads for these relations. Negative write probes include cross-tenant INSERT rejection for plant-health cases, soil samples and observation media. A nested-parent mismatch probe attempts an Alpha assessment referencing a Beta health case and expects the composite foreign-key violation. The fixture rows are seeded with valid tenant-matched parent references before runtime probes.

### Exact-head CI evidence

Tested PR #293 commit:
`d3719b684a650dbe1f7b66f801b2a40b8f55bfde`

All six exact-head workflows completed successfully:
- [Database checks — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52499231423)
- [API checks — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52499231440)
- [Local staging rehearsal — push](https://github.com/galleryabah-source/TSRFarm/actions/runs/52499231464)
- [Database checks — pull request](https://github.com/galleryabah-source/TSRFarm/actions/runs/52499236653)
- [API checks — pull request](https://github.com/galleryabah-source/TSRFarm/actions/runs/52499236586)
- [Local staging rehearsal — pull request](https://github.com/galleryabah-source/TSRFarm/actions/runs/52499236617)

### Remaining boundary

These probes strengthen real-login evidence for the listed relations; they do not establish complete per-table adversarial coverage. Cross-tenant INSERT probes are not yet present for every relation, and the assessment mismatch case is a specific composite-FK test rather than a universal nested-resource proof. Further coverage remains open for harvest/stock, inventory and ledger side effects, IoT telemetry, outbox and other tenant-owned relations. Policy-command/role semantics and domain/audit/ledger/outbox side-effect invariance also remain open where not separately evidenced.

PR #293 remains Draft/Open/unmerged. This exact-head CI evidence does not authorize merge, production migration or deployment. Overall tenant RLS/security acceptance remains **OPEN**.

## 11. Next-domain classification — inventory, harvest stock and CIME outbox (2026-12-29)

The schema review for the next security increment inspected migrations
`0038_harvest_stock_and_sales_ledger.sql`, `0039_farm_input_inventory.sql`,
`0023_cime_lease_metadata_and_transactional_outbox.sql` and
`0049_cime_outbox_dispatcher_fenced.sql` on the runtime-probe branch.

### Tenant-owned inventory and harvest relations

The following relations carry `tenant_id` and define ENABLE/FORCE RLS
with tenant-context USING and WITH CHECK policies:

- `farm_input_items`: tenant-owned inventory catalog. Runtime has SELECT,
  INSERT and UPDATE; hard DELETE, TRUNCATE, REFERENCES and TRIGGER are revoked.
- `farm_input_movements`: tenant-owned movement history. Runtime has SELECT
  and INSERT only; UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER are revoked.
- `harvest_stock_lots`: tenant-owned stock lots. Runtime has SELECT/INSERT
  and narrowly scoped UPDATE on `quantity_available`, `status`, and
  `updated_at`; hard DELETE and elevated table privileges are revoked.
- `harvest_stock_sales`: tenant-owned sales records. Runtime has SELECT and
  INSERT only; UPDATE and hard-delete privileges are revoked.
- `harvest_stock_movements`: tenant-owned stock movement ledger. Runtime has
  SELECT and INSERT only; UPDATE and hard-delete privileges are revoked.

These tables use tenant-composite foreign keys to bind stock, sales, cycles,
harvest records, memberships, inventory items, treatments and ledger entries.
The harvest stock schema also enforces positive received quantity, bounded
available quantity and status consistency. Existing domain smoke tests check
forced RLS, least-privilege grants and stock/movement/revenue reconciliation.
Those checks are not yet equivalent to actual `app_runtime_ci` Alpha/Beta
adversarial probes for every relation.

### CIME outbox classification

`maintenance_outbox_events` is **not a tenant-owned RLS table** in the
reviewed schema: it has no `tenant_id` column and is deliberately treated as
platform control-plane state. Migrations revoke direct access from
`PUBLIC`, `app_runtime` and `app_runtime_ci`; fenced SECURITY DEFINER
functions owned by `cime_control_owner` provide the worker claim/ack/fail
contract, with execution granted to `cime_monitor_worker`.

Therefore do not add a fabricated tenant RLS policy or include this global
outbox relation in the tenant-owned row-isolation denominator. Its security
gate is separate: control-plane ACL isolation, SECURITY DEFINER ownership and
search-path hardening, worker identity, lease-generation fencing, retry/dead
letter semantics, and audit effects. Existing CIME worker tests cover claim
and lease fencing, but a complete side-effect and adversarial authorization
review remains a separate task.

### Next implementation gate

Add real-login Alpha/Beta/no-context probes for the five tenant-owned inventory
and harvest relations. Seed valid parent rows using the existing harvest and
inventory fixture contracts; test read visibility, cross-tenant INSERT denial,
permitted versus prohibited UPDATE behavior, nested tenant-parent mismatches,
and unchanged stock/movement/sales/ledger snapshots after denied writes.
Keep the outbox on its distinct CIME control-plane test track.

No new runtime probe is claimed by this schema review. Overall tenant
RLS/security acceptance remains **OPEN**.


## 12. Follow-up evidence — expanded actual-login inventory and harvest probes (2026-12-29)

PR #293 at commit `63cfcc7d1f3a860fdea0b818334b25da04045999` extends the actual `app_runtime_ci` session test to tenant-scoped visibility checks for:
- `farm_input_movements`;
- `harvest_records`;
- `farm_ledger_entries`;
- `harvest_stock_lots`;
- `harvest_stock_sales`; and
- `harvest_stock_movements`.

The test checks Alpha and Beta visibility and no-context fail-closed reads for these relations. It also attempts cross-tenant INSERTs for farm input movements, harvest stock lots, harvest stock sales, harvest stock movements and harvest records. Stock-lot UPDATE checks exercise the permitted Alpha balance update and verify that an update targeting a Beta lot affects zero rows under Alpha context.

### Exact-head completed CI evidence

Tested commit:
`63cfcc7d1f3a860fdea0b818334b25da04045999`

Completed successful push workflow runs:
- [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/52501055929) — including the actual runtime-login and pooled-session reuse step.
- [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/52501055885) — API build/unit tests, PostgreSQL integration, browser sync E2E and container image build.
- [Local staging rehearsal](https://github.com/galleryabah-source/TSRFarm/actions/runs/52501055931).

Additional runs for the same commit were observed in progress during this audit and are not represented as completed evidence here.

### Remaining boundary

This expands the actual-login probes but does not establish complete adversarial coverage for every tenant-owned relation. In particular, the current test does not yet provide full cross-tenant write and side-effect invariance coverage for every inventory, harvest, ledger, health, soil, media, IoT and synchronization operation. The CIME outbox remains a separate platform control-plane security concern, not a tenant-owned RLS table.

PR #293 remains Draft/Open/unmerged. PR #292 remains Draft/Open and documentation-only. Overall tenant RLS/security acceptance remains **OPEN**. No merge, production migration, production configuration change or deployment is authorized by these test results.
