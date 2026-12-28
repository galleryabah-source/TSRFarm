# Database workspace

## Schema isolation

All TSRFarm objects belong to PostgreSQL schema `tsrfarm`. Local development and CI must create that schema before applying migrations and use `search_path=tsrfarm` for migrations, seeds and tests. Each migration also sets a transaction-local search path. The Fastify pool pins the same path for every connection. The path intentionally excludes `public` to prevent object shadowing or accidental fallback into another application's schema.

The Supabase Data API must not expose `tsrfarm`; `anon`, `authenticated` and `service_role` receive no schema privileges. The backend connects with a dedicated least-privilege role that has `USAGE` on `tsrfarm` and only required table/sequence grants. Never use the default `public` schema for TSRFarm application objects.

CI asserts that core TSRFarm relations exist in `tsrfarm` and do not leak into `public`. This is logical schema isolation only; it does not create a separate compute, backup or failure domain.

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


## Offline encyclopedia schema and starter content

- `0005_offline_crop_encyclopedia.sql`: crop profile read model, source links, PostgreSQL full-text search and published-only view.
- `0006_published_encyclopedia_source_citations.sql`: extends the published view with active, verified source citation metadata. Runtime grants remain a deployment/role-provisioning responsibility.
- `0007_tenant_identity_bootstrap_and_audit_hardening.sql`: adds self-scoped `app_users` RLS, pre-tenant active-membership discovery via trusted `app.auth_subject`, tenant visibility through the caller's active memberships, and append-only audit privileges for `app_runtime`. Provision the intended runtime role and its initial grants before applying migration 0007; the migration tightens those grants.
- `0012_bootstrap_quota_lifecycle.sql`: adds JSONB payload-byte accounting (backfilled for existing sessions), explicit completed/invalidated timestamps, active-session lookup index, and narrowly scoped runtime update privileges. It does not set numerical quotas, create a cleanup worker, or grant snapshot deletion privileges.
- `0056_tenant_scope_bootstrap_session_items.sql`: replaces the bootstrap item-to-session ID-only foreign key with a composite `(tenant_id, session_id)` relationship and a matching unique parent key. The migration fails closed if historical item/session tenant ownership does not match.
- `0057_durable_weather_evidence_store.sql`: adds revisioned tenant-owned farm/plot weather locations, append-only provider-current snapshots, immutable forecast runs and normalized forecast periods. Every table uses ENABLE + FORCE RLS and composite tenant foreign keys; runtime can read/append but cannot update or delete historical evidence.
- `tests/weather_evidence_store_smoke.sql`: checks tenant RLS, tenant-aware forecast relationships and append-only runtime grants.

The `app.auth_subject` and `app.tenant_id` settings are trusted-backend context, not credentials. The backend must set them transaction-locally only after validating the external identity token and active membership. The migration enables bootstrap reads; it does not implement authentication, tenant creation or role-based authorization.
- `seeds/0001_indonesia_horticulture_starter.sql`: idempotent E1 catalog for 18 Indonesian horticulture crop profiles.
- `seeds/0002_staple_crops_and_legumes.sql`: idempotent E2 catalog for 8 staple/legume profiles (rice, maize, cassava, sweet potato, soybean, peanut, mung bean and sorghum).
- `tests/offline_crop_encyclopedia_smoke.sql`: validates at least 26 E1+E2 candidates, source registry/link coverage, deterministic search, selected taxonomy aliases and non-publication of unreviewed candidates.

E1+E2 currently provide 26 candidate profiles across horticulture, cereals, legumes and root/tuber crops. All are deliberately marked `editorial_review` and `needs_review`; they are not public agronomy recommendations. Source records include Kew/POWO, FAO and Indonesian Ministry of Agriculture references, but the E2 source links are candidate provenance—not proof that every species-specific claim has been verified. Do not promote any profile until exact taxon records, source locators, applicability and content have been checked by qualified reviewers. Ordinary runtime lookup uses `published_crop_encyclopedia` and requires no AI provider.


