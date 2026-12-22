# Core Agricultural Lifecycle — Delivery Contract

## Objective

Complete the operational lifecycle after farm, plot, planting cycle and observation. The MVP must support care work, treatment records, harvest and basic unit economics without depending on AI or IoT.

Canonical lifecycle:

`tenant → farm → plot → planting_cycle → observation → care_task → treatment_record → harvest_record → cost/revenue ledger`

The planting cycle remains the parent aggregate. All operational records are tenant-owned and reference the same `(tenant_id, planting_cycle_id)` pair.

## Scope and sequence

1. **Care tasks** — create, assign, schedule, start, complete, cancel and reopen only under an explicit transition policy. A task has type, priority, due time, assignee, source observation, instructions, completion evidence and audit history.
2. **Treatment records** — record an applied intervention against a cycle and optionally a care task. Capture treatment class, product/material name, active ingredient when known, dose, unit, application method, applied time, operator, safety interval and evidence. The system records what was applied; it must not autonomously prescribe high-risk treatment.
3. **Harvest records** — record harvest event, date, gross/net quantity, unit, grade/quality, rejected quantity, destination and evidence. Multiple harvest events may belong to one cycle.
4. **Economics** — record actual costs and revenue as append-only ledger entries linked to cycle and optional care/treatment/harvest source. Do not derive profitability from incomplete or estimated values without marking the basis.

## Invariants

- Every child row carries `tenant_id`; every parent relationship uses composite tenant foreign keys.
- RLS is ENABLE + FORCE with tenant-scoped USING and WITH CHECK policies.
- No hard delete for operational records. Use status transitions and audit events.
- API validates parent ownership and resource state inside one tenant transaction.
- Writes append a domain event and audit row in the same transaction.
- Idempotency keys are mandatory for offline-originated create operations.
- Date/time values are persisted with explicit timezone semantics; farm timezone defaults to Asia/Jakarta.
- No AI, weather provider or sensor is required for the core workflow.
- Treatment advice with material safety implications requires reviewed evidence and human approval.

## Initial API contract

- `GET/POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks`
- `PATCH /api/v1/tenants/:tenantId/care-tasks/:taskId`
- `POST /api/v1/tenants/:tenantId/care-tasks/:taskId/complete`
- `GET/POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments`
- `GET/POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests`
- `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/economics`

Every route must be added to the route authorization inventory and exercised against all six roles, foreign tenant IDs, foreign parent IDs and denied-write side effects.

## Acceptance gates

- Schema migration and disposable PostgreSQL tests pass from an empty database.
- RLS catalog guard proves all new tenant tables are forced-RLS and tenant-scoped.
- Composite foreign keys reject cross-tenant and wrong-cycle relationships.
- API integration proves lifecycle transitions, idempotency, audit atomicity and authorization matrix.
- Web vertical slice can create a care task, complete it, record treatment and register harvest.
- Core workflow passes with AI and IoT providers absent.

## Explicitly out of scope for this slice

Android native shell, autonomous agronomy recommendations, IoT actuation, predictive yield, payment/billing and production deployment. Those depend on stable core lifecycle data.


## Implementation status — 21 December 2026

The first vertical slice is now implemented on `workstream/core-agriculture`:

- Migration `0026_care_treatment_harvest_economics.sql` creates `care_tasks`, `treatment_records`, `harvest_records` and `farm_ledger_entries`.
- Every new operational table has ENABLE + FORCE RLS and tenant-scoped policies.
- Composite tenant/cycle foreign keys prevent a care task, treatment, harvest or ledger source from being attached to a different tenant or planting cycle.
- Offline-originated creates carry a client mutation ID and payload hash. Reuse of a mutation ID with a different payload is rejected.
- Treatment, harvest and ledger facts are append-only for the API runtime role. Care task transitions are controlled by explicit API routes.
- Twelve API route patterns cover care task list/create/assignment/start/complete, treatment list/create, harvest list/create, ledger list/create and economics summary.
- Authorization inventory now contains 43 route patterns. The six-role permission matrix explicitly limits task completion, treatment capture, harvest capture and financial visibility.
- The web planting-cycle detail now contains an operational workspace for tasks, treatments, harvest and economics. Controls are hidden according to the selected tenant role.

## Validation snapshot

- Database migration, operational schema smoke, forced-RLS catalog and runtime privilege checks: PASS on exact functional head `0400d411d0dc28356529f6976038db9e5f74dc5a`.
- API build/unit checks, PostgreSQL integration, role/assignment denial and idempotency conflict tests: PASS on exact functional head `0400d411d0dc28356529f6976038db9e5f74dc5a`.
- Web lint/build: PASS on exact functional head `0400d411d0dc28356529f6976038db9e5f74dc5a`.
- Disposable staging rehearsal, including actual LOGIN worker identity and concurrent claim validation: PASS on exact functional head `0400d411d0dc28356529f6976038db9e5f74dc5a`.

This is a functional first slice, not the final production gate. The full role × route × method × object adversarial matrix, actual mobile offline persistence for the new operation entities, and production ACL certification remain open.


## Care-task cancellation slice — 21 December 2026

Implemented on the same isolated core-agriculture branch:

