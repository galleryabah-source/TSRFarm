# TSRFarm Web Application

Next.js 15 + TypeScript application shell using Supabase Auth and the existing Fastify identity API.

## Setup

1. Use a dedicated TSRFarm Supabase project; never reuse another application's project.
2. Copy `.env.example` to `.env.local`.
3. Set the Supabase project URL and publishable/anon key, plus the server-only `TSRFARM_API_URL`.
4. Create/provision the corresponding local TSRFarm user and active tenant membership through the approved administrative process.
5. Run with Node.js 22: `npm install`, `npm run dev`.

## Authentication and authorization

- Supabase Auth performs sign-in and session refresh.
- The web server obtains the current access token and calls `GET /api/v1/identity/me`.
- Tenant choices are rendered only from the API's active membership list.
- Tenant selection is stored in an HttpOnly cookie as a UI preference; the API revalidates membership and role on every tenant-scoped request.
- The browser never receives the API bearer token through application props or JavaScript.
- No service-role key is used or exposed.
- A valid Supabase Auth account without a provisioned TSRFarm identity remains denied by the API.

## Scope and limitations

The authenticated web application now includes a tenant-scoped Farm Command Center, unified in-page navigation for farm structure, planting cycles, care calendar and cycle operations, plus the existing farm productivity, growth monitoring, plant health, harvest, inventory, sales and ledger workflows. The command-center KPIs are derived from the active tenant's currently loaded farm/plot/cycle/observation records; they are not cross-tenant aggregates. Browser sync remains a separately mounted workflow. Local-data cleanup policy, invitation/provisioning, rate limiting, full operational observability and production runbooks remain explicit staging gates.

Do not deploy publicly until the dedicated Supabase issuer/audience/JWKS configuration is verified against a real access token and the API's tenant-isolation tests pass.

## User interface scope

- Dashboard figures are contextual to the selected tenant, farm and plot. Empty states are intentional when operational records do not exist.
- Navigation uses in-page anchors across the farm overview, structure, planting cycles, care calendar, growth monitoring, plant health, harvest/finance operations and productivity comparison. Existing workflows remain in one authenticated workspace; no unsupported module routes are implied.
- Responsive styles cover desktop and narrow screens, but real-device browser UAT is still required before production release.

## CI validation

The web-check workflow runs TypeScript validation and a production Next.js build. Changes to the web application or its workflow trigger the pull-request checks.


CI gate note: this documentation change also refreshes the PR validation against the Phase 6.1.8 base.
