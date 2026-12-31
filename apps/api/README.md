# TSRFarm API

Node.js 22, TypeScript, Fastify and PostgreSQL API.

## Runtime configuration

Required: `DATABASE_URL` for the least-privilege application runtime role. Optional: `PORT` (default 8080), `HOST` (default 0.0.0.0), and `DATABASE_SSL=true` to enable TLS with certificate verification. Private field-evidence uploads additionally require `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.

OIDC access-token verification requires `AUTH_ISSUER` (exact JWT issuer), `AUTH_AUDIENCE` (expected audience), and `AUTH_JWKS_URL` (trusted HTTPS JWKS endpoint). The provider-neutral verifier permits asymmetric ES256, RS256 or EdDSA keys and validates signature, issuer, audience, expiry and subject. Local HTTP JWKS is permitted only for localhost development.

For Supabase Auth, configure exact issuer, audience and JWKS URL from the selected Supabase project's Auth/JWT settings. Never commit access tokens, service-role keys or database credentials. Private field-evidence uploads optionally require `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`; the service-role key is server-only, must be stored in the deployment secret manager, and must never be exposed to the browser. If these settings are absent, upload endpoints fail closed with 503.

## Endpoints

- `GET /healthz`: process liveness.
- `GET /readyz`: PostgreSQL readiness.
- `GET /api/v1/crops` and `GET /api/v1/crops/:code`: public published encyclopedia lookup.
- `GET /api/v1/identity/me`: authenticated identity and active tenant memberships.
- `GET /api/v1/tenants/:tenantId/production-costing-policies`: list tenant costing policy versions (requires `ledger:read`).
- `GET /api/v1/tenants/:tenantId/production-costing-policies/:policyId`: read one policy and its explicit allocation rules (requires `ledger:read`).
- `POST /api/v1/tenants/:tenantId/production-costing-policies`: create a draft policy version (owner/admin only via `costing:manage`).
- `POST /api/v1/tenants/:tenantId/production-costing-policies/:policyId/rules`: add an explicit rule to a draft policy (owner/admin only).
- `POST /api/v1/tenants/:tenantId/production-costing-policies/:policyId/approve`: approve a policy version only after at least one rule exists (owner/admin only).
- `GET /api/v1/tenants/:tenantId/farms`: list farms in an authorized tenant.
- `POST /api/v1/tenants/:tenantId/farms`: create a farm.
- `PATCH /api/v1/tenants/:tenantId/farms/:farmId`: update farm metadata.
- `GET /api/v1/tenants/:tenantId/farms/:farmId/plots`: list plots for a farm.
- `POST /api/v1/tenants/:tenantId/farms/:farmId/plots`: create a plot.
- `PATCH /api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId`: update plot metadata.
- `POST /api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId/archive`: archive a plot without deleting history.
- `GET /api/v1/tenants/:tenantId/plots/:plotId/planting-cycles`: list planting cycles on a plot.
- `POST /api/v1/tenants/:tenantId/plots/:plotId/planting-cycles`: create a planting cycle.
- `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/status`: transition a cycle through its allowed lifecycle.
- `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/stage`: record a crop-specific growth stage.
- `POST /api/v1/tenants/:tenantId/care-tasks/:taskId/media/upload-intents`: create a 10-minute, single-use signed upload authorization for an assigned care task.
- `POST /api/v1/tenants/:tenantId/care-tasks/:taskId/media/:assetId/confirm`: verify uploaded object metadata in private Supabase Storage and commit the immutable tenant-scoped media index.
- `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations`: list field observations.
- `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations`: append an observation and typed metrics atomically.
- `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/events`: read lifecycle history.
- `POST /api/v1/tenants/:tenantId/sync/batches`: submit up to 50 offline observation operations with durable idempotent receipts.
- `GET /api/v1/tenants/:tenantId/sync/changes?after=<cursor>&limit=100`: pull tenant-scoped changes using a monotonic cursor.
- `POST /api/v1/tenants/:tenantId/sync/bootstrap`: create a consistent first-device snapshot session and cursor watermark.
- `GET /api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/items?after=0&limit=100`: read snapshot items with keyset pagination.

All authenticated endpoints require `Authorization: Bearer <access-token>`. Tenant-scoped endpoints use the tenant ID only as a requested selector; the API verifies the user's active local membership and role before setting transaction-local `app.tenant_id`. Client-supplied tenant IDs, roles or scopes are never accepted as authorization evidence.

## Role permissions

| Role | Read farms/plots | Create/update farms | Create/update plots | Archive plots |
|---|---:|---:|---:|---:|
| owner | Yes | Yes | Yes | Yes |
| admin | Yes | Yes | Yes | Yes |
| farm_manager | Yes | Yes | Yes | Yes |
| agronomist | Yes | No | Yes | No |
| field_worker | Yes | No | No | No |
| viewer | Yes | No | No | No |

This is the initial API permission matrix. New actions must be explicitly added to the matrix and covered by tests; unknown roles fail closed.

Production costing policy management is deliberately narrower than ledger access: only tenant `owner` and `admin` roles receive `costing:manage`. `farm_manager`, `agronomist`, `field_worker` and `viewer` may not create, edit or approve policy versions. Reading policy definitions requires `ledger:read`. The API currently supports draft creation, adding rules and approval; approved versions are immutable and changes require a new version. This registry does not calculate HPP or allocate ledger costs.

## Transaction and isolation contract

Each tenant-scoped request:
1. Verifies the external access token and maps its verified `sub` to an active local user.
2. Starts a PostgreSQL transaction and sets `app.auth_subject` transaction-locally.
3. Resolves an active membership for the requested tenant and checks the role permission.
4. Sets `app.tenant_id` transaction-locally only after membership and permission checks pass.
5. Executes the resource query and audit insert on the same checked-out connection.
6. Commits or rolls back before returning the connection to the pool.

RLS remains defense in depth. The runtime role must not own tenant tables or have `BYPASSRLS`. Audit events are append-only for the runtime role. The API uses soft archival for plots; it does not expose destructive farm/plot deletion.

## Cultivation lifecycle and offline-safe observations

Planting cycles reference the platform crop catalog and optional crop varieties. Cycle status transitions are explicit: planned → active → harvested/failed/cancelled; active → harvested/failed/cancelled. A cycle cannot be reopened through this API. Growth stages must belong to the same crop as the cycle. Each stage/status change is recorded in append-only `planting_cycle_events` and the tenant audit log.

Field observations are append-only through this API. Each observation accepts a client-generated `clientMutationId` UUID. The server stores a SHA-256 payload hash: an identical retry returns the original observation, while reuse of the same key with a different payload returns HTTP 409. Observation metrics are validated against the cycle's crop and inserted in the same transaction. This is an idempotent ingestion foundation, not yet a complete offline synchronization/conflict-resolution protocol.

| Role | Read cycles | Manage cycles/stages/status | Read observations | Create observations |
|---|---:|---:|---:|---:|
| owner, admin, farm_manager | Yes | Yes | Yes | Yes |
| agronomist | Yes | Yes | Yes | Yes |
| field_worker | Yes | No | Yes | Yes |
| viewer | Yes | No | Yes | No |

The runtime role can append but cannot update or delete observations, observation metrics or cycle events.

## Offline sync contract

The browser package at `apps/sync-client` provides an IndexedDB outbox. Applications enqueue immutable observation-create operations while offline and call `flushOutbox` when connectivity returns. The transport adapter supplies the authenticated tenant endpoint and stable installation/device UUID. A transport failure defers the batch with bounded exponential backoff; server acknowledgements permanently mark operations accepted or rejected. Keep rejected operations available for user review rather than silently deleting them.

The push endpoint accepts up to 50 operations per request. Each operation is identified by a stable `operationId` scoped to tenant and device. Exact retries replay the durable receipt; reusing an ID with a different payload returns a conflict. Processing is isolated per operation with savepoints, so one invalid observation does not abort other operations in the batch. The initial sync write contract supports append-only observation creation; it does not permit offline edits to cycle state.

The pull endpoint returns tenant-scoped change records ordered by a monotonic cursor. Database triggers serialize feed writes on the tenant row so cursor order is consistent with transaction commit order. Persist `nextCursor` only after the client has durably applied every returned change. The cursor is a feed position, not an authorization token. Clients must continue to authenticate and revalidate tenant membership on every pull.

First-device hydration must apply every bootstrap page before pulling incremental changes from the returned cursor watermark. Sessions are tenant-scoped, immutable and expire after 24 hours; restart bootstrap if a session expires before hydration completes. Expired snapshot cleanup must be scheduled before high-volume production use.

The initial browser outbox does not yet implement background service-worker scheduling, multi-tab leasing, attachment/blob upload, or automatic conflict resolution for mutable resources. Keep local records until a server acknowledgement is received; rejected/conflicting records require explicit review.

## Current scope limitations

This is the first tenant CRUD vertical slice, not the complete farm-management domain. It does not yet include farm invitations, tenant creation/onboarding, sensor ingestion, full offline conflict resolution, resource-level sharing, rate limiting or production observability. Do not enable production writes until authentication provider configuration, database role grants, backup/restore, TLS, secrets, monitoring and operational review are complete.


## Offline bootstrap contract

The bootstrap endpoint materializes farms, plots, planting cycles, lifecycle events, observations and observation metrics into durable snapshot rows. Snapshot creation locks the tenant row and reads the change-feed watermark while holding that lock. Farm/plot and cultivation triggers use the same lock, so the watermark separates the complete snapshot from later committed changes. Apply all pages first, then pull `sync/changes?after=<cursorWatermark>`. Do not advance the live change cursor before all snapshot pages are durably applied. Snapshot sessions expire after 24 hours; discard an incomplete local snapshot and restart if expired. Expired-session garbage collection is an operational requirement before high-volume production use.


## Private field evidence uploads

Create the private Supabase Storage bucket `tsrfarm-private-evidence` before enabling this feature. Keep it private; do not enable public object access. Configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` only on the API server through secret management. The browser receives only short-lived signed upload/view URLs (view URLs expire after five minutes), never the service-role key.

