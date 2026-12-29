# TSRFARM — Route Authorization Matrix

**Snapshot:** `integration/tsrfarm-plant-health-effectiveness`, 2026-12-24  
**Status:** 116 route patterns are registered, including A1 immutable evidence snapshots, A2 governed knowledge matching, A3 immutable analysis runs and A4 human review ledger; full route × role × method × object integration acceptance remains OPEN.  
**Purpose:** Enumerate every registered API route in the current API composition and bind it to its authentication, permission and object-scope requirements.

This matrix is derived from route registration in `apps/api/src/app.ts` and route modules. It is not proof that every authorization branch has passing adversarial integration coverage. Update this inventory whenever a route is added, removed or changes its permission contract.

## 1. Global enforcement model

- Tenant routes use `withTenantContext`: verified OIDC token → active local user → locked active tenant membership → role permission → transaction-local tenant context → route work → commit.
- Tenant-scoped database work and its audit writes execute on the same checked-out connection and transaction.
- Device-gated sync/bootstrap routes additionally call `authenticateSyncDevice`; device identity is resolved from the credential header, not trusted from a JSON `deviceId`. The bootstrap `invalidate` route is intentionally excluded: it is an administrative recovery control requiring an active owner/admin identity and `device:manage`, but not a device credential, so an administrator can invalidate a session when its device is unavailable, compromised or revoked.
- Device administration routes require `device:manage` and the additional `adminOnly(actor.role)` guard (owner/admin only).
- Public crop encyclopedia routes read only the published view and do not use tenant identity.
- `GET /api/v1/identity/me` verifies OIDC identity and discovers active memberships in its own pre-tenant transaction.

## 2. Exact route inventory

