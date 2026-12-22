# TSRFARM — Architecture Integrity Contract

**Status:** Engineering contract for review; not a production certification  
**Applies to:** Web, Android, API, workers, PostgreSQL, sync, AI, weather, IoT, CIME and future modules  
**Decision principle:** One application, one canonical lifecycle, one source of truth.

This document defines the invariants that every engine and module must preserve. It is a design and review contract; it does not claim that every listed engine has already been implemented.

## 1. System shape

TSRFARM is a **modular monolith with asynchronous workers**, not a collection of independently authoritative applications. Modules have explicit domain ownership and communicate through application services, typed contracts, and durable events. Deployable processes may be separated for scaling or fault isolation, but they remain parts of one product and one governed data lifecycle.

Canonical request path:

`Client (Web / Android / IoT adapter) → API / application service → authorization + domain validation → PostgreSQL transaction → canonical records + audit + outbox → workers / projections → clients and reports`

AI, weather, external data providers, MQTT, notifications and analytics are adapters or consumers. None may become a second authority for core farm records.

## 2. Canonical source-of-truth ownership

| Domain | Authoritative record | Rules |
|---|---|---|
| Identity and tenancy | OIDC issuer/subject mapping, tenants, memberships | Identity provider authenticates; TSRFARM database authorizes tenant membership and role. |
| Farm and land | farms, plots and their tenant relationships | A plot belongs to one farm and tenant; no cross-tenant foreign-key path. |
| Crop knowledge | curated crop catalog and published encyclopedia view | Draft, candidate and published knowledge states remain distinct; AI cannot publish. |
| Cultivation lifecycle | planting cycles, stage/status transitions and lifecycle events | State transitions are validated server-side and recorded once in the canonical transaction. |
| Field evidence | observations and observation metrics | Measurements retain provenance, unit, timestamp and actor/device context; corrections are traceable. |
| Devices and synchronization | enrolled devices, credentials, receipts, bootstrap sessions and sync change records | Device identity is verified server-side; clients cannot assert trusted device identity. |
| Harvest inventory and stock control | inventory lots and append-only stock movements linked to canonical harvest records, sales lines, or justified manual adjustments | Stock balance is derived from movements; each harvest is receipted once, units must match, corrections/waste require a reason, idempotency is enforced, and outbound stock cannot make a lot negative. No direct stock-balance update exists. |
| Physical stocktake | immutable per-lot physical count evidence | PostgreSQL locks the lot, snapshots the movement-derived book balance, calculates signed variance, and appends the matching adjustment movement in the same transaction. Zero variance is retained as evidence without changing stock. |
| Harvest-to-sale traceability | tenant/cycle-scoped read model across canonical harvest, lot, sale line, stock movement, payment and ledger references | Every sold quantity resolves to its originating harvest and lot, exactly one sale movement, order payment history and exactly one revenue ledger row. The read model never creates or mutates financial or stock facts. |
| Sales and receivables | immutable sales orders and lines, inventory sale movements, payment records, and one linked ledger revenue entry | Sale, exact lot deductions and one revenue posting commit atomically; partial payments only reduce receivables; no payment duplicates revenue; totals remain NUMERIC and grouped by currency. |
| AI analysis | versioned analysis result linked to source observation/media | Advisory output is not a measurement and never silently overwrites farmer-entered or sensor data. |
| Weather and external context | provider-sourced snapshots with provider/time/provenance | External data is contextual, timestamped and replaceable; it is not canonical farm state. |
| Audit and operations | append-oriented audit records and operational evidence | Security-sensitive changes and consequential domain mutations are attributable and correlatable. |
| Analytics and reporting | rebuildable projections over canonical records | Aggregates are derived; corrections/replays must be possible from source records. |

A module may maintain caches, indexes, embeddings or read models, but each must identify its authoritative source, version/watermark, rebuild strategy and staleness behavior.

## 3. Cross-engine invariants

Every command, event handler, worker and API endpoint MUST preserve these invariants:

1. **Tenant scope:** derive actor identity from a verified token; resolve active user and membership from PostgreSQL; establish tenant context transaction-locally only after authorization. Never trust tenant, role, actor or device IDs supplied in a request body.
2. **Object scope:** authorize both the requested operation and the target object. A valid tenant membership is not proof that an arbitrary object ID belongs to that tenant.
3. **Atomic mutation:** write the domain mutation, lifecycle event, audit evidence and durable outbox record in one PostgreSQL transaction when they describe one business action. No publish-before-commit.
4. **Idempotency:** every retriable external command/event has a stable idempotency key and a unique database constraint at the appropriate tenant/device scope. A retry returns the original outcome, not a second mutation.
5. **Ordering and concurrency:** state transitions use row locks or optimistic version checks. Define which event ordering is authoritative; reject stale transitions rather than silently overwriting newer state.
6. **Provenance:** retain actor, tenant, source channel (manual, device, import, AI, provider), event time, ingestion time, schema/version and correlation IDs where applicable.
7. **Measurement semantics:** measured, estimated, forecast, inferred and AI-predicted values are separate typed concepts. Units are explicit and normalized without discarding the original value/unit where auditability requires it.
8. **Least privilege:** each runtime/worker identity receives only the table, column, function and queue permissions required by its role. RLS is defense in depth, not a substitute for API authorization.
9. **Failure isolation:** optional AI, weather, notification, analytics and provider outages must not block ordinary farm CRUD, field observations, published encyclopedia reads or safe offline capture.
10. **Rebuildability:** derived projections can be rebuilt from canonical records and durable event history; no business fact exists only in a cache, prompt, vector index or dashboard aggregate.

## 4. Engine interaction contracts

### Farm and cultivation engine
Owns farms, plots, planting cycles, stage/status transitions, observations, metrics and harvest facts. It accepts validated commands and emits domain events only after the transaction commits. Other engines consume events; they do not write directly into cultivation tables.

### Knowledge and agronomy engine
Owns curated crop profiles, varieties, growth stages, metric definitions, care rules and source/review lifecycle. It serves a deterministic published read model. The published view is owned by a dedicated non-login read identity with SELECT-only access to its curated source tables; API runtime reads the view and does not receive direct curation-table access. Recommendations must include applicability, evidence class, source references, validity and uncertainty. High-impact pesticide/fertilizer advice requires governed evidence and human review according to policy.

### AI analysis engine
Consumes an authorized observation/media reference and returns a structured, versioned advisory linked to that source. It records provider/model/version, prompt or policy version, output schema, uncertainty, evidence references, status and review decision. It cannot change crop lifecycle, measurement facts, device state or knowledge publication state.

### IoT and telemetry engine
Authenticates enrolled devices, validates tenant/device/plot assignment, normalizes units and timestamps, deduplicates messages and persists telemetry through a controlled ingestion boundary. Actuation commands (e.g. irrigation) require explicit policy, device capability, safety limits, command expiry, acknowledgement and an auditable operator override. Sensor ingestion and actuator control are separate permission surfaces.

### Sync engine
Treats the server database as canonical. Offline clients maintain an outbox and stable mutation IDs; the server validates schema, tenant, membership, device credential, object ownership and lifecycle preconditions. Receipts and change-feed cursors are durable. Conflicts are explicit outcomes, never last-write-wins for lifecycle or safety-sensitive data.

### Weather and external data engine
Stores provider, location, observation/forecast time, retrieval time, units and source identity. Forecasts expire and are refreshed independently. Provider outages produce stale/unavailable status, not fabricated values or failed farm operations.

### CIME and maintenance engine
Uses durable jobs, leases, bounded retries, dead-letter handling and correlation IDs. Monitoring/audit workers are read-only. Ingestion creates candidates/quarantine records. Curators prepare reviewable changes. Publication, destructive repair, production DDL and deployment require explicit authorized approval. Repair automation works on isolated branches and disposable staging.

### Analytics and reporting engine
Consumes canonical committed facts or rebuilds from PostgreSQL. Every KPI has a documented definition, unit, time zone, inclusion/exclusion rules and source watermark. A dashboard must expose freshness and must not recalculate business truth independently in each client.

## 5. Durable event and transaction pattern

For a business mutation that other engines must observe:

1. Start a database transaction and set verified identity/tenant context.
2. Lock or version-check the target aggregate.
3. Validate permission, object ownership, lifecycle transition and domain rules.
4. Apply canonical record mutation.
5. Insert lifecycle/audit evidence and an outbox event with a stable event ID.
6. Commit.
7. A worker claims outbox rows with a bounded lease; publishes/dispatches idempotently.
8. Record attempt, result and completion; retry transient failures with backoff; move exhausted events to a dead-letter state with operator visibility.
9. Consumers deduplicate by event ID and maintain their own processed watermark.

A worker must never hold a database transaction open while waiting for an external AI, weather, MQTT or notification provider. Do not introduce a second message broker as a source of truth; PostgreSQL outbox is the durable hand-off until measured scale justifies a broker.

## 6. API and package boundaries

- Route handlers perform transport validation and delegate to application/domain services; they should not duplicate business rules.
- Domain services own invariants and lifecycle transitions.
- Repository/data-access functions own SQL and tenant scoping conventions.
- Shared contracts define DTOs, event envelopes, error codes and schema versions.
- Workers call the same application/domain services or explicit consumer handlers; they must not bypass authorization or lifecycle rules.
- Web, Android and device clients consume the same versioned API contracts. No client connects directly to tenant tables.
- Cross-module writes are prohibited unless mediated by the owning module's application service or a documented database constraint/trigger that enforces a narrow invariant.

## 7. Failure and degradation policy

| Dependency failure | Required behavior |
|---|---|
| AI provider unavailable | Queue/retry advisory work; preserve observations and core farm workflows. |
| Weather provider unavailable | Show last-known value with timestamp/stale marker or unavailable; never imply current conditions. |
| MQTT/device offline | Retain local capture/outbox; show last-seen and data freshness; do not fabricate telemetry. |
| Notification provider unavailable | Persist notification intent and retry; do not roll back committed farm action. |
| Analytics worker delayed | Show last successful projection watermark; core write path remains available. |
| PostgreSQL unavailable | Fail closed for server-authoritative writes; clients may retain explicitly pending offline commands. |
| OIDC/JWKS unavailable | Apply documented verification/cache policy; do not bypass token validation or infer identity. |

## 8. Required contract tests

Before a module is accepted, its tests must demonstrate:

- tenant A cannot read or mutate tenant B data through API, SQL/RLS, sync, worker or export paths;
- role × route × HTTP method × object scope produces the declared authorization outcome;
- membership suspension/revocation and device credential rotation serialize safely against in-flight operations;
- pooled connections do not leak tenant or identity context;
- duplicate delivery, retry, out-of-order delivery and worker restart do not duplicate business effects;
- transaction rollback leaves no orphan audit/outbox/event side effects;
- AI/weather/notification outages do not break core workflows;
- stale projections identify their watermark and can be rebuilt;
- schema and event version changes are backward-compatible or explicitly versioned;
- all consequential changes are attributable and observable without logging secrets or private media.

## 9. Delivery gates

**Gate A — Foundation integrity:** migrations, constraints, RLS, role grants, identity, audit, tenant context and pool isolation are green.

**Gate B — Domain integrity:** lifecycle transitions, role/object authorization, idempotency and concurrency tests are green.

**Gate C — Cross-engine integrity:** outbox delivery, consumer deduplication, replay, failure isolation and contract compatibility are green.

**Gate D — Operational integrity:** backup/restore, observability, queue recovery, capacity limits, secrets, TLS and disaster procedures are verified in disposable/staging environments.

**Gate E — Release authorization:** evidence is reviewed; owner explicitly approves merge/deployment. CI green alone is not release authorization.

## 10. Current review boundary

This contract does not imply that Web, Android, AI, weather, IoT actuation, analytics workers or all outbox consumers are implemented. Their implementation status must be tracked separately in the roadmap and implementation status. Do not create placeholder services or speculative migrations merely to make the repository look complete.

For the active tenant-security review, continue to prioritize route/object authorization, RLS/privilege inventories, membership/device concurrency, and runtime identity boundaries. Cross-engine implementation should follow only after these foundational gates are demonstrably green.
