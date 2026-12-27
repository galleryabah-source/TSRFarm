# Route 001 — GET /api/v1/crops

Status: runtime acceptance evidence recorded; route matrix synchronization remains pending.

## Scope

- Route: `GET /api/v1/crops`
- Policy: public encyclopedia read; published profiles only.
- Runtime suite: `apps/api/test/crops.postgres.integration.test.ts`
- Test: `crop search exposes only published PostgreSQL encyclopedia profiles`
- Exact tested head SHA: `99a2181c6bb91d90bfc4f1ac9e56527d5e62c282`

## Assertions exercised

1. `GET /api/v1/crops?query=padi&limit=10` returns HTTP 200 and includes the published rice profile.
2. `GET /api/v1/crops/tomato` returns HTTP 404 while the tomato profile remains unpublished/editorial-review.
3. An unsupported crop group returns HTTP 400 with `INVALID_GROUP`.
4. The route reads the published PostgreSQL encyclopedia view; the runtime test uses the restricted `DATABASE_URL_RUNTIME` connection and does not mutate publication state.

## CI evidence

Event: `pull_request` on the exact tested head SHA above.

- API Checks: run `52023991058` — success.
- PostgreSQL integration job: `api-postgres-integration`, job `160854628332` — success.
- Database Checks: run `52023991080` — success.
- Local Staging Rehearsal: run `52023991102` — success.

All three required PR workflows completed successfully. The API PostgreSQL integration job applied the canonical migrations, loaded the encyclopedia candidate fixture, and ran the API against PostgreSQL without an AI provider configured.

## Boundary and limitations

This is a public read route and therefore has no tenant-role matrix. The evidence verifies publication filtering, query validation, and live PostgreSQL route behavior. It does not establish acceptance for `GET /api/v1/crops/:code`, other API routes, production database grants, or production deployment. The route matrix remains `OPEN_NOT_ACCEPTANCE` until its canonical JSON entry is synchronized and the broader route acceptance gaps are closed.

No production database was accessed or changed. No merge or deployment was performed.
