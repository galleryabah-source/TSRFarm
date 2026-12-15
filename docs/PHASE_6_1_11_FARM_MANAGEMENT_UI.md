# Phase 6.1.11 — Farm Management UI

## Status
- Implementation branch: `feature/phase-6-1-11-farm-management-ui`
- Scope: authenticated, tenant-scoped farm operations UI.
- Deployment: not performed.
- Database migrations: none.
- Hosted Supabase configuration: unchanged.

## Implemented
- Farm list and farm creation using the existing tenant API.
- Plot list and plot creation scoped to the selected farm.
- Planting-cycle list and creation scoped to the selected plot.
- Activation of a planned planting cycle through the existing lifecycle endpoint.
- Observation creation for active cycles, queued locally as the existing `observation.create` sync operation.\n- Typed metric payloads are retained in IndexedDB and partitioned by tenant and device.\n- Pending observation count refreshes after manual sync completes.
- Observation history display.\n- Crop-specific growth-stage catalog and stage updates for active cycles.\n- Crop-specific metric catalog and typed numeric/text/boolean observation values.
- Operational counts for farms, active plots, cycles, and observations.
- Same-origin API proxy allowlist extended for the exact crop/farm/plot/cycle/observation routes used by this UI.

## API contracts used
- `GET /api/v1/crops?limit=50`
- `GET|POST /api/v1/tenants/:tenantId/farms`
- `GET|POST /api/v1/tenants/:tenantId/farms/:farmId/plots`
- `GET /api/v1/tenants/:tenantId/plots/:plotId/planting-cycles`
- `POST /api/v1/tenants/:tenantId/plots/:plotId/planting-cycles`
- `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/status`
- `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/field-guide`\n- `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/stage`\n- `GET|POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations`

All tenant routes continue through the Fastify tenant context, capability checks, and database row scoping. The tenant selector cookie remains a UI preference only; server-resolved membership remains authoritative.

## Data and security boundaries
- Browser requests obtain a current Supabase session token at request time.
- No service-role key or long-lived bearer token is stored in the browser.
- Upstream API origin remains server-only in `TSRFARM_API_URL`.
- The Next.js proxy allowlists exact route shapes and HTTP methods; it does not accept a caller-controlled upstream host.
- Observation writes use `clientMutationId` as the API idempotency key.
- No new operation types or database schema changes were introduced.

## Explicit limitations
- Farm, plot, cycle, and observation forms currently submit online.
- These domain forms are not yet enqueued into IndexedDB and must not be represented as offline-capable.
- The existing browser sync panel remains a separate transport integration.
- The UI currently provides farm/plot creation, cycle creation/activation, growth-stage selection, typed crop metric entry, and tenant/device-scoped offline observation enqueue. Editing/archive, harvest/closure UI, offline farm/plot/cycle creation, and offline startup are out of scope.
- Real Supabase Auth and staging acceptance remain pending from Phase 6.1.10.

## Acceptance gates
- [ ] Web CI and dependency audit pass on the exact PR head.
- [ ] API integration and database/RLS checks remain green.
- [ ] Review tenant isolation and authorization on real staging identities.
- [ ] Verify farm/plot/cycle/observation workflows against a provisioned staging tenant.
- [ ] Approve offline domain mutation policy before adding forms to the outbox.
- [ ] Complete real Supabase issuer/audience/JWKS/subject verification.

**Draft only. Do not merge or deploy until staging acceptance gates are complete.**