| Method | Route | Authentication | Permission / extra guard | Object and tenant boundary |
|---|---|---|---|---|
| GET | `/api/v1/crops` | Public | Published catalog only | Published read view; bounded query/pagination |
| GET | `/api/v1/crops/:code` | Public | Published catalog only | Exact published crop code |
| GET | `/api/v1/identity/me` | OIDC bearer | Active local identity; no tenant selected yet | Issuer + subject; active memberships and tenants only; no-store |
| GET | `/api/v1/tenants/:tenantId/command-center` | OIDC + active membership | `farm:read`; financial/inventory payload additionally requires `ledger:read`; care alerts require `care_task:read` | Tenant-scoped operational summary; currency and quantity units remain separated; role-filtered sensitive sections |
| GET | `/api/v1/tenants/:tenantId/farms` | OIDC + active membership | `farm:read` | RLS tenant context |
| POST | `/api/v1/tenants/:tenantId/farms` | OIDC + active membership | `farm:write` | Actor tenant ID assigned server-side |
| PATCH | `/api/v1/tenants/:tenantId/farms/:farmId` | OIDC + active membership | `farm:write` | Farm ID + actor tenant predicate |
| GET | `/api/v1/tenants/:tenantId/farms/:farmId/plots` | OIDC + active membership | `plot:read` | Parent farm verified in actor tenant |
| POST | `/api/v1/tenants/:tenantId/farms/:farmId/plots` | OIDC + active membership | `plot:write` | Parent farm verified in actor tenant |
| PATCH | `/api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId` | OIDC + active membership | `plot:write` | Plot, parent farm and tenant relationship |
| POST | `/api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId/archive` | OIDC + active membership | `plot:archive` | Plot, parent farm and tenant relationship |
| GET | `/api/v1/tenants/:tenantId/plots/:plotId/planting-cycles` | OIDC + active membership | `cycle:read` | Plot ID + actor tenant |
| POST | `/api/v1/tenants/:tenantId/plots/:plotId/planting-cycles` | OIDC + active membership | `cycle:write` | Active plot + actor tenant; crop/variety relation checked |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stage` | OIDC + active membership | `cycle:write` | Cycle locked by ID + actor tenant; stage must belong to cycle crop |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/status` | OIDC + active membership | `cycle:write` | Cycle locked by ID + actor tenant; lifecycle transition validated |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations` | OIDC + active membership | `observation:read` | Cycle ID + actor tenant |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations` | OIDC + active membership | `observation:write` | Cycle ID + actor tenant; client mutation idempotency |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/field-guide` | OIDC + active membership | `cycle:read` | Cycle ID + actor tenant; published knowledge only |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/events` | OIDC + active membership | `cycle:read` | Cycle ID + actor tenant |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/recovery-timeline` | OIDC + active membership | `cycle:read` | Tenant/cycle-scoped observation chronology, canonical metric values and linked human care evaluations; bounded cursor pagination; no inferred agronomic benefit |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/recovery-intelligence` | OIDC + active membership | `cycle:read` | Tenant/cycle-scoped metric trends, as-of-date approved interpretation evidence and human care evaluations; canonical units only; stage-specific interpretation withheld because historical observation stage is not stored; read-only, no automated treatment actions |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks` | OIDC + active membership | `care_task:read` | Cycle ID + actor tenant |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks` | OIDC + active membership | `care_task:write` | Cycle active/planned; assignee and source observation verified in same tenant/cycle; idempotency hash |
| GET | `/api/v1/tenants/:tenantId/care-calendar` | OIDC + active membership | `care_task:read` | Actor-tenant task filter; farm/plot/cycle joins remain tenant-scoped; Jakarta-local date range capped at 90 days; optional status filter; maximum 500 rows; no-store |
| GET | `/api/v1/tenants/:tenantId/care-templates` | OIDC + active membership | `care_task:read` | Tenant-owned templates; published versions only |
| POST | `/api/v1/tenants/:tenantId/care-templates` | OIDC + active membership | `care_task:write` | Crop catalog and growth-stage ownership validated; tenant template ownership |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/apply-template` | OIDC + active membership | `care_task:write` | Cycle tenant/crop match; published template version; idempotent per template item |
| PATCH | `/api/v1/tenants/:tenantId/care-tasks/:taskId/assignment` | OIDC + active membership | `care_task:write` | Task locked in actor tenant; assignee must be active tenant membership |
| POST | `/api/v1/tenants/:tenantId/care-tasks/:taskId/start` | OIDC + active membership | `care_task:complete` | Assigned task locked; field worker must be assignee |
| POST | `/api/v1/tenants/:tenantId/care-tasks/:taskId/complete` | OIDC + active membership | `care_task:complete` | Assigned/in-progress task locked; field worker must be assignee; completion audit atomic |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/:taskId/outcome-evaluations` | OIDC + active membership | `care_task:read` | Task/cycle/tenant scoped; immutable evaluation history |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/:taskId/outcome-evaluations` | OIDC + active membership | `care_task:assess` + owner/admin/agronomist | Completed task; exact baseline and linked follow-up observation; canonical-unit metric snapshot; explicit human interpretation; append-only and idempotent |
| POST | `/api/v1/tenants/:tenantId/care-tasks/:taskId/cancel` | OIDC + active membership | `care_task:write` | Open/assigned/in-progress task locked; reason, actor and timestamp required; activity + audit atomic; terminal state |
| GET | `/api/v1/tenants/:tenantId/care-tasks/:taskId/activities` | OIDC + active membership | `care_task:read` | Task ID + actor tenant; append-only activity history; bounded result |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases` | OIDC + active membership | `plant_health:read` | Cycle ID + actor tenant; bounded case history |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshot` | OIDC + active membership | `cycle:read` | A1 read-only bounded snapshot; tenant/cycle-scoped observations, metrics, cases, soil metadata and provenance; private media paths excluded |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/knowledge-matches` | OIDC + active membership | `plant_health:read` | A2 exact applicability against approved plant-health evidence; explicit as-of date; historical observation stages; conflict-preserving and read-only |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/differential` | OIDC + active membership | `plant_health:read` | A3 deterministic read-only composition of bounded A1 evidence, exact A2 applicability and published engine-compatible rules; tenant/cycle scoped; request-time fingerprints, no writes or diagnosis confirmation |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots` | OIDC + active membership | `plant_health:assess` | Captures bounded server-assembled A1 differential input; idempotent clientMutationId; forced tenant RLS; immutable and append-only; no partial snapshot on truncation |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots/:snapshotId` | OIDC + active membership | `plant_health:read` | Reads exact immutable snapshot by tenant, cycle and snapshot ID; no storage paths or cross-tenant lookup |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots/:snapshotId/runs` | OIDC + active membership | `plant_health:assess` | Executes deterministic A2/A3 against one exact immutable snapshot; records input/result hashes, engine version and exact published rule manifest in append-only ledger |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs` | OIDC + active membership | `plant_health:read` | Lists the latest bounded analysis-run metadata for one tenant cycle; validates limit 1–25 and returns no cross-tenant records |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/reproducibility-manifest` | OIDC + active membership | `plant_health:read` | Read-only deterministic A20 manifest; recomputes snapshot/A2/rule/input/result hashes, includes bounded review/advisory/follow-up/audit references, no-store; exact tenant/cycle/run scope. Historical engine replay is not claimed without immutable build identity. |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/reviews` | OIDC + active membership | `plant_health:review` (agronomist only) | Appends a review bound to exact immutable run result hash; candidate/evidence IDs must exist in run; creator cannot review own run |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/reviews` | OIDC + active membership | `plant_health:read` | Reads bounded immutable review history for exact tenant/cycle/run identity |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots/:snapshotId/runs/:runId` | OIDC + active membership | `plant_health:read` | Reads immutable run, A2 provenance, rule-set manifest and differential result by tenant/cycle/snapshot/run identity |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases` | OIDC + active membership | `plant_health:write` | Active/planned cycle; optional source observation must belong to same tenant/cycle; idempotent |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/assessments` | OIDC + active membership | `plant_health:read` | Case + cycle + actor tenant; append-only assessment history |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/assessments` | OIDC + active membership | `plant_health:write`; `plant_health:assess` for expert review | Case locked in actor tenant/cycle; confirmed diagnosis requires expert review or laboratory method |
| PATCH | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/status` | OIDC + active membership | `plant_health:write`; owner/admin/agronomist for resolution | Case locked; allowed transitions only; resolution summary and authorized resolver required |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/followups` | OIDC + active membership | `plant_health:read` | Case/cycle/tenant-scoped follow-up history joined to canonical observations and optional treatment |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/followups` | OIDC + active membership | `plant_health:write` | Open case; exactly one existing/new canonical observation; chronology and optional same-case treatment validated; append-only, idempotent, duplicate case+observation rejected |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments` | OIDC + active membership | `treatment:read` | Cycle ID + actor tenant |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments` | OIDC + active membership | `treatment:write` | Active cycle; optional care task must belong to same cycle; append-only; idempotency hash |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests` | OIDC + active membership | `harvest:read` | Cycle ID + actor tenant |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests` | OIDC + active membership | `harvest:write` | Active/harvested cycle; quantity validation; append-only; idempotency hash |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger` | OIDC + active membership | `ledger:read` | Cycle ID + actor tenant |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger` | OIDC + active membership | `ledger:write` | Cycle ID + actor tenant; source resource must match same cycle; append-only; idempotency hash |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/economics` | OIDC + active membership | `ledger:read` | Aggregated cost/revenue by currency; no cross-currency netting |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/performance` | OIDC + active membership | `cycle:read`; finance and stock aggregates additionally require `ledger:read` | Operational metrics available to cycle readers; economics and stock aggregates return null without ledger permission; harvest quantities grouped by unit |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests/:harvestId/stock-lot` | OIDC + active membership | `harvest:write` | Locks harvest record; derives accepted quantity; one stock lot per harvest; appends receipt movement and audit atomically |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots` | OIDC + active membership | `harvest:read` | Tenant/cycle-scoped stock lots with source harvest, unit, available balance and sale count |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots/:lotId/sales` | OIDC + active membership | `ledger:read` | Sales history for one tenant/cycle stock lot; buyer and financial fields are permission-gated |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots/:lotId/sales` | OIDC + active membership | `ledger:write` | Locks lot; rejects overselling; atomically appends sale, stock movement and harvest revenue ledger entry; idempotency hash |

| GET | `/api/v1/tenants/:tenantId/sync/devices` | OIDC + active membership | `device:manage` + owner/admin | Tenant-owned device rows |
| POST | `/api/v1/tenants/:tenantId/sync/devices` | OIDC + active membership | `device:manage` + owner/admin | Device created under actor tenant |
| POST | `/api/v1/tenants/:tenantId/sync/devices/:deviceId/enrollment/reissue` | OIDC + active membership | `device:manage` + owner/admin | Device ID + actor tenant; row lock |
| POST | `/api/v1/tenants/:tenantId/sync/devices/:deviceId/activate` | OIDC + active membership | `device:manage` + owner/admin | Device ID + actor tenant; enrollment challenge |
| POST | `/api/v1/tenants/:tenantId/sync/devices/:deviceId/credentials/rotate` | OIDC + active membership | `device:manage` + owner/admin | Device ID + actor tenant; credential lifecycle lock |
| PATCH | `/api/v1/tenants/:tenantId/sync/devices/:deviceId/assignment` | OIDC + active membership | `device:manage` + owner/admin | Device + membership both scoped to actor tenant |
| POST | `/api/v1/tenants/:tenantId/sync/devices/:deviceId/revoke` | OIDC + active membership | `device:manage` + owner/admin | Device ID + actor tenant; revoke/audit atomic |
| POST | `/api/v1/tenants/:tenantId/sync/batches` | OIDC + active membership + device credential | `sync:push` | Verified device, tenant, cycle and idempotent operation receipts |
| GET | `/api/v1/tenants/:tenantId/sync/changes` | OIDC + active membership + device credential | `sync:pull` | Verified device + tenant-scoped cursor/change feed |
| POST | `/api/v1/tenants/:tenantId/sync/bootstrap` | OIDC + active membership + device credential | `sync:pull` | Snapshot rows tenant-scoped; session bound to verified device |
| POST | `/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/complete` | OIDC + active membership + device credential | `sync:pull` | Session + tenant + verified creating device |
| POST | `/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/invalidate` | OIDC + active membership | `device:manage` + owner/admin | Session + actor tenant; administrative recovery action, independent of device credential |
| GET | `/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/items` | OIDC + active membership + device credential | `sync:pull` | Session + tenant + verified creating device |

**Exact route-registration count:** 99 API route patterns, enforced by `apps/api/test/route-inventory.test.ts`. This table is a security summary; the test is the canonical drift guard.

## 3. Role permission matrix

| Role | farm:read | farm:write | plot:read | plot:write | plot:archive | cycle:read | cycle:write | observation:read | observation:write | sync:pull | sync:push | device:manage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| owner | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| admin | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| farm_manager | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | N |
| agronomist | Y | N | Y | Y | N | Y | Y | Y | Y | Y | Y | N |
| field_worker | Y | N | Y | N | N | Y | N | Y | Y | Y | Y | N |
| viewer | Y | N | Y | N | N | Y | N | Y | N | Y | N | N |

The device routes apply an additional owner/admin-only check even after the generic permission check. Unknown roles deny all permissions.

## 4. Required route-level adversarial tests

For each tenant route, test:

- Missing/invalid bearer, unknown identity, disabled identity, no membership, suspended/removed membership, suspended tenant and unknown role.
- Every role against the route's declared permission, including the additional owner/admin restriction for device management.
- Same-tenant object, foreign-tenant guessed object, missing object and mismatched nested parent IDs.
- For every denied write: no domain mutation, no lifecycle event, no audit success record, no outbox/receipt side effect.
- Device-gated routes: missing, malformed, invalid, revoked, rotated, wrong-tenant, wrong-membership and wrong-device credentials.
- Bootstrap: another device cannot complete, invalidate or page a session created by a different device.
- Sync: duplicate idempotency key with same payload replays; same key with different payload conflicts; out-of-order/stale lifecycle mutation cannot overwrite newer state.
- Membership/user role changes concurrent with a request: behavior must match the explicitly chosen in-flight authorization policy.
- Pool reuse after commit and rollback must not retain issuer, subject or tenant GUC values.

## 5. Known policy boundary and open decision

Farm assignment semantics remain a product-owner decision. Current role permissions are tenant-wide; do not describe them as farm-level delegated authorization. Do not add farm assignment schema or silently narrow existing behavior without explicit policy approval.

## 6. Closure criteria

This inventory closes only when:
1. Every route above has an executable route × role × method integration test (or a documented, justified public/identity exception).
2. All object/parent checks are covered by adversarial tests.
3. Denied writes prove zero mutation and zero success-side effects.
4. Membership/device concurrency tests prove the chosen serialization/revocation semantics.
5. The route list is generated or checked against Fastify's registered route table in CI so new routes cannot silently bypass this inventory.
6. Database/RLS tests pass under the actual non-owner runtime login.

No merge, production migration, target database mutation or deployment is authorized by this document.


## 7. Automated route coverage snapshot — 2026-12-19

The current test suite exercises every route pattern in the 31-route inventory at least once:

| Route family | Executable coverage |
|---|---|
| Public crop list/detail | `apps/api/test/crops.test.ts`, `apps/api/test/postgres.integration.test.ts` |
| OIDC identity discovery | `apps/api/test/identity.integration.test.ts` |
| Farms and plots, including nested object and cross-tenant probes | `apps/api/test/tenant.integration.test.ts` |
| Planting-cycle list/create, stage/status, observations, events and field guide | `apps/api/test/cultivation.integration.test.ts`, `apps/api/test/tenant.integration.test.ts` |
| Device list/create, enrollment, credential rotation, assignment and revocation | `apps/api/test/devices.integration.test.ts`, `apps/api/test/tenant.integration.test.ts` |
| Sync push/pull and bootstrap create/page/complete/invalidate | `apps/api/test/cultivation.integration.test.ts`, `apps/api/test/devices.integration.test.ts` |
| Authorization lifecycle and lock serialization | `apps/api/test/identity.integration.test.ts`, `apps/api/test/tenant.integration.test.ts`, `apps/api/test/bootstrap-concurrency.integration.test.ts` |

Additional coverage added in this review:
- `PATCH /api/v1/tenants/:tenantId/sync/devices/:deviceId/assignment`: valid same-tenant assignment, cross-tenant membership rejection, viewer denial, unchanged assignment after denial, no audit side effect on denied writes, and unknown-device handling.
- `GET /api/v1/tenants/:tenantId/plots/:plotId/planting-cycles`: owner and viewer read access; viewer cannot mutate cycle status.
- Route-registration drift remains guarded by `apps/api/test/route-inventory.test.ts`.
- Device assignment mismatch now has an explicit negative sync test: a valid device credential presented by a different active tenant member receives 403 `DEVICE_ASSIGNMENT_MISMATCH`, `Cache-Control: no-store`, and leaves both device `last_seen_at` and credential `last_used_at` unchanged.

Latest functional verification: commit `4bc9146182b5310e689182973587869328bf546f` passed [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50457619280), [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50457619395) and [disposable staging rehearsal](https://github.com/galleryabah-source/TSRFarm/actions/runs/50457619281).

### Six-role route verification — 2026-12-19

The PostgreSQL integration fixture now contains all six tenant roles. The tenant integration test invokes the actual farm and plot routes with each role and verifies:
- All six roles can read the farm collection and a farm's plot collection.
- Farm mutation is accepted only for owner, admin and farm_manager.
- Plot creation is accepted only for owner, admin, farm_manager and agronomist.
- field_worker and viewer receive authorization denial for plot creation.
- Every denied plot creation is checked against before/after tenant plot and audit counts; both must remain unchanged.

This executable matrix passed on commit `779953186f1b8dc8902935205354cfbc771e52f1`: API build/unit tests, PostgreSQL integration, browser sync E2E, Database checks and disposable Local Staging Rehearsal all succeeded.

### Plot PATCH six-role authorization matrix — 2026-12-19

The tenant integration suite now exercises `PATCH /api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId` with all six tenant roles:

| Role | Expected result | Side-effect assertion |
|---|---:|---|
| owner | 200 | Updated plot name returned |
| admin | 200 | Updated plot name returned |
| farm_manager | 200 | Updated plot name returned |
| agronomist | 200 | Updated plot name returned |
| field_worker | 403 | Plot name, `updated_at` and `plot.updated` audit count unchanged |
| viewer | 403 | Plot name, `updated_at` and `plot.updated` audit count unchanged |

The test uses a separate Fastify instance to isolate the role matrix from the rate-limit budget of unrelated tenant concurrency tests. This is route-specific evidence; it does not close the full route × role × method × object matrix.

Exact-head verification for commit `2c0d1d9306b9cc9e734fa4b74949f7004c9cc916` completed successfully:

- [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50486670382): build/unit, browser sync E2E and PostgreSQL API integration all passed.
- [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50486670375): PostgreSQL migration/RLS passed.
- [Disposable PostgreSQL rehearsal](https://github.com/galleryabah-source/TSRFarm/actions/runs/50486670384): passed.

These CI results are disposable test-environment evidence, not production database certification.

### Planting-cycle creation six-role authorization matrix — 2026-12-19

The cultivation integration suite now exercises `POST /api/v1/tenants/:tenantId/plots/:plotId/planting-cycles` for all six tenant roles:

| Role | Expected result | Side-effect assertion |
|---|---:|---|
| owner | 201 | Exactly one cycle and one audit event created |
| admin | 201 | Exactly one cycle and one audit event created |
| farm_manager | 201 | Exactly one cycle and one audit event created |
| agronomist | 201 | Exactly one cycle and one audit event created |
| field_worker | 403 | Cycle and audit counts unchanged |
| viewer | 403 | Cycle and audit counts unchanged |

The matrix uses a separate Fastify instance to isolate rate-limit state. It verifies both authorization outcome and persistence/audit effects. This covers the cycle-creation route only; stage, status, observation and other route matrices remain separate evidence.

Exact-head CI for commit `7b9ac9ab69935849b09f77d54370210c85a1ef6e` completed successfully:

- [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50487050724): API build/unit, browser sync E2E and PostgreSQL API integration passed.
- [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50487050778): PostgreSQL migration/RLS passed.
- [Disposable PostgreSQL rehearsal](https://github.com/galleryabah-source/TSRFarm/actions/runs/50487050708): passed.

These results are CI/disposable-environment evidence and do not certify the production database.

### Farm creation six-role authorization matrix — 2026-12-19

The tenant integration suite now exercises `POST /api/v1/tenants/:tenantId/farms` for all six tenant roles:

| Role | Expected result | Side-effect assertion |
|---|---:|---|
| owner | 201 | Exactly one farm and one audit event created |
| admin | 201 | Exactly one farm and one audit event created |
| farm_manager | 201 | Exactly one farm and one audit event created |
| agronomist | 403 | Farm and audit counts unchanged |
| field_worker | 403 | Farm and audit counts unchanged |
| viewer | 403 | Farm and audit counts unchanged |

The matrix uses an isolated Fastify instance and checks persisted farm/audit counts before and after each request. The existing concurrent tenant-isolation fixture count was updated to account for the three newly created authorized role-matrix farms; no authorization expectation was relaxed.

Exact-head CI for commit `26363c4992173d9c3fae32c05baaf84f86759eb6` passed:

- [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50487738293): API build/unit, PostgreSQL API integration and browser sync E2E all passed.
- [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50487738299): PostgreSQL migration/RLS passed.
- [Disposable PostgreSQL rehearsal](https://github.com/galleryabah-source/TSRFarm/actions/runs/50487738304): passed.

The preceding commit `9923347` exposed a stale expected fixture count (actual 5, expected 2) after adding the three authorized farm-create cases. The test fixture expectation was corrected to reflect the new deterministic fixture state, then all exact-head checks passed on `26363c4`. This is a test-fixture accounting correction, not a change to application authorization behavior.

### Remaining closure work

Route presence is not equivalent to exhaustive authorization closure. Still required:
1. Systematic role × route testing for every tenant endpoint, including each role that should be denied.
2. Adversarial object-scope coverage for every nested resource ID and parent mismatch, not only representative endpoints.
3. For every denied write, verify no domain mutation, audit event, outbox event, receipt, credential or snapshot side effect.
4. Device-gated routes need a uniform negative matrix for wrong tenant, wrong device, revoked/rotated credential and membership mismatch.
5. Farm-level assignment remains a product-owner decision; current access is tenant-wide and must not be misrepresented as farm-scoped authorization.

### Cultivation route six-role authorization verification — exact-head validation

The cultivation integration suite exercises the full six-role matrix for the following route permissions:
- cycle:write: planting-cycle creation, stage transition and status transition. owner, admin, farm_manager and agronomist are allowed; field_worker and viewer are denied.
- observation:write: owner, admin, farm_manager, agronomist and field_worker are allowed; viewer is denied.
- cycle:read and observation:read: all six roles are allowed on the cycle collection, observations, field guide and events routes.

Denied cycle writes are checked for unchanged lifecycle-event and audit counts. Denied observation writes are checked for unchanged observation and audit counts. Allowed status transitions assert exactly one lifecycle event and one audit event. This adds route-specific role evidence; foreign-object, device-credential and all remaining write-side-effect cases remain independently required.

Exact-head CI for 0f3f150892e2b428e80a8cc0fb36c3299627c9f7:
- [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50488782617): build/unit, PostgreSQL integration and browser sync E2E PASS.
- [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50488782630): migration, forced-RLS, catalog and runtime privilege checks PASS.
- [Disposable PostgreSQL rehearsal](https://github.com/galleryabah-source/TSRFarm/actions/runs/50488782606): PASS.

These results are limited to CI and disposable PostgreSQL. They do not certify the production database or close the entire route × role × method × object matrix.


### Cross-tenant farm PATCH — adversarial no-side-effect probe

The tenant integration suite now attempts to PATCH the known Beta farm UUID while authenticated as an Alpha owner and scoped to the Alpha tenant route. The request must return `404 RESOURCE_NOT_FOUND`. A privileged CI fixture connection snapshots the Beta farm name, `updated_at`, and matching `farm.updated` audit count before and after; all values must remain identical. This proves the route's tenant predicate rejects the guessed foreign object without a domain or audit side effect. The test is in `apps/api/test/tenant.integration.test.ts` and awaits exact-head API/PostgreSQL CI validation on the commit that introduced it. This closes only the farm PATCH cross-tenant object probe, not the complete route × role × method × object matrix.


### Exact-head validation — cross-tenant farm PATCH probe

Commit `04eec029bcee688c55dd238cc05ead8ffa6f750f` passed all three required CI workflows:
- API checks (run `50706040895`): TypeScript build, API unit tests, PostgreSQL API integration and browser sync E2E all PASS.
- Database checks (run `50706040913`): migration, forced-RLS, restricted runtime login, knowledge/maintenance schema and schema-isolation checks all PASS.
- Disposable local staging rehearsal (run `50706040911`): PASS.

The farm PATCH adversarial test is therefore validated on that exact head. A follow-up cross-tenant plot PATCH test was added afterward in commit `60590f0f73afcceb84964a9cbea2ccaa44df0591`; it probes Beta's known plot and parent farm IDs as an Alpha owner and asserts 404 plus unchanged Beta plot name, `updated_at`, and `plot.updated` audit count. That follow-up is pending exact-head CI and must not be counted as passed until its own workflows complete.


### Tenant denial cache-safety coverage — follow-up

The tenant integration denial matrix now additionally asserts `Cache-Control: no-store` and `Pragma: no-cache` for cross-tenant planting-cycle reads/writes/status probes and cross-tenant device revocation, in addition to the existing farm and plot PATCH probes. This guards against shared/proxy cache retention of tenant-scoped denial responses. Added in commit `202e7aee95542213f8bd9ee359e17c650f275387`; exact-head API, database and staging workflows are pending. The prior commit `6b137dd78c415ac076e74ae4bd04d1265ca53224` passed all three workflows, but that result does not certify this follow-up commit.


### Exact-head validation — cross-tenant plot archive probe

Functional commit `231562db27474d1795d66f6fb30fe67ff79bba64` adds an adversarial request against the archive endpoint using an Alpha owner token with Beta's known plot UUID and parent farm UUID. The request must return `404 RESOURCE_NOT_FOUND`, include `Cache-Control: no-store` and `Pragma: no-cache`, and leave Beta's plot status, `updated_at` and `plot.archived` audit count unchanged.

All required workflows completed successfully on this exact commit:
- API checks (run `50709573681`): TypeScript build/unit, PostgreSQL API integration and browser sync E2E PASS.
- Database checks (run `50709573688`): migrations, forced RLS, catalog and runtime privilege checks PASS.
- Disposable local staging rehearsal (run `50709573627`): PASS.

This closes only the cross-tenant plot archive object probe. It does not close the full route × role × method × object matrix, the remaining device credential permutations, farm-level assignment policy, or live target-database ACL certification. Evidence is limited to CI and disposable PostgreSQL; no production database was accessed or certified.


### Exact-head validation — same-tenant bootstrap device isolation

Commit `68a1b062600fc05dc2c58102bece013580ab564b` adds a same-tenant adversarial bootstrap-session test. A second active device in the same tenant attempts to page and complete the first device's session using its own valid credential. Both attempts must return `404 BOOTSTRAP_SESSION_NOT_FOUND`, include `Cache-Control: no-store` and `Pragma: no-cache`, and leave the original session completion state and item count unchanged.

All five required checks completed successfully on this exact commit:
- API build and test (workflow run `50792308503`, job `156745339116`): PASS.
- API PostgreSQL integration (workflow run `50792308503`, job `156745338627`): PASS.
- Browser sync E2E (workflow run `50792308503`, job `156745339304`): PASS.
- PostgreSQL migration and RLS (workflow run `50792308427`, job `156745338198`): PASS.
- Disposable PostgreSQL rehearsal (workflow run `50792308414`, job `156745338742`): PASS.

This evidence closes only the tested same-tenant wrong-device bootstrap page/complete boundary on the exact commit above. It does not certify every route × role × method × object permutation, production database ACLs, or farm-level delegated authorization. Validation used CI and disposable PostgreSQL; no production database was accessed or modified.


### Exact-head validation — same-tenant bootstrap device isolation

Commit `68a1b062600fc05dc2c58102bece013580ab564b` adds a same-tenant adversarial bootstrap-session test. A second active device in the same tenant attempts to page and complete the first device's session using its own valid credential. Both attempts must return `404 BOOTSTRAP_SESSION_NOT_FOUND`, include `Cache-Control: no-store` and `Pragma: no-cache`, and leave the original session completion state and item count unchanged.

All five required checks completed successfully on this exact commit:
- API build and test (workflow run `50792308503`, job `156745339116`): PASS.
- API PostgreSQL integration (workflow run `50792308503`, job `156745338627`): PASS.
- Browser sync E2E (workflow run `50792308503`, job `156745339304`): PASS.
- PostgreSQL migration and RLS (workflow run `50792308427`, job `156745338198`): PASS.
- Disposable PostgreSQL rehearsal (workflow run `50792308414`, job `156745338742`): PASS.

This evidence closes only the tested same-tenant wrong-device bootstrap page/complete boundary on the exact commit above. It does not certify every route × role × method × object permutation, production database ACLs, or farm-level delegated authorization. Validation used CI and disposable PostgreSQL; no production database was accessed or modified.


## 8. Exact-head verification — 2026-12-21

The latest validated branch head before the next CIME schema change was
`827177db396f4f49ff4f982eef7cbf9156d8d119`. All applicable GitHub Actions
workflows completed successfully on that exact head:

- Web Application Checks — run `50795766687`: PASS.
- API checks — run `50795766692`: API build/unit, PostgreSQL integration and browser sync E2E all PASS.
- Database checks — run `50795766836`: PostgreSQL migration/RLS PASS.
- Disposable PostgreSQL staging rehearsal — run `50795766794`: PASS.

This evidence validates the exact code at `827177d`; it does not validate migration
`0023` or certify a live target database. The PR remains Draft/Open, and no merge,
production database mutation or deployment is authorized.


## CIME schema foundation — exact-head CI evidence (2026-12-21)

Functional branch head `7d33a49b584fd77992c48e6a354cc35bc6447787` adds migration
`0023_cime_lease_metadata_and_transactional_outbox.sql` to all relevant database
validation entry points: database migration/RLS CI, API PostgreSQL integration,
and disposable local PostgreSQL rehearsal. It also updates the ADR and database
workspace documentation.

All applicable workflows passed on this exact functional head:

- PostgreSQL migration/RLS checks — run `50797365762`: PASS.
- Web Application Checks — run `50797365855`: PASS.
- API checks — run `50797365767`: API build/unit, PostgreSQL integration and
  browser sync E2E all PASS.
- Disposable PostgreSQL rehearsal — run `50797365845`: PASS.

The failure preceding this validation was caused by migration 0023 being absent
from the explicit migration lists in CI/rehearsal scripts. Those entry points now
apply 0023 after migration 0022. The passing evidence above confirms the migration
is applied and the CIME schema smoke plus runtime privilege isolation checks pass
in CI/disposable PostgreSQL. It does not certify a live target database or a
production deployment.

The schema foundation does not implement atomic claim, lease fencing functions,
heartbeat/recovery runtime, retries/dead-letter processing, worker capability
roles, or outbox dispatch. Those remain separate acceptance gates. PR #29 remains
Draft/Open; no merge, production database mutation or deployment was performed.


## 3.1 Agricultural operations permission matrix

| Role | care_task:read | care_task:write | care_task:complete | treatment:read | treatment:write | harvest:read | harvest:write | ledger:read | ledger:write |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| owner | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| admin | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| farm_manager | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| agronomist | Y | Y | Y | Y | Y | Y | N | Y | N |
| field_worker | Y | N | Y | Y | N | Y | Y | N | N |
| viewer | Y | N | N | Y | N | Y | N | Y | N |

Field workers may start/complete only tasks assigned to their own active membership. The API does not publish agronomic prescriptions; treatment endpoints record actual interventions. High-risk advice remains subject to the separate evidence and human-review publication policy.


## 9. Care-task cancellation and activity history — 2026-12-21

Migration `0028_care_task_cancellation_activity.sql` adds cancellation actor, timestamp and mandatory reason fields to `care_tasks`, plus tenant-scoped `care_task_activities`. The activity relation uses ENABLE + FORCE RLS and app_runtime receives SELECT/INSERT only; UPDATE/DELETE/TRUNCATE are revoked.

The API exposes:
- `POST /api/v1/tenants/:tenantId/care-tasks/:taskId/cancel`: locks the task, accepts only open/assigned/in_progress, requires a reason, writes cancellation metadata, an activity row and an audit row in one transaction.
- `GET /api/v1/tenants/:tenantId/care-tasks/:taskId/activities`: reads bounded tenant-scoped task history.

Cancellation is terminal. Reopen is intentionally not exposed until a separate product transition policy, compensating-event behavior and authorization model are approved. The route-registration guard and database smoke test were updated to cover the two new routes and cancellation-history RLS/immutability contract. Exact-head API, database, web and disposable staging checks passed for the cancellation/API slice. The broader six-role × route × method × object matrix remains OPEN.


## Care-task UI authorization boundary — 2026-12-22

The Web workspace conditionally renders cancellation only for owner, admin, farm_manager and agronomist roles, and only while the planting cycle is active and task status is open/assigned/in_progress. The reason is mandatory. This is presentation-layer filtering only; the API remains authoritative and enforces `care_task:write`, tenant scope, row lock and terminal-state transition.

The activity timeline uses `GET /api/v1/tenants/:tenantId/care-tasks/:taskId/activities` and remains available as a read action to the roles permitted by `care_task:read`. UI build validation is pending on the latest UI head. This is not evidence of exhaustive role × route authorization closure.


### Exact-head CI verification — core agricultural lifecycle, 2026-12-22

The current core-agriculture PR head `55526fbd8cec13080a31ad60552ebbdd1025cb4a` completed the following GitHub Actions checks successfully:

- API build and unit tests, PostgreSQL API integration, and browser offline-sync E2E: [run 50859940674](https://github.com/galleryabah-source/TSRFarm/actions/runs/50859940674).
- Disposable PostgreSQL staging rehearsal: [run 50859940582](https://github.com/galleryabah-source/TSRFarm/actions/runs/50859940582).
- Database migrations, forced RLS, restricted runtime login, CIME worker fencing, and agricultural lifecycle schema checks: [run 50859940412](https://github.com/galleryabah-source/TSRFarm/actions/runs/50859940412).
- Web dependency audit, offline sync client tests, lint and production build: [run 50859940403](https://github.com/galleryabah-source/TSRFarm/actions/runs/50859940403).

These results establish passing disposable CI evidence for the exact head above. They do not certify production database ACLs, production data, deployment topology, or the full route × role × method × object matrix. The matrix remains OPEN; route-specific probes for task cancellation/activity are not a substitute for six-role coverage across all 45 registered routes.

### Exact-head six-role care-task cancellation verification — 2026-12-22

Commit `c07e4966d1013d046285b252c9497162ab67dd51` expands PostgreSQL-backed operations integration coverage for the cancellation/activity routes:

- `GET /api/v1/tenants/:tenantId/care-tasks/:taskId/activities`: owner, admin, farm_manager, agronomist, field_worker and viewer each receive 200 and the same tenant-scoped activity count.
- `POST /api/v1/tenants/:tenantId/care-tasks/:taskId/cancel`: owner, admin, farm_manager and agronomist each cancel a separate task successfully.
- field_worker and viewer are denied with 403; task state remains assigned and activity history remains at the creation event.
- Every successful role-specific cancellation creates exactly one `care_task.cancelled` audit record.
- Existing cross-tenant cancellation and activity-read probes continue to assert 404 and unchanged foreign-tenant state/history.

Exact-head CI on `c07e496` completed successfully:
- [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50862937412): build/unit, PostgreSQL integration and browser sync E2E PASS.
- [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50862937358): migration/RLS PASS.
- [Web checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50862937338): lint/build PASS.
- [Disposable staging rehearsal](https://github.com/galleryabah-source/TSRFarm/actions/runs/50862937373): PASS.

This closes the six-role matrix only for care-task activity read and cancellation write. It does not close the full 45-route authorization matrix, nor certify production ACLs or production data.


## Care-task private evidence media — 2026-12-23

The care-task evidence API adds three routes to the reviewed route inventory (61 registered API routes total):

- `GET /api/v1/tenants/:tenantId/care-tasks/:taskId/media`: requires `care_task:read`; returns task-scoped metadata and five-minute signed view URLs for private objects.
- `POST /api/v1/tenants/:tenantId/care-tasks/:taskId/media/upload-intents`: requires `care_task:complete`; creates a ten-minute, single-use upload intent and a signed upload URL. A field worker may create an intent only for a task assigned to that membership.
- `POST /api/v1/tenants/:tenantId/care-tasks/:taskId/media/:assetId/confirm`: requires `care_task:complete`; locks the intent, rejects expired/reused intents, verifies object metadata and downloaded image signatures, then inserts the append-only media index and consumes the intent in one PostgreSQL transaction.

Storage is pinned to the private `tsrfarm-private-evidence` bucket. Allowed formats are JPEG, PNG, WebP and AVIF; the maximum size is 5 MiB. Object paths are generated by the API and bound to tenant, planting cycle, task and asset UUID. The Supabase service-role credential is server-only; the browser receives only short-lived signed URLs. If Storage configuration is absent, upload operations fail closed.

Migrations `0035_care_task_media_assets.sql` and `0036_care_task_media_upload_intents.sql` establish forced tenant RLS, immutable asset metadata and single-use upload intents. The runtime may update only the intent's `consumed_at` column. The web care-task panel now uploads evidence directly to private Storage and displays it through temporary signed view URLs.

The route inventory and integration tests now include the three media routes. Exact-head CI verification for the current evidence implementation is pending; no production bucket provisioning, merge, production database mutation or deployment is implied. The private bucket must be provisioned before enabling this feature in a live environment.


## Agricultural decision-support evidence aggregation — 2026-12-23

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/decision-support-evidence` requires an active tenant membership with `plant_health:read`, plus explicit `soil_health:interpret` and `cycle:read` role checks. It returns only data scoped to the authenticated tenant and exact planting cycle: plant-health cases with their latest assessment, soil samples linked to the cycle's plot and cycle ID, and current approved source-backed crop knowledge.