Upload flow:
1. An authenticated tenant member with `care_task:complete` requests an upload intent for a care task. Field workers can create intents only for tasks assigned to their membership.
2. The API validates the tenant, task, membership, MIME type and declared size (maximum 5 MiB), stores a 10-minute single-use intent, and asks Supabase Storage for a signed upload URL.
3. The client uploads the binary directly to the private bucket using the returned signed URL and HTTP PUT.
4. The client confirms the upload. The API locks the intent, checks expiry and ownership, reads object metadata and bytes from Storage using its server-only credential, requires the actual MIME type and byte size to match the intent exactly, and checks the image file signature before accepting it.
5. The API inserts the immutable `care_task_media_assets` record and consumes the intent in the same PostgreSQL transaction. Duplicate confirmation is rejected.

Allowed image types: JPEG, PNG, WebP and AVIF. Maximum size: 5 MiB. Object keys are generated by the API under the tenant/cycle/task namespace. The API does not accept arbitrary object paths from the client. Failed or abandoned intents expire; storage lifecycle cleanup of unreferenced objects is a separate operational task.

## CIME outbox worker (isolated process)

The outbox dispatcher is a separate process, not part of the HTTP API server. Build with `npm run build` and start it with `npm run start:cime-worker`. Configure a dedicated PostgreSQL LOGIN identity that inherits only the non-login `cime_monitor_worker` capability. Do not reuse the API `app_runtime` login or grant the worker direct access to `maintenance_outbox_events`.