- Migration `0028_care_task_cancellation_activity.sql` adds `cancelled_at`, `cancelled_by_membership_id` and mandatory `cancellation_reason` state invariants.
- New `care_task_activities` is tenant-owned, ENABLE + FORCE RLS, and append-only for `app_runtime` (SELECT/INSERT only).
- `POST /api/v1/tenants/:tenantId/care-tasks/:taskId/cancel` locks the row and allows only open, assigned or in-progress tasks to transition to cancelled. Reason, actor, timestamp, activity and audit are persisted atomically.
- `GET /api/v1/tenants/:tenantId/care-tasks/:taskId/activities` returns bounded activity history.
- Cancellation is terminal. Reopen is intentionally withheld pending an explicit transition policy and compensating-event semantics.
- API integration tests cover the ordered create → start → complete timeline, viewer cancellation denial with unchanged state/history, successful owner cancellation, cancellation metadata and rejection of repeat cancellation.
- Route inventory now expects 45 API route patterns; database smoke verifies cancellation constraints, forced RLS and tenant isolation.
- CI and disposable staging entry points explicitly apply migration 0028 after 0026.

### Exact-head validation

- API build/unit, PostgreSQL integration and browser sync E2E: PASS on functional code head `b7663bad087009a35927d8c33f02918704e998ab` (workflow run 50828169907).
- Disposable PostgreSQL staging rehearsal: PASS on the same functional code head (workflow run 50828169864).
- Database migration, forced-RLS and restricted runtime ACL checks: PASS on documentation-only follow-up head `dc2798e06b6decc8a2a49e3374302dcac3550878` (workflow run 50828197802); no database code changed after the functional head.
- Web lint/build: PASS on the same documentation-only follow-up head (workflow run 50828207170).

The initial API integration run exposed a cycle-ID alias mismatch in the cancellation activity insert. The route was corrected to use the selected `cycle_id`; the subsequent API integration and staging workflows passed. This is disposable CI evidence, not production ACL certification. No production database, deployment or main-branch change was performed.


### Cross-tenant cancellation denial — exact-head validation

Functional head `d4a3c1194ec185214adc9295a1520ba36ee01329` adds a cross-tenant task-object probe: an Alpha owner attempts to cancel a known Beta task through the Alpha tenant route. The request returns 404; the Beta task remains open and its activity history remains unchanged.

All required workflows passed on this exact functional head:
- API build/unit, PostgreSQL integration and browser sync E2E — run 50828536963: PASS.
- Database migration, forced-RLS and restricted runtime ACL — run 50828537080: PASS.
- Disposable PostgreSQL staging rehearsal — run 50828536980: PASS.
- Web lint/build — run 50828548418: PASS.

This closes only the tested cross-tenant cancellation object probe. The broader six-role × route × method × object matrix remains open. Evidence remains limited to CI and disposable PostgreSQL.


## Care-task operations UI — 22 December 2026

The planting-cycle operational workspace now exposes the cancellation and activity-history API:

- Each task row has a **Riwayat** control that loads the bounded tenant-scoped activity feed on demand.
- The timeline displays event type, status transition, timestamp in Asia/Jakarta and cancellation reason when present.
- Authorized task writers see **Batalkan** only for open, assigned or in-progress tasks in an active planting cycle.
- Cancellation requires an inline reason of at least eight characters; the UI does not optimistically mutate task state and refreshes from the server after success.
- The API remains authoritative for role, tenant, object and state validation. UI role filtering is only a usability boundary, not a security control.
- Offline queuing remains disabled for cancellation and all new operational writes.

Web lint/build validation for this UI addition is pending on its exact branch head. Do not count this UI slice as accepted until the workflow passes.


### Additional authorization probes — 22 December 2026

The operations integration test now also verifies:
- field_worker cannot cancel a task (403), complementing viewer denial;
- an Alpha owner cannot read the activity feed for a known Beta task through the Alpha tenant route (404);
- the Beta activity history remains unchanged after the foreign-tenant read attempt.

These are route-specific adversarial probes. They do not replace the full six-role × route × method × object matrix. Exact-head CI for this follow-up is pending.


### Validation status for UI and additional authorization probes — 22 December 2026

Latest branch head: `e8cacfded49554f96b58f632445b21cd4de55fc5`.

- Database checks — workflow run 50858647636: PASS.
- Web Application Checks — workflow run 50858660062: pending; no job result was available at the time of this snapshot.
- A new API workflow result for this exact head was not returned in the current GitHub Actions query. The field-worker denial and cross-tenant activity-read probes therefore remain unaccepted until API PostgreSQL integration completes.

Do not treat the UI or these latest authorization probes as fully CI-accepted yet. The previous cancellation API implementation remains validated on its earlier exact head. No merge, production database mutation or deployment was performed.

### Six-role cancellation/activity acceptance — 2026-12-22

The operations integration suite now verifies all six tenant roles against care-task activity reads and cancellation writes. Read access is allowed for all six roles. Cancellation is allowed for owner, admin, farm_manager and agronomist, while field_worker and viewer are denied. Denied attempts leave task state and activity history unchanged. Each successful role-specific cancellation produces exactly one audit record.

The first CI attempt exposed an invalid test fixture task type (`inspection`, not in the schema enum); the fixture was corrected to `scouting`. Exact-head commit `c07e4966d1013d046285b252c9497162ab67dd51` then passed API build/unit, PostgreSQL integration, browser sync E2E, database migration/RLS, web checks and disposable staging. These results are CI/disposable evidence only, not production certification.