## Tenant lifecycle authorization locking

- `0017_restricted_identity_row_lock.sql` introduced the restricted non-login `app_identity_lock` owner for issuer/subject-bound identity and membership row-lock functions.
- `0020_serialize_tenant_lifecycle_authorization.sql` changes the request lock order to **app user → tenant → membership → domain rows**. The active tenant row is locked with `FOR SHARE` before membership authorization is locked, so a concurrent tenant status update must wait until an already-authorized request commits or rolls back.
- The identity-lock role receives only column-level `UPDATE(id)` on `tenants`, required by PostgreSQL for row-locking SELECT. It receives no UPDATE privilege on `status` or other tenant attributes. The dedicated `tenants_identity_lock` policy is bound to the verified OIDC issuer/subject and an active membership.
- `app_runtime` no longer has table-level UPDATE on `tenants`. Tenant lifecycle changes must be performed by a separate, explicitly controlled administrative workflow; no public tenant-suspension API is implied by this migration.
- PostgreSQL API integration tests exercise suspension waiting behind an active authorization lock and denial of requests after suspension commits. Runtime ACL smoke tests assert that neither runtime login nor identity-lock role can update tenant status.
- This migration is a feature-branch change only until the complete CI suite passes and owner review is complete.


- `0021_use_transaction_advisory_locks_for_sync_order.sql` replaces trigger-side tenant-row `FOR UPDATE` locks with a transaction-scoped advisory lock derived from the tenant UUID. This preserves per-tenant change-feed cursor serialization without forcing an authorization transaction that already holds `FOR SHARE` to upgrade the same tenant row lock. Hash collisions can only cause harmless extra serialization; RLS and tenant identifiers still scope all records.
- API integration coverage verifies that a second same-tenant sync writer waits for the first transaction's advisory lock and receives a later change cursor after the first transaction commits.


## CIME durable execution schema foundation

- `0023_cime_lease_metadata_and_transactional_outbox.sql`: extends the existing platform-level `maintenance_jobs` registry with lease owner/generation, heartbeat, retry availability, input digest, bounded error metadata, cancellation request and replay lineage. Adds a dedicated `maintenance_outbox_events` table with idempotency, bounded payload, attempt, lease and delivery metadata.
- `tests/knowledge_maintenance_schema_smoke.sql`: checks CIME metadata, required indexes and invalid outbox lease/delivery combinations.
- `tests/runtime_security_smoke.sql`: asserts tenant API runtime identities have no direct access to CIME control-plane tables, including the transactional outbox.

The database CI and disposable PostgreSQL rehearsal explicitly apply migration 0023 after migration 0022. This is schema-only groundwork: atomic job claim, fencing functions, worker capability identities, dispatcher and retry runtime remain separate implementation gates. No production database has been modified.


## CIME monitor capability — migration 0024

- `0024_cime_monitor_claim_and_lease_fencing.sql` adds a NOLOGIN `cime_monitor_worker` capability and a dedicated NOLOGIN `cime_control_owner` for SECURITY DEFINER functions.
- Monitor workers receive only EXECUTE on `cime_claim_monitor_jobs`, `cime_monitor_heartbeat`, `cime_monitor_complete` and `cime_monitor_fail`; they receive no direct control-plane table privileges.
- Claim uses `FOR UPDATE SKIP LOCKED`, increments `lease_generation`, and binds `lease_owner` to the authenticated PostgreSQL `session_user`. Expired leases are reclaimed with a new generation; stale generations are rejected.
- Retryable failure uses bounded exponential backoff; exhausted attempts transition to `dead_letter`. The monitor job-type allowlist excludes knowledge ingestion and other non-monitor work.
- `tests/cime_monitor_worker_smoke.sql` checks capability ACLs, claim/reclaim, stale-generation rejection, completion, retry/dead-letter and job-type isolation.

