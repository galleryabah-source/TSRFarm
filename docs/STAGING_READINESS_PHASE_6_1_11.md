# TSRFarm — Staging Readiness and Acceptance Runbook

## 1. Purpose and safety boundary

This runbook prepares Phase 6.1.11 for real-identity staging acceptance. It does not authorize production deployment, production database writes, migration execution, or PR merge.

Use a dedicated Supabase project for TSRFarm staging. Do not reuse a Supabase project belonging to another application. Use synthetic test data only; do not copy production personal or farm data into staging.

## 2. Required environment configuration

### Web application

Configure these values in the web application's staging environment, using the exact values from the dedicated TSRFarm staging project:

| Variable | Scope | Source / rule |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Public | Project URL from the staging Supabase project |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public | Publishable/anon key from the same staging project; never a service-role or secret key |
| `TSRFARM_API_URL` | Server-only | HTTPS origin of the staging Fastify API; never expose as `NEXT_PUBLIC_*` |

The web app currently reads the public Supabase URL/key in its browser and server Supabase clients. The API origin is read only by the server-side same-origin proxy.

### Fastify API

Configure these values in the API staging environment:

| Variable | Required | Rule |
|---|---:|---|
| `DATABASE_URL` | Yes | Dedicated staging database connection using a least-privilege runtime role |
| `DATABASE_SSL` | Yes for hosted DB | Enable TLS with certificate verification |
| `AUTH_ISSUER` | Yes | Exact issuer configured by the selected Supabase project's Auth/JWT settings |
| `AUTH_AUDIENCE` | Yes | Exact expected audience configured for the selected project/token profile; do not guess |
| `AUTH_JWKS_URL` | Yes | Trusted HTTPS JWKS endpoint from the selected project's Auth/JWT settings |
| `HOST` | Optional | Bind address appropriate for the staging runtime |
| `PORT` | Optional | Defaults to 8080 |

Do not copy placeholder values from this document into a live environment. Obtain issuer, audience and JWKS URL from the actual staging project and verify that they match tokens issued by that project. Do not place database credentials, access tokens, service-role keys or secret keys in Git, browser variables, build logs or screenshots.

The API README documents asymmetric ES256, RS256 or EdDSA verification and validation of signature, issuer, audience, expiry and subject. Supabase service-role credentials are not required by this API.

## 3. Provisioning sequence

1. Create or select a dedicated Supabase project named for TSRFarm staging.
2. Record its project reference and project URL in the team's approved secret manager; do not commit secrets.
3. Review Auth settings and capture the exact issuer, audience and JWKS URL.
4. Configure at least two test users and at least two separate tenants with distinct memberships/roles. Use synthetic data.
5. Provision the staging PostgreSQL schema using the repository's approved migration process only after reviewing the migration baseline and database target. Never point staging commands at production.
6. Configure a least-privilege API runtime database role. Confirm it does not own tenant tables and does not have `BYPASSRLS`.
7. Configure web and API environment variables in the staging host's secret/environment settings.
8. Deploy only to an isolated staging environment after explicit operational approval.
9. Verify `/healthz` and `/readyz`; readiness must confirm PostgreSQL connectivity.
10. Run the acceptance matrix below and preserve sanitized evidence.

## 4. Authentication acceptance matrix

| Test | Expected result |
|---|---|
| No access token on an authenticated endpoint | HTTP 401 |
| Malformed or invalid signature | HTTP 401 |
| Token from another Supabase project / wrong issuer | HTTP 401 |
| Token with wrong audience | HTTP 401 |
| Expired token | HTTP 401 |
| Valid staging token with valid subject | Identity resolves to the corresponding local user |
| Valid token whose subject has no local active user mapping | Denied; no tenant data returned |
| Token refresh in browser | Requests use the current session token; no persisted bearer token is introduced |

Never treat user-editable metadata, tenant selector cookies, client-supplied role values or client-supplied tenant IDs as authorization evidence.

## 5. Tenant and role isolation acceptance matrix

Create Tenant A and Tenant B with separate synthetic resources. Include at least:
- one owner/admin-level test identity,
- one field-worker identity,
- one viewer identity,
- a user with membership in only one tenant,
- a user with memberships in both tenants if supported by the staging fixtures.

Verify:
1. Tenant A identity can read only Tenant A resources.
2. Tenant B identity can read only Tenant B resources.
3. Changing the tenant ID in the URL cannot disclose or mutate another tenant's resources.
4. A field worker can read cycles and observations and create observations, but cannot create farms/plots or change cycle stages/status unless the API permission matrix explicitly grants it.
5. A viewer can read permitted resources but cannot create observations or mutate farm data.
6. Unknown roles and inactive memberships fail closed.
7. Cross-tenant farm, plot, cycle and observation IDs return a denial/not-found response without leaking resource details.
8. Database RLS remains a defense-in-depth boundary under the actual staging runtime role.

Record the HTTP status and a sanitized request ID for each test; do not include tokens or personal data in evidence.

## 6. Farm workflow acceptance

Using a valid staging identity:
1. Sign in and resolve the active tenant.
2. List farms and create a synthetic farm.
3. List plots under that farm and create a plot.
4. List planting cycles and create a planned cycle.
5. Activate the cycle through the lifecycle endpoint.
6. Load the crop-specific field guide.
7. Update the growth stage where the role permits it.
8. Submit an observation with numeric, text and boolean crop metrics.
9. Confirm the observation appears in server-confirmed history only after the server acknowledges it.
10. Verify that a second tenant cannot read any of these records.

## 7. Offline observation and sync acceptance

Offline scope is deliberately narrow: enqueue an observation for an already-loaded active cycle. Farm/plot/cycle creation, initial load and domain reads remain online-only.

1. Sign in and load an active cycle while online.
2. Disconnect the browser from the network.
3. Submit an observation with numeric, text and boolean metric values.
4. Confirm the UI reports that the observation is queued locally, not server-confirmed.
5. Confirm the pending count increments for the current tenant/device.
6. Reconnect and invoke manual sync.
7. Confirm the server accepts the operation and the pending count decreases.
8. Refresh the page and verify the observation appears in server-confirmed history.
9. Retry the same operation ID and verify idempotent behavior: no duplicate observation is created.
10. Attempt to reuse an operation ID with a different payload and verify conflict handling.
11. Verify a different tenant/device cannot read, acknowledge or defer the queued record.
12. Verify legacy outbox rows without tenant identity are quarantined, not reassigned.
13. Verify a failed or rejected operation is not silently deleted.

## 8. Evidence and exit criteria

Attach sanitized evidence to the staging acceptance record:
- staging project reference (not credentials),
- environment variable names configured (never values),
- auth test matrix with expected/actual status,
- role/tenant matrix with expected/actual result,
- farm workflow results,
- offline enqueue and sync results,
- relevant CI run links and commit SHA,
- unresolved defects with severity and owner.

Phase 6.1.11 is ready for merge review only when all mandatory tests pass, the exact tested commit matches the PR head, and an authorized human explicitly approves the staging evidence. CI success alone is not staging acceptance.

## 9. Current verified baseline

- PR: [Phase 6.1.11 — Farm Management UI](https://github.com/galleryabah-source/TSRFarm/pull/19)
- Branch: `feature/phase-6-1-11-farm-management-ui`
- Previously verified implementation commit: `712072e2b3523d43f7bb725377d27ee4841ee052`
- Latest observed CI on that commit: Web Application Checks, API checks and Database checks all completed successfully.
- This runbook is documentation only; it creates no secrets, database objects, migrations or deployments.
