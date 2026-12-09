# Product Requirements Document (PRD)

**Version:** 0.1  
**Status:** Draft

## 1. Objectives
1. Provide a reliable multi-tenant workspace for agricultural operations.
2. Support many crops and varieties without crop-specific schema hardcoding.
3. Capture traceable observations and care activities.
4. Support field work with intermittent connectivity.
5. Provide safe, evidence-backed AI assistance.
6. Enable commercial plans and usage controls.

## 2. Scope
### MVP
- Authentication, tenants, memberships, roles and resource scopes.
- Farm and plot registry.
- Crop/variety catalog.
- Configurable growth stages and metrics.
- Planting-cycle lifecycle.
- Observation capture and media metadata.
- Care templates, tasks and completion records.
- Web dashboard.
- Android field capture and offline sync.
- Audit and tenant isolation controls.

### Release 1
- AI image screening and curated agronomy retrieval.
- Weather ingestion and contextual alerts.
- Harvest and basic cost reporting.
- Subscription and entitlement enforcement.

### Later releases
- IoT telemetry/device management.
- Advanced analytics and yield forecasting.
- Enterprise integrations.

## 3. Roles
| Role | Access summary |
|---|---|
| Platform operator | Platform-level operations; privileged and audited |
| Tenant owner | Tenant settings, billing, members, tenant data |
| Tenant admin | Delegated tenant administration |
| Farm manager | Assigned farms/plots and operations |
| Agronomist | Assigned observations, diagnosis review, advice |
| Field worker | Assigned tasks and field observations |
| Viewer | Read-only access within assigned scope |

Authorization is permission-based and scoped to tenant and assigned resources. A role label alone must not grant cross-tenant access.

## 4. Functional requirements
### FR-01 Identity and tenancy
Users authenticate securely; one user may join multiple tenants. The server derives tenant context from verified membership. Requests without valid membership are denied.
**Acceptance:** cross-tenant read/write attempts fail at API and database layers.

### FR-02 Farms and plots
Authorized members can create farms and plots, capture area/location/soil/media/irrigation context, and optionally define validated plot geometry.
**Acceptance:** farm and plot references cannot cross tenant boundaries.

### FR-03 Crop catalog
Maintain crops, varieties, growth stages and typed crop metrics. Agronomy targets carry source and applicability metadata.
**Acceptance:** a new crop metric does not require a dedicated database column or migration.

### FR-04 Planting cycle
A cycle belongs to a tenant-scoped plot and variety. Validate dates, population, and lifecycle state. Closed-cycle history is retained.
**Acceptance:** dependent records resolve to the same tenant and cycle.

### FR-05 Observations
Record timestamped observations with typed metric values, explicit units, observer, source and optional media.
**Acceptance:** retrying an offline submission does not create duplicate observations.

### FR-06 Care tasks
Generate from versioned templates or create manually. Support assignment, scheduling, valid state transitions, actual quantity/unit, notes and completion evidence.
**Acceptance:** task state transitions are validated and audited.

### FR-07 AI diagnosis
Submit image(s) with crop-cycle context. Process asynchronously. Return hypotheses, evidence, uncertainty and inspection steps. Support human review and model/version traceability.
**Acceptance:** failed jobs can be retried safely; uncertain results are not presented as confirmed.

### FR-08 Weather and IoT
Capture provider, location, units, and observation/forecast timestamps. Authenticate and validate telemetry.
**Acceptance:** duplicate and out-of-order telemetry is handled deterministically.

### FR-09 Harvest and economics
Record harvest date, quantity, unit, grade and optional sale value. Link expenses/revenues to cycles. Distinguish actual, estimated and predicted values.

### FR-10 SaaS billing
Plans define feature and usage entitlements. Subscription changes and payment webhooks are authenticated, audited and idempotent.

## 5. Non-functional requirements
- Tenant isolation enforced in backend and PostgreSQL.
- Secure transport and secret management.
- Backup and restore testing.
- Observability for API, workers, queue, sync and AI.
- Offline support for critical field capture.
- Idempotent retryable mutations.
- Versioned API and migrations.
- Mobile-first accessible UX.
- Data export/deletion workflows consistent with applicable obligations.

## 6. Core user journeys
1. Register → create tenant → farm → plot.
2. Select crop/variety → create cycle → create care plan.
3. Capture observation → attach photo → sync → review history.
4. Complete task → record actual input/treatment → evaluate.
5. Submit photo → AI screening → review evidence → confirm/escalate.
6. Record harvest → review yield and cycle economics.
7. Invite member → assign role and resource scope.

## 7. MVP exit criteria
- Critical tenant isolation tests pass.
- Migrations apply from an empty database and supported prior schema.
- Farm-to-plot-to-cycle-to-observation workflow passes E2E.
- Offline retries do not duplicate observations.
- Care-task transitions and audit records are correct.
- Backup restore is demonstrated.
- Pilot users complete core workflows without blockers.
- No unresolved P0 security or data-integrity issue.