Migration 0024 is wired into database CI, API PostgreSQL integration and disposable local PostgreSQL rehearsal. These are test-environment gates only. The current smoke uses `SET ROLE`; a separately provisioned worker LOGIN identity, multi-session concurrency race, worker process, outbox dispatcher and target-database certification remain open. No production database has been modified.


- `0025_cime_cancellation_recovery.sql`: makes monitor claims cancellation-aware. Queued jobs with a cancellation request and expired leased/running jobs transition to `cancelled` during claim recovery, with an audit event and no additional attempt. An active worker can acknowledge cancellation only with its current session-bound lease generation through `cime_monitor_acknowledge_cancel`. A cancellation request prevents heartbeat and successful completion; the worker must stop work and acknowledge cancellation. This remains a monitor-only capability.
- `tests/cime_monitor_worker_smoke.sql`: additionally verifies queued cancellation recovery, zero claim-attempt consumption, audit evidence, active-worker acknowledgement and lease-fenced cancellation.


## Structured care completion and field evidence

- `0034_structured_care_completion_evidence.sql`: adds a bounded JSONB array to `care_tasks` for machine-readable completion checklist values. API validation owns the controlled checklist vocabulary; database checks enforce array shape and payload size.
- `0035_care_task_media_assets.sql`: adds an append-only, tenant-scoped metadata index for private care-task evidence images. Each record is bound by composite foreign key to the exact tenant, planting cycle and care task; storage paths are constrained to that task namespace and pinned to the `tsrfarm-private-evidence` bucket; MIME type and object size are bounded; runtime receives SELECT/INSERT only. Provision that bucket as private before enabling uploads. Binary objects remain in private object storage and must be uploaded through a server-authorized workflow that verifies object metadata before inserting the index record.

- `0036_care_task_media_upload_intents.sql`: adds short-lived, single-use upload authorization records for care-task media. Runtime may create/read intents and update only `consumed_at`; RLS remains tenant-scoped. The API verifies storage metadata before consuming an intent and creating the immutable media index.


## Harvest quantity reconciliation

- `0037_harvest_quantity_reconciliation.sql` enforces that net harvested quantity plus rejected quantity cannot exceed gross harvested quantity when both components are supplied. The API rejects the same invalid combination with a stable domain error before insertion; PostgreSQL remains the final integrity boundary.
- API integration and database smoke tests verify that an unreconciled harvest is rejected and leaves no persisted record.
\n\n## Harvest stock and sales ledger — migration 0038\n\n- `0038_harvest_stock_and_sales_ledger.sql` adds tenant-scoped harvest stock lots, immutable stock movements and sales records. A harvest can be received into stock only once; accepted quantity is derived from the immutable harvest record (net quantity, or gross less rejected quantity when net is not supplied).\n- Stock lot balances are constrained to non-negative values and cannot exceed the original receipt. The runtime may update only `quantity_available`, `status` and `updated_at`; sales and movement records are append-only. All three tables use ENABLE + FORCE RLS and composite tenant/cycle foreign keys.\n- Sale posting locks the stock lot and, in one API transaction, records the sale, decrements available quantity, appends the stock movement, creates a revenue entry linked to the source harvest, and writes audit events. The same idempotency key cannot post the sale twice.\n- Database smoke coverage verifies receipt/sale reconciliation, revenue linkage, non-negative balances, append-only grants and cross-tenant RLS. This migration is CI/staging-only until separately approved; no production database has been changed.\n

## Care outcome and plant recovery linkage