The response is an evidence bundle, not an agronomic prescription. It marks missing evidence, reports that weather is not integrated, and never generates diagnosis, fertilizer/pesticide doses or care tasks. The route is read-only and uses the existing canonical records and approved-knowledge view; no migration or production data mutation is required. The full six-role × object authorization matrix remains OPEN pending dedicated integration probes.


### Agricultural Decision-Support evidence route — exact-head integration coverage

The cycle-scoped `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/decision-support-evidence` route requires `plant_health:read`, `soil_health:interpret` and `cycle:read`. PostgreSQL-backed integration coverage verifies successful evidence reads for owner, admin and agronomist; 403 for farm_manager, field_worker and viewer; and 404 when an Alpha tenant attempts to read a Beta tenant cycle. The test also asserts that the response contains the expected plant-health case and soil sample, retains human review, does not generate recommendations, and reports weather as not integrated.

The Command Center panel displays this evidence bundle only for the same authorized roles. UI visibility is not an authorization boundary; the API remains authoritative. Exact-head backend checks on the current slice passed, while the latest Web Application Checks run is still pending.


## 3. Production costing policy routes

| Method | Route | Authentication | Permission / extra guard | Object and tenant boundary |
|---|---|---|---|---|
| GET | `/api/v1/tenants/:tenantId/production-costing-policies` | OIDC + active membership | `ledger:read` | Tenant predicate and forced RLS; list is bounded to 200 versions |
| GET | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId` | OIDC + active membership | `ledger:read` | Policy and rules are joined by tenant ID and policy ID |
| GET | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId/readiness` | OIDC + active membership | `ledger:read` | Server evaluates latest decision evidence for the exact tenant and policy; HPP remains fail-closed |
| GET | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId/decision-evidence` | OIDC + active membership | `ledger:read` | Bounded append-only evidence list scoped to exact tenant and policy version; no-store |
| POST | `/api/v1/tenants/:tenantId/production-costing-policies` | OIDC + active membership | `costing:manage`; owner/admin only | Creator membership assigned server-side; unique tenant/code/version; creates draft only |
| POST | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId/rules` | OIDC + active membership | `costing:manage`; owner/admin only | Draft policy row locked before rule insertion; DB trigger locks parent and rejects approved policy mutation |
| POST | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId/approve` | OIDC + active membership | `costing:manage`; owner/admin only | Approval actor derived from active membership; DB requires at least one rule; approved policy and rules immutable |
| POST | `/api/v1/tenants/:tenantId/production-costing-policies/:policyId/decision-evidence` | OIDC + active membership | `costing:manage`; owner-only for `owner_decision` | Evidence approver/registrar derived from active owner membership; `accounting_review` rejected until reviewer authority and separation-of-duties policy are approved |

The API exposes policy metadata, explicit allocation rules, readiness status and append-only decision evidence only. It does not calculate HPP, allocate ledger costs, perform currency conversion or create costing snapshots. Approved policy changes require a new version. The `costing:manage` permission is intentionally granted only to owner and admin; ledger read access does not imply policy approval authority.

## A6 Plant-analysis advisory routes — draft implementation, 2026-12-28

| Method | Route | Permission / role | Boundary and control |
|---|---|---|---|
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories` | `plant_health:review`; active agronomist only | Loads exact tenant/cycle A3 run and A4 review server-side; requires valid A5, matching result hash, allowed A4 decision, candidate/evidence subset and closed R0/R1/R4 action mapping. Creates immutable advisory plus initial created event in one transaction. |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories` | `plant_health:read` | Lists at most 50 advisories for the exact tenant/cycle/run and derives current lifecycle status from append-only events. |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/acknowledge` | `plant_health:write` plus owner/admin/farm_manager/agronomist role allowlist | Appends a single acknowledgement event; duplicate/conflicting acknowledgement is rejected. Does not create a care task or execute any action. |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/complete` | `plant_health:write` plus owner/admin/farm_manager/agronomist role allowlist | Requires prior acknowledgement; appends immutable completion event and idempotently replays the same event. No efficacy or treatment conclusion is inferred. |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/withdraw` | `plant_health:write` plus owner/admin/farm_manager/agronomist role allowlist | Appends immutable withdrawal event; terminal events cannot be overwritten or reversed. |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followups` | `plant_health:write` plus owner/admin/farm_manager/agronomist role allowlist | Links a same-tenant/cycle canonical observation recorded after advisory creation; immutable source lineage and idempotency ledger. |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followups` | `plant_health:read` | Bounded canonical follow-up observation and metric history; no private media paths. |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-candidates` | `plant_health:read` | Bounded eligible post-advisory observations and canonical metrics; excludes private media paths and already-linked observations. |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations` | `plant_health:review`; active agronomist only | Records descriptive human evaluation against an A1 baseline and linked follow-up; server resolves metric values and stores neutral comparisons only. |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations` | `plant_health:read` | Reads append-only A7 evaluation history for the exact advisory/run. |

The request contains no free-form treatment text, dose, product or execution instruction. Risk class is derived server-side from the closed action enum. R2/R3 are not exposed. All operations remain tenant-scoped and database triggers enforce A5/A4 prerequisites and append-only history. These routes are in draft PR #254 and require exact-head API, PostgreSQL integration, route-inventory, RLS and staging checks before acceptance.

## A14 Evidence Integrity Verification — draft, 2026-12-29

| Method | Route | Permission / role | Boundary and control |
|---|---|---|---|
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations/:evaluationId/integrity` | `plant_health:read`; active tenant membership | Revalidates the evaluation's tenant/cycle/advisory/run scope, follow-up link, A1 baseline snapshot membership, observation chronology and canonical timestamps. Reconstructs metric comparisons and SHA-256 using PostgreSQL helpers. Read-only; returns explicit legacy/unsupported/incomplete/mismatch states and never repairs records. |

