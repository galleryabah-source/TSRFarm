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

This is the first authenticated web shell, not the completed farm operations UI. It does not yet implement farm/plot navigation, browser sync controller mounting, local-data cleanup policy, invitation/provisioning, rate limiting, or production observability. Those remain explicit staging gates.

Do not deploy publicly until the dedicated Supabase issuer/audience/JWKS configuration is verified against a real access token and the API's tenant-isolation tests pass.

## Production costing policy management

The selected tenant workspace includes a costing policy panel for memberships with `ledger:read`. Tenant owners and administrators can create draft policy versions, add explicit allocation rules, and approve a version. Other ledger readers can inspect policy definitions but cannot change or approve them.

The browser calls the same-origin Next.js API proxy. The proxy allowlists only the costing policy list, detail, create, add-rule and approve routes; the Fastify API revalidates the active tenant membership and the dedicated `costing:manage` permission on every write.

The panel is a policy registry interface only. It does not calculate HPP, allocate ledger costs, create costing snapshots or replace accounting approval. Denominators and units must be explicitly entered; the chosen allocation method adjusts the suggested denominator and unit but the policy owner remains responsible for the actual accounting basis.

## CI validation

The web-check workflow runs TypeScript validation and a production Next.js build. Changes to the web application or its workflow trigger the pull-request checks.


CI gate note: this documentation change also refreshes the PR validation against the Phase 6.1.8 base.