- `0040_care_outcome_observation_linkage.sql` adds optional `observations.source_care_task_id` provenance. A composite foreign key binds the source task to the same tenant and planting cycle; the API and offline sync additionally require the task to be completed before accepting a follow-up observation.
- Online and offline observation idempotency digests include the source task identifier. Observation history exposes the link, and the web field-observation form offers completed tasks from the selected cycle.
- `tests/care_outcome_observation_link_smoke.sql` checks the composite foreign key, supporting index and runtime insert grant. API integration tests cover premature-link rejection, completed-task linking, replay safety and offline persistence.
- This establishes traceable evidence only. It does not yet score treatment effectiveness or infer recovery; those evaluations must compare compatible canonical metrics and preserve uncertainty.


## Care outcome evaluation — migration 0041

- `0041_care_task_outcome_evaluations.sql` adds an append-only, tenant-scoped evaluation record linking one completed care task, its exact baseline observation and a follow-up observation.
- Composite foreign keys enforce that the baseline is the task's declared source observation and that the follow-up observation references that same task, within the same tenant and planting cycle.
- The API snapshots numeric before/after comparisons only when both observations use the same crop metric and canonical unit. It reports increase/decrease/unchanged, delta and percentage change; it does not infer whether a change is agronomically beneficial.
- Outcome interpretation (`favorable`, `no_material_change`, `unfavorable`, `mixed`, `inconclusive`) is an explicit human assessment by owner, admin or agronomist. Field workers can read evaluation history but cannot submit expert evaluations.
- Runtime can SELECT and INSERT evaluations but cannot UPDATE or DELETE them. Idempotency keys and audit events preserve the evaluation history.
- `tests/care_task_outcome_evaluations_smoke.sql` verifies task/baseline/follow-up provenance and append-only runtime grants. This remains feature-branch work until CI and owner approval pass.


## Agronomic metric interpretation catalog — migration 0042

- `0042_agronomic_metric_interpretations.sql` adds a platform-curated interpretation catalog scoped by crop metric and optionally by variety and growth stage. Composite foreign keys prevent a metric, variety or stage from being attached to the wrong crop.
- New catalog entries default to `observe_only` and `unreviewed`. Directional modes (`higher_is_better`, `lower_is_better`), target ranges and stable bands are rejected unless explicitly approved with a source reference, reviewer and review timestamp.
- The catalog has no tenant write path: `app_runtime` receives SELECT only. No generic agronomic thresholds are seeded; each interpretation must be supported by crop-, stage- and context-appropriate evidence before publication.
- `tests/crop_metric_interpretations_smoke.sql` verifies safe defaults, crop/variety/stage relationships and read-only runtime grants.


## Historical observation growth-stage snapshots — migration 0043

- `0043_observation_historical_growth_stage.sql` adds the crop and growth-stage snapshot to append-only observations. Existing observations receive their planting-cycle crop identity, but their historical stage remains NULL because today's cycle stage cannot prove a past stage.
- Observation crop identity is NOT NULL and is constrained to the exact tenant/cycle/crop tuple. New online and offline observations capture the stage effective at the observation timestamp, or accept an explicit stage snapshot (useful for backdated/offline entries) validated against the cycle crop. The current stage is never copied onto an earlier observation when its stage-change event occurred later.
- Composite foreign keys enforce that the observation belongs to the same tenant/cycle/crop and that its growth stage belongs to that crop. Runtime write permissions remain append-only.
- `tests/observation_historical_growth_stage_smoke.sql` verifies schema constraints, stable timeline index and immutable runtime grants.


## CIME outbox dispatcher integration candidate

- `0049_cime_outbox_dispatcher_fenced.sql` ports the dispatcher onto the canonical `maintenance_outbox_events` schema from migrations 0023–0025. Worker identity is derived from PostgreSQL `session_user`; lease generation fencing remains mandatory. The runtime worker receives function execution only and no direct outbox table access.
- `tests/cime_outbox_dispatcher_smoke.sql` verifies least-privilege function grants, direct-table denial, lease reclamation, stale-generation rejection, successful acknowledgement and terminal-state immutability.
- Migration 0049 is present only on the isolated integration candidate branch until exact-head CI and owner review pass. It does not provision LOGIN credentials or contact a production database.
