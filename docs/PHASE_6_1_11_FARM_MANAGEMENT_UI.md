# Phase 6.1.11 — Farm Management UI

## Status
- Implementation branch: `feature/phase-6-1-11-farm-management-ui`
- Scope: authenticated, tenant-scoped farm operations UI.
- Deployment: not performed.
- Database migrations: none.
- Hosted Supabase configuration: unchanged.
- Staging acceptance: pending a dedicated TSRFarm staging Supabase project and test identities.

## Implemented
- Farm list and creation using the existing tenant API.
- Plot list and creation scoped to the selected farm.
- Planting-cycle list and creation scoped to the selected plot.
- Activation of planned planting cycles through the existing lifecycle endpoint.
- Crop-specific growth-stage catalog and stage updates for active cycles.
- Crop-specific metric catalog and typed numeric, text, and boolean metric entry.
- Observation history from server-confirmed records.
- Offline observation creation for an already-loaded active cycle using the existing `observation.create` sync operation.
- Tenant/device-scoped IndexedDB outbox and pending observation count.
- Pending count refresh after manual sync completion.
- Operational counts for farms, active plots, cycles, and observations.
- Same-origin API proxy allowlist extended for the exact routes used by this UI.
- Browser E2E coverage for typed metric persistence in the offline outbox.

## API contracts used
- `GET /api/v1/crops?limit=50`
- `GET|POST /api/v1/tenants/:tenantId/farms`
- `GET|POST /api/v1/tenants/:tenantId/farms/:farmId/plots`
- `GET /api/v1/tenants/:tenantId/plots/:plotId/planting-cycles`
- `POST /api/v1/tenants/:tenantId/plots/:plotId/planting-cycles`
- `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/status`
- `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/field-guide`
- `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/stage`
- `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations`
- Observation writes are delivered through the existing sync batch endpoint.

All tenant routes continue through the Fastify tenant context, capability checks, and database row scoping. The tenant selector cookie remains a UI preference only; server-resolved membership is authoritative.

## Data and security boundaries
- Browser requests obtain the current Supabase session access token at request time.
- No service-role key or long-lived bearer token is stored in the browser.
- Upstream API origin remains server-only in `TSRFARM_API_URL`.
- The Next.js proxy allowlists exact route shapes and HTTP methods; it does not accept a caller-controlled upstream host.
- Observation writes use stable operation IDs and server-side idempotency receipts.
- No new operation types or database schema changes were introduced.
- Legacy outbox rows without tenant identity are quarantined rather than assigned to a tenant.

## Offline capability boundary
- Offline-capable: enqueue an observation for an already-loaded active cycle, including typed crop metrics.
- Online-required: sign-in, tenant membership resolution, farm/plot/cycle reads and creation, cycle activation, field-guide loading, and observation-history reads.
- Offline startup, full farm/plot/cycle snapshot rendering, farm/plot/cycle creation while offline, and local queue review/edit/delete UI are not included.
- A queued observation is not server-confirmed until the sync endpoint acknowledges it. The UI must not present a pending item as committed server history.

## Acceptance gates
- [x] Web CI and dependency audit pass on the exact PR head.
- [x] API build, integration, PostgreSQL, browser E2E and RLS checks pass on the exact PR head.
- [ ] Provision a dedicated TSRFarm staging Supabase project; do not reuse another application's project.
- [ ] Configure exact Supabase issuer, audience and JWKS URL in the staging API environment.
- [ ] Configure web public Supabase URL/key and server-only API origin in staging.
- [ ] Validate JWT signature, issuer, audience, expiry and subject using real staging identities.
- [ ] Verify role permissions and cross-tenant denial using at least two tenants.
- [ ] Verify offline observation enqueue, reconnect, manual sync, idempotent retry and server-confirmed history.
- [ ] Verify tenant/device outbox isolation and legacy-row quarantine in a real browser session.
- [ ] Complete browser UAT and record evidence before merge approval.

**Draft only. Do not merge or deploy until staging acceptance gates are complete.**
