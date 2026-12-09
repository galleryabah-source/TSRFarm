# TSRFarm API

Node.js 22+ / TypeScript / Fastify API. The first vertical slice is a deterministic, AI-independent crop encyclopedia read API.

## Run locally

```bash
cd apps/api
cp .env.example .env
npm install
npm run dev
```

The API requires a PostgreSQL database with migrations 0001–0007 applied. It does not require an AI provider key or AI service.

## Endpoints

- `GET /healthz`: process liveness only.
- `GET /readyz`: PostgreSQL readiness.
- `GET /api/v1/crops?query=padi&group=cereal&limit=20&offset=0`: deterministic search and pagination.
- `GET /api/v1/crops/:code`: published profile by canonical crop code.

Search reads only `published_crop_encyclopedia`. Editorial and unreviewed records are not exposed. Citation metadata contains only source links explicitly marked verified and whose source status is active.

## Runtime behavior

- No AI SDK, model provider, embeddings or external network call is present in the crop lookup path.
- SQL is parameterized.
- Query length, crop group, limit and offset are bounded.
- PostgreSQL pool size, connection timeout and statement timeout are bounded.
- Health and readiness are separate.
- The API must be deployed with a least-privilege database role that has SELECT on the published view. Do not use a migration-owner or superuser credential.

## Automated verification

The API CI runs TypeScript build and unit tests, plus a PostgreSQL 16 integration job that applies migrations 0001–0007, loads candidate profiles, creates a temporary CI-only published crop fixture and calls the actual Fastify routes. The integration job runs without any AI provider credentials and verifies that published lookup succeeds while editorial profiles remain hidden.

## Current limitation

This slice is a public, read-only encyclopedia API. Migration 0007 provides the database policy foundation for membership bootstrap, but this API does not yet authenticate users or set trusted identity context. Tenant membership authorization, farm/plot CRUD, write operations and mobile offline synchronization are separate gates and are not claimed as implemented here. Production deployment is blocked until a dedicated TSRFarm database target and runtime credentials are provisioned.
