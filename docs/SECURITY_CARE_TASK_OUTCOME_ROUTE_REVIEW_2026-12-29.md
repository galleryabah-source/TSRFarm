# TSRFARM — Care-task Outcome Evaluation Route Review

- **Review date:** 2026-12-29
- **Repository:** `galleryabah-source/TSRFarm`
- **Evidence branch:** `security/runtime-delete-privilege-hardening`
- **Reviewed code file:** `apps/api/test/operations.integration.test.ts`
- **Test blob:** `bf7d5907734fae9e7493e69a3a15ae84b0aca94d`
- **Handler file:** `apps/api/src/routes/operations.ts`
- **Handler blob:** `ff33ff26e8584e2e1ad7bbc01b54b65436400d78`
- **Decision:** Route IDs 48 and 49 have route-specific PostgreSQL runtime evidence in the ledger; reviewed assertions cover the critical role, tenant/cycle, completion, idempotency and audit-atomicity cases described below.

## Route 48 — GET outcome evaluation history

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/:taskId/outcome-evaluations`

Policy recorded in the route matrix:
- Base permission: `care_task:read`.
- Additional object guard: task must belong to the supplied tenant and exact planting cycle.
- Read-only append-only evaluation history.

Reviewed test assertions:
- Owner, admin, farm_manager, agronomist, field_worker and viewer each receive HTTP 200.
- A foreign-tenant task/object probe returns HTTP 404.
- A task queried with a different planting-cycle ID returns HTTP 404.
- After a successful evaluation, viewer history returns exactly one record.

The route matrix records a separate exact-head PostgreSQL acceptance for route 48:
- Code head: `9b625ebe02696e657ed87a5839b465eae3c265b8`.
- API PostgreSQL integration run: `52223604004`.

## Route 49 — POST outcome evaluation

`POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/:taskId/outcome-evaluations`

Policy recorded in the route matrix:
- Base permission: `care_task:assess`.
- Role-permission matrix applies.
- Task must be completed.
- Follow-up observation must be canonically linked to the task.
- Evaluation history is append-only.

Reviewed test assertions:
- Owner succeeds with HTTP 201.
- Agronomist and admin exact retries return HTTP 200 with replayed result.
- farm_manager, field_worker and viewer are denied with HTTP 403; denied attempts do not append audit events.
- An incomplete task returns HTTP 409 `CARE_TASK_NOT_COMPLETED`.
- Reuse of the same idempotency key with a changed payload returns HTTP 409 `IDEMPOTENCY_KEY_REUSED`.
- A second evaluation of the same follow-up observation returns HTTP 409 `OUTCOME_ALREADY_EVALUATED`.
- An injected audit insert failure returns HTTP 500 and verifies that both the evaluation row and its audit row roll back.
- A successful evaluation results in exactly one evaluation and one corresponding audit event.

The route matrix records a separate exact-head PostgreSQL acceptance for route 49:
- Code head: `89d400bc7749387d452534d7265daf8ab52ed917`.
- API PostgreSQL integration run: `52224191823`.

## Interpretation and remaining boundaries

The reviewed test file on the current PR #197 branch contains the above route-specific assertions. The ledger's historical acceptance references must remain tied to their exact code heads; do not rewrite them to the current PR head merely because later CI is green.

This review does not establish:
- Full acceptance of every side-effect subsystem for all 91 routes.
- Production OIDC/JWKS or live Storage provider acceptance.
- Human approval of every route's business permission semantics.
- Overall security sign-off or permission to deploy.

Keep issue #126 open until its complete governance acceptance criteria are reviewed and approved.