The route inventory and PostgreSQL integration suite include this endpoint. Exact-head CI is required before acceptance; the broader route × role × object authorization matrix remains OPEN.

## A16 Tenant Integrity Monitoring — draft, 2026-12-29

| Method | Route | Permission / role | Boundary and control |
|---|---|---|---|
| GET | `/api/v1/tenants/:tenantId/plant-analysis/integrity-monitoring` | `plant_health:read`; active tenant membership | Returns at most 50 recent follow-up evaluation index records scoped by `actor.tenantId`; no evidence payload or inferred integrity state. Each item is verified on demand through the A14 exact evaluation route. Response is `no-store`; read-only. |

Route inventory count is 111. This index does not treat an unchecked evaluation as valid or invalid. The A14 verifier remains the only source of integrity status.

## A17 Verification Audit Ledger — draft, 2026-12-29

| Method | Route | Permission / role | Boundary and control |
|---|---|---|---|
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations/:evaluationId/verification-audits` | `plant_health:read`; active tenant membership | Re-runs canonical A14 verification server-side and appends an immutable audit event. Client supplies only an idempotency UUID; result/checks are not client-trusted. Database trigger serializes per evaluation and derives sequence, previous hash and audit hash. |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations/:evaluationId/verification-audits/integrity` | `plant_health:read`; active tenant membership | Exact tenant/cycle/run/advisory/evaluation scope; recomputes the full audit hash chain, reports tampering, never repairs history; no-store. |
| GET | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations/:evaluationId/verification-audits/revision-continuity` | `plant_health:read`; active tenant membership | Exact evaluation scope; verifies immutable bridge between every superseded revision, checks each internal A17/A18 chain and bridge hash; no-store. |
| GET | Same path | `plant_health:read`; active tenant membership | Returns bounded audit history for the exact tenant/cycle/run/advisory/evaluation tuple. Read-only and no-store. |

The audit ledger is append-only, FORCE RLS tenant-scoped, and runtime SELECT/INSERT-only. A17 does not mutate A7/A9 evidence or replace A14's verification semantics.
