# TSRFARM — Route Authorization Manifest

**Snapshot:** 2026-12-24  
**Source:** route handlers on `security/tsrfarm-route-auth-source-audit`; registration baseline: `apps/api/test/route-inventory.test.ts`.  
**Status:** Source-reviewed policy classification; runtime authorization acceptance remains OPEN.

This is the per-method/path policy ledger for the current registered API inventory. The route-inventory test proves registration parity only. This manifest records the base authorization and known secondary checks found in handlers; it does not prove that every denial path is tested.

| # | Method | Route | Policy kind | Permission | Additional guard | Source module |
|---:|---|---|---|---|---|---|
| 1 | GET | `/api/v1/crops` | `public` | — | published encyclopedia view only | `crops.ts` |
| 2 | GET | `/api/v1/crops/:code` | `public` | — | published encyclopedia view only | `crops.ts` |
| 3 | GET | `/api/v1/identity/me` | `oidc_identity` | — | verified OIDC identity and active local user; membership discovery before tenant selection | `identity.ts` |
| 4 | GET | `/api/v1/tenants/:tenantId/command-center` | `tenant_permission` | `farm:read` | finance/inventory require ledger:read; care alerts require care_task:read | `command-center.ts` |
| 5 | GET | `/api/v1/tenants/:tenantId/analytics/overview` | `tenant_permission` | `analytics:read` | financial aggregate additionally requires ledger:read | `analytics.ts` |
| 6 | GET | `/api/v1/tenants/:tenantId/analytics/trends` | `tenant_permission` | `analytics:read` | financial aggregate additionally requires ledger:read | `analytics.ts` |
| 7 | GET | `/api/v1/tenants/:tenantId/farm-inputs` | `tenant_permission` | `ledger:read` | tenant-owned item/cycle relationship; atomic inventory/ledger writes | `farm-inputs.ts` |
| 8 | POST | `/api/v1/tenants/:tenantId/farm-inputs` | `tenant_permission` | `ledger:write` | tenant-owned item/cycle relationship; atomic inventory/ledger writes | `farm-inputs.ts` |
| 9 | GET | `/api/v1/tenants/:tenantId/farm-inputs/:itemId/movements` | `tenant_permission` | `ledger:read` | tenant-owned item/cycle relationship; atomic inventory/ledger writes | `farm-inputs.ts` |
| 10 | POST | `/api/v1/tenants/:tenantId/farm-inputs/:itemId/receipts` | `tenant_permission` | `ledger:write` | tenant-owned item/cycle relationship; atomic inventory/ledger writes | `farm-inputs.ts` |
| 11 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/farm-inputs/:itemId/consumptions` | `tenant_permission` | `ledger:write` | tenant-owned item/cycle relationship; atomic inventory/ledger writes | `farm-inputs.ts` |
| 12 | GET | `/api/v1/tenants/:tenantId/production-costing-policies` | `tenant_permission` | `ledger:read` | policy state/version/approval transition validation | `production-costing-policies.ts` |
| 13 | GET | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId` | `tenant_permission` | `ledger:read` | policy state/version/approval transition validation | `production-costing-policies.ts` |
| 14 | GET | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId/readiness` | `tenant_permission` | `ledger:read` | policy state/version/approval transition validation | `production-costing-policies.ts` |
| 15 | GET | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId/decision-evidence` | `tenant_permission` | `ledger:read` | policy state/version/approval transition validation | `production-costing-policies.ts` |
| 16 | POST | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId/decision-evidence` | `tenant_permission` | `costing:manage` | policy state/version/approval transition validation | `production-costing-policies.ts` |
| 17 | POST | `/api/v1/tenants/:tenantId/production-costing-policies` | `tenant_permission` | `costing:manage` | policy state/version/approval transition validation | `production-costing-policies.ts` |
| 18 | POST | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId/rules` | `tenant_permission` | `costing:manage` | policy state/version/approval transition validation | `production-costing-policies.ts` |
| 19 | POST | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId/approve` | `tenant_permission` | `costing:manage` | policy state/version/approval transition validation | `production-costing-policies.ts` |
| 20 | GET | `/api/v1/tenants/:tenantId/farms` | `tenant_permission` | `farm:read` | create assigns actor tenant server-side | `tenants.ts` |
| 21 | POST | `/api/v1/tenants/:tenantId/farms` | `tenant_permission` | `farm:write` | create assigns actor tenant server-side | `tenants.ts` |
| 22 | PATCH | `/api/v1/tenants/:tenantId/farms/:farmId` | `tenant_permission` | `farm:write` | farm ID scoped to actor tenant | `tenants.ts` |
| 23 | GET | `/api/v1/tenants/:tenantId/farms/:farmId/plots` | `tenant_permission` | `plot:read` | parent farm and plot tenant relationship | `tenants.ts` |
| 24 | POST | `/api/v1/tenants/:tenantId/farms/:farmId/plots` | `tenant_permission` | `plot:write` | parent farm and plot tenant relationship | `tenants.ts` |
| 25 | PATCH | `/api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId` | `tenant_permission` | `plot:write` | parent farm and plot tenant relationship | `tenants.ts` |
| 26 | POST | `/api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId/archive` | `tenant_permission` | `plot:archive` | parent farm and plot tenant relationship | `tenants.ts` |
| 27 | GET | `/api/v1/tenants/:tenantId/plots/:plotId/planting-cycles` | `tenant_permission` | `cycle:read` | plot/crop/variety relation validated | `cultivation.ts` |
| 28 | POST | `/api/v1/tenants/:tenantId/plots/:plotId/planting-cycles` | `tenant_permission` | `cycle:write` | plot/crop/variety relation validated | `cultivation.ts` |
| 29 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stage` | `tenant_permission` | `cycle:write` | cycle locked; lifecycle/stage transition validated | `cultivation.ts` |
| 30 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/status` | `tenant_permission` | `cycle:write` | cycle locked; lifecycle/stage transition validated | `cultivation.ts` |
| 31 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations` | `tenant_permission` | `observation:read` | cycle ownership; mutation idempotency; media bound to canonical observation | `cultivation.ts` |
| 32 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations` | `tenant_permission` | `observation:write` | cycle ownership; mutation idempotency; media bound to canonical observation | `cultivation.ts` |
| 33 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations/:clientMutationId/media` | `tenant_permission` | `observation:write` | cycle ownership; mutation idempotency; media bound to canonical observation | `cultivation.ts` |
| 34 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/field-guide` | `tenant_permission` | `cycle:read` | cycle tenant boundary; read-only projection | `cultivation/recovery` |
| 35 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/events` | `tenant_permission` | `cycle:read` | cycle tenant boundary; read-only projection | `cultivation/recovery` |
| 36 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/recovery-timeline` | `tenant_permission` | `cycle:read` | cycle tenant boundary; read-only projection | `cultivation/recovery` |
| 37 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/recovery-intelligence` | `tenant_permission` | `cycle:read` | cycle tenant boundary; read-only projection | `cultivation/recovery` |
| 38 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/decision-support-evidence` | `tenant_permission_plus_role_guard` | `plant_health:read` | also roleCan(soil_health:interpret) and roleCan(cycle:read) | `decision-support-evidence.ts` |
| 39 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks` | `tenant_permission` | `care_task:read` | cycle/assignee/source observation tenant and cycle match | `operations.ts` |
| 40 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks` | `tenant_permission` | `care_task:write` | cycle/assignee/source observation tenant and cycle match | `operations.ts` |
| 41 | GET | `/api/v1/tenants/:tenantId/care-calendar` | `tenant_permission` | `care_task:read` | tenant-scoped joins; Jakarta date range bounded | `care-calendar.ts` |
| 42 | GET | `/api/v1/tenants/:tenantId/care-templates` | `tenant_permission` | `care_task:read` | tenant-owned template and published version | `care-templates.ts` |
| 43 | POST | `/api/v1/tenants/:tenantId/care-templates` | `tenant_permission` | `care_task:write` | tenant-owned template and published version | `care-templates.ts` |
| 44 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/apply-template` | `tenant_permission` | `care_task:write` | cycle/crop match; published template version; idempotent | `care-templates.ts` |
| 45 | PATCH | `/api/v1/tenants/:tenantId/care-tasks/:taskId/assignment` | `tenant_permission` | `care_task:write` | assignee active tenant membership | `operations.ts` |
| 46 | POST | `/api/v1/tenants/:tenantId/care-tasks/:taskId/start` | `tenant_permission` | `care_task:complete` | task lifecycle; field worker must be assignee | `operations.ts` |
| 47 | POST | `/api/v1/tenants/:tenantId/care-tasks/:taskId/complete` | `tenant_permission` | `care_task:complete` | task lifecycle; field worker must be assignee | `operations.ts` |
| 48 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/:taskId/outcome-evaluations` | `tenant_permission_plus_role_guard` | `care_task:read` | POST restricted to owner/admin/agronomist; completed task; append-only | `care-outcomes.ts` |
| 49 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/:taskId/outcome-evaluations` | `tenant_permission_plus_role_guard` | `care_task:assess` | POST restricted to owner/admin/agronomist; completed task; append-only | `care-outcomes.ts` |
| 50 | POST | `/api/v1/tenants/:tenantId/care-tasks/:taskId/cancel` | `tenant_permission` | `care_task:write` | reason required; activity/audit atomic; terminal state | `operations.ts` |
| 51 | GET | `/api/v1/tenants/:tenantId/care-tasks/:taskId/activities` | `tenant_permission` | `care_task:read` | task tenant boundary; append-only activity history | `operations.ts` |
| 52 | GET | `/api/v1/tenants/:tenantId/care-tasks/:taskId/media` | `tenant_permission` | `care_task:read` | task and media tenant ownership; signed URL short-lived | `care-task-media.ts` |
| 53 | POST | `/api/v1/tenants/:tenantId/care-tasks/:taskId/media/upload-intents` | `tenant_permission` | `care_task:complete` | field worker assignment; upload intent expiry/ownership; storage object validation | `care-task-media.ts` |
| 54 | POST | `/api/v1/tenants/:tenantId/care-tasks/:taskId/media/:assetId/confirm` | `tenant_permission` | `care_task:complete` | field worker assignment; upload intent expiry/ownership; storage object validation | `care-task-media.ts` |
| 55 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments` | `tenant_permission` | `treatment:read` | same-cycle task relation; append-only/idempotent | `operations.ts` |
| 56 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments` | `tenant_permission` | `treatment:write` | same-cycle task relation; append-only/idempotent | `operations.ts` |
| 57 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests` | `tenant_permission` | `harvest:read` | cycle lifecycle and quantity validation | `operations.ts` |
| 58 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests` | `tenant_permission` | `harvest:write` | cycle lifecycle and quantity validation | `operations.ts` |
| 59 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger` | `tenant_permission` | `ledger:read` | source resource same cycle; append-only/idempotent | `operations.ts` |
| 60 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger` | `tenant_permission` | `ledger:write` | source resource same cycle; append-only/idempotent | `operations.ts` |
| 61 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/economics` | `tenant_permission` | `ledger:read` | currency-separated aggregate | `operations.ts` |
| 62 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/performance` | `tenant_permission` | `cycle:read` | finance and stock aggregate additionally require ledger:read | `operations.ts` |
| 63 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests/:harvestId/stock-lot` | `tenant_permission` | `harvest:write` | harvest lock; one lot; receipt movement and audit atomic | `operations.ts` |
| 64 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots` | `tenant_permission` | `harvest:read` | tenant/cycle-scoped lots | `operations.ts` |
| 65 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots/:lotId/sales` | `tenant_permission` | `ledger:read` | lot lock; oversell rejected; sale, stock movement and ledger atomic | `operations.ts` |
| 66 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots/:lotId/sales` | `tenant_permission` | `ledger:write` | lot lock; oversell rejected; sale, stock movement and ledger atomic | `operations.ts` |
| 67 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases` | `tenant_permission` | `plant_health:read` | source observation must match tenant/cycle | `plant-health.ts` |
| 68 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases` | `tenant_permission` | `plant_health:write` | source observation must match tenant/cycle | `plant-health.ts` |
| 69 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/assessments` | `tenant_permission_conditional` | `plant_health:write or plant_health:assess` | expert_review selects plant_health:assess; diagnosis and role restrictions | `plant-health.ts` |
| 70 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/assessments` | `tenant_permission_conditional` | `plant_health:write or plant_health:assess` | expert_review selects plant_health:assess; diagnosis and role restrictions | `plant-health.ts` |
| 71 | PATCH | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/status` | `tenant_permission_plus_role_guard` | `plant_health:write` | resolution owner/admin/agronomist; valid transition and summary | `plant-health.ts` |
| 72 | GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/followups` | `tenant_permission` | `plant_health:read` | open case; canonical observation; same-case treatment; append-only/idempotent | `plant-health.ts` |
| 73 | POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/followups` | `tenant_permission` | `plant_health:write` | open case; canonical observation; same-case treatment; append-only/idempotent | `plant-health.ts` |
| 74 | GET | `/api/v1/tenants/:tenantId/plots/:plotId/soil-samples` | `tenant_permission` | `soil_health:read` | sample and parent plot tenant relationship | `soil-health.ts` |
| 75 | POST | `/api/v1/tenants/:tenantId/plots/:plotId/soil-samples` | `tenant_permission` | `soil_health:write` | sample and parent plot tenant relationship | `soil-health.ts` |
| 76 | GET | `/api/v1/tenants/:tenantId/plots/:plotId/soil-samples/:sampleId/results` | `tenant_permission` | `soil_health:read` | sample and parent plot tenant relationship | `soil-health.ts` |
| 77 | POST | `/api/v1/tenants/:tenantId/plots/:plotId/soil-samples/:sampleId/results` | `tenant_permission` | `soil_health:interpret` | sample and parent plot tenant relationship | `soil-health.ts` |
| 78 | GET | `/api/v1/tenants/:tenantId/plots/:plotId/soil-samples/:sampleId/interpretation-context` | `tenant_permission` | `soil_health:interpret` | sample and parent plot tenant relationship | `soil-health.ts` |
| 79 | GET | `/api/v1/tenants/:tenantId/sync/devices` | `tenant_permission_plus_role_guard` | `device:manage` | owner/admin only; device tenant ownership | `devices.ts` |
| 80 | POST | `/api/v1/tenants/:tenantId/sync/devices` | `tenant_permission_plus_role_guard` | `device:manage` | owner/admin only; device tenant ownership | `devices.ts` |
| 81 | POST | `/api/v1/tenants/:tenantId/sync/devices/:deviceId/enrollment/reissue` | `tenant_permission_plus_role_guard` | `device:manage` | owner/admin only; device tenant ownership | `devices.ts` |
| 82 | POST | `/api/v1/tenants/:tenantId/sync/devices/:deviceId/activate` | `tenant_permission_plus_role_guard` | `device:manage` | owner/admin only; device tenant ownership | `devices.ts` |
| 83 | POST | `/api/v1/tenants/:tenantId/sync/devices/:deviceId/credentials/rotate` | `tenant_permission_plus_role_guard` | `device:manage` | owner/admin only; device tenant ownership | `devices.ts` |
| 84 | PATCH | `/api/v1/tenants/:tenantId/sync/devices/:deviceId/assignment` | `tenant_permission` | `care_task:write` | assignee active tenant membership | `operations.ts` |
| 85 | POST | `/api/v1/tenants/:tenantId/sync/devices/:deviceId/revoke` | `tenant_permission_plus_role_guard` | `device:manage` | owner/admin only; device tenant ownership | `devices.ts` |
| 86 | POST | `/api/v1/tenants/:tenantId/sync/batches` | `tenant_permission_plus_device` | `sync:push` | active device credential bound to tenant/membership | `sync.ts` |
| 87 | GET | `/api/v1/tenants/:tenantId/sync/changes` | `tenant_permission_plus_device` | `sync:pull` | active device credential bound to tenant/membership | `sync.ts` |
| 88 | POST | `/api/v1/tenants/:tenantId/sync/bootstrap` | `tenant_permission_plus_device` | `sync:pull` | active device credential; session bound to device | `bootstrap.ts` |
| 89 | POST | `/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/complete` | `tenant_permission` | `care_task:complete` | task lifecycle; field worker must be assignee | `operations.ts` |
| 90 | POST | `/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/invalidate` | `tenant_permission_plus_role_guard` | `device:manage` | owner/admin recovery; no device credential required | `bootstrap.ts` |
| 91 | GET | `/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/items` | `tenant_permission_plus_device` | `sync:pull` | session and verified creating device match | `bootstrap.ts` |\n| 92 | GET | `/api/v1/tenants/:tenantId/plots/:plotId/boundary` | `tenant_permission` | `plot:read` | tenant-owned plot; PostGIS WGS84 geometry projection; strong revision ETag | `plot-boundaries.ts` |\n| 93 | PUT | `/api/v1/tenants/:tenantId/plots/:plotId/boundary` | `tenant_permission` | `plot:write` | tenant-owned plot row lock; GeoJSON/PostGIS validation; optimistic revision; append-only receipt and audit atomic | `plot-boundaries.ts` |

## Policy kinds
- `public`: published public catalog only.
- `oidc_identity`: verified OIDC identity before tenant selection.
- `tenant_permission`: active tenant context and one declared permission.
- `tenant_permission_plus_role_guard`: permission plus explicit role checks.
- `tenant_permission_plus_device`: permission plus authenticated device credential.
- `tenant_permission_conditional`: permission chosen from request content.

## Critical conditional controls
- Command Center uses `farm:read`; finance/inventory require `ledger:read`, care alerts require `care_task:read`.
- Analytics uses `analytics:read`; finance aggregates additionally require `ledger:read`.
- Decision-support evidence uses base `plant_health:read` and also checks `soil_health:interpret` and `cycle:read`.
- Plant Health assessment selects `plant_health:assess` for expert review; otherwise `plant_health:write`.
- Care media read uses `care_task:read`; upload intent/confirm use `care_task:complete` and task assignment/storage checks.
- Device administration uses `device:manage` plus owner/admin. Sync and device-bound bootstrap require a verified device credential. Bootstrap invalidation is owner/admin recovery and intentionally has no device-credential requirement.

## Acceptance remains OPEN
1. Build executable parity between actual route handler policy and this manifest; fail on unclassified or changed handlers.
2. Run six-role probes for every critical permission family.
3. Probe guessed foreign IDs and mismatched nested parent/child identifiers.
4. For denied writes, prove no domain mutation, audit-success event, ledger row, sync receipt, or outbox side effect persists.
5. Verify pooled PostgreSQL tenant context isolation.
6. Do not interpret this source manifest as production security sign-off.

**Inventory:** 91 unique method/path patterns.  
**Decision:** authorization acceptance remains OPEN.