Required environment:
- `DATABASE_URL`: dedicated worker connection string.
- `CIME_OUTBOX_DELIVERY_URL`: fixed HTTPS consumer endpoint. HTTP is allowed only for loopback development.
- `CIME_OUTBOX_DELIVERY_TOKEN`: optional bearer credential supplied through the deployment secret manager.

The initial allowlist accepts only `care_task.completed` schema version 1. Delivery uses the stable outbox idempotency key in the `Idempotency-Key` header. The worker acknowledges only after an HTTP 2xx response; network/timeout, 408, 429 and 5xx errors are retryable, while other 4xx responses and unsupported event types are dead-lettered through the fenced database function. Request timeout is bounded and the claim lease is 600 seconds. The worker validates that batch size × request timeout is at most 300 seconds, leaving a safety margin for sequential delivery and ACK. Unused HTTP response bodies are cancelled to release connections. SIGINT/SIGTERM stops new claims and drains the in-flight request.

**Acceptance boundary:** this worker is a delivery adapter, not proof that the downstream consumer is idempotent. The consumer must persist the idempotency key and its side effect atomically, and must return 2xx for safe duplicate replays. Do not configure a production endpoint or deploy this worker until the consumer contract and duplicate-delivery tests pass.

## CIME durable consumer (isolated process)

Run the consumer separately from the API and outbox worker with `npm run start:cime-consumer`. It accepts only authenticated `care_task.completed` schema version 1 events at `POST /events`. Configure a dedicated PostgreSQL LOGIN principal that inherits only `cime_event_consumer`; do not reuse `app_runtime` or `cime_monitor_worker`. The consumer role has INSERT/SELECT on the two inbox/receipt tables only, and no outbox privileges.

The consumer inserts the inbox row and the durable care-task completion receipt in one PostgreSQL transaction. A duplicate with identical event ID, idempotency key, type, schema and payload returns HTTP 200 with `duplicate: true`; a key/event collision with different content returns HTTP 409. The receipt is the consumer's durable local side effect; this first adapter intentionally does not call external services or send notifications. The worker may ACK only after this consumer commits and returns 2xx.

Required environment:
- `DATABASE_URL`: dedicated consumer database login.
- `CIME_CONSUMER_BEARER_TOKEN`: at least 32 characters, supplied through secret management.
- `CIME_OUTBOX_DELIVERY_TOKEN` on the worker must be set to the same secret value as `CIME_CONSUMER_BEARER_TOKEN`; otherwise the consumer rejects delivery with HTTP 401. Keep both values in secret management and rotate them together.
- `CIME_CONSUMER_HOST` and `CIME_CONSUMER_PORT`: listener binding; defaults to loopback and port 8091.

Do not expose the consumer publicly or enable production delivery until actual LOGIN privilege tests, duplicate/replay tests, crash-window tests and TLS/network policy review pass.
