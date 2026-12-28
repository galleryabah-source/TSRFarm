# TSRFARM Weather Ingestion Worker — Operations

## Purpose

The weather ingestion worker refreshes provider data on a durable schedule. It is a separate process from the public API and has no listening socket or HTTP port.

- API route creates or updates the tenant-scoped weather location and enqueues its current coordinate revision.
- CIME claims due queue rows using `FOR UPDATE SKIP LOCKED`, a bounded lease and monotonically increasing lease generation.
- Worker fetches Open-Meteo data, then writes normalized snapshots/forecast periods inside the matching tenant RLS context.
- Successful work is acknowledged with the current lease generation and scheduled again after the refresh interval.
- Provider failures are persisted as failed ingestion attempts and retried with bounded exponential backoff.
- A stale worker cannot acknowledge a reclaimed or superseded lease.

## Runtime topology

Run the API and worker as separate containers from the same immutable API image:

- API: `node dist/server.js`, private port 8080, exposed only through the trusted reverse proxy/Cloudflare Tunnel.
- Weather worker: `node dist/workers/weather-ingestion.js`, no ports, private outbound HTTPS to Open-Meteo and private PostgreSQL access.
- PostgreSQL remains the canonical source of truth. The worker does not require Redis, MQTT, an AI service or a paid weather contract.

The worker is opt-in and is not started by the API container. The image contains both entrypoints; the deployment platform must run a second container with the worker command override. Do not publish a worker port.

## Database principal — least privilege

Migrations `0059_weather_cime_scheduler.sql` and `0060_weather_location_revision_lock.sql` create the scheduler capabilities and a narrow location-revision lock function:

- `weather_ingestion_runtime`: SELECT on weather locations; SELECT/INSERT on immutable provider snapshots and forecast runs; INSERT on forecast periods and ingestion receipts; SELECT/INSERT/UPDATE on provider health. It has no access to farms, memberships, the scheduler queue or general application tables.
- `cime_monitor_worker`: EXECUTE only on weather queue claim/ack/fail functions; no direct queue-table access.
- `weather_ingestion_runtime` can execute `weather_lock_location_revision(tenant_id, location_id)`. The function is owned by the dedicated `weather_location_lock_owner` NOLOGIN role, which has SELECT plus column-level UPDATE on `location_revision` only (the minimum PostgreSQL privilege required for `SELECT ... FOR SHARE`), cannot bypass RLS, runs with a fixed search path and the worker's transaction-local `app.tenant_id`, and acquires a `FOR SHARE` lock. The worker receives no UPDATE privilege on `weather_locations`.
- The queue itself has ENABLE + FORCE RLS and a control-owner-only policy. The queue owner is reachable only through fixed-search-path SECURITY DEFINER functions.

Provision a dedicated LOGIN principal outside migrations and keep its password in the secret manager:

```sql
CREATE ROLE tsrfarm_weather_worker
  LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION
  PASSWORD '<provision-through-secret-manager>';
GRANT weather_ingestion_runtime, cime_monitor_worker
  TO tsrfarm_weather_worker;
```

Do not grant `app_runtime`, `cime_control_owner`, superuser, BYPASSRLS or direct queue-table privileges to this login. Rotate credentials through the secret manager. The worker's tenant read/write path must set `app.tenant_id` transaction-locally for every claimed tenant.

## Configuration

Required:

- `DATABASE_URL_WEATHER_WORKER`: connection string for the dedicated worker LOGIN.
- PostgreSQL TLS with certificate verification in production.

Optional bounded settings:

| Variable | Default | Allowed range |
|---|---:|---:|
| `WEATHER_WORKER_BATCH_SIZE` | 5 | 1–20 |
| `WEATHER_WORKER_LEASE_SECONDS` | 120 | 30–900 |
| `WEATHER_WORKER_POLL_MS` | 5000 | 1000–60000 |
| `WEATHER_WORKER_REFRESH_SECONDS` | 600 | 60–86400 |

Build and execute:

```sh
npm --prefix apps/api run build
node apps/api/dist/workers/weather-ingestion.js
```

Inside the production container, the compiled entrypoint is `node dist/workers/weather-ingestion.js`.

## Delivery and failure semantics

- At-least-once execution; persistence uses payload hashes and idempotency keys.
- Queue lease ownership is `session_user`; generation fencing rejects stale acknowledgements.
- SIGTERM/SIGINT is graceful: provider I/O has a 4.5-second timeout; the worker checks shutdown before writing and again after commit before acknowledgement. A lease interrupted before acknowledgement is intentionally left for CIME expiry/reclaim. If the evidence transaction committed just before shutdown, the next attempt is safe because persistence is idempotent.
- Provider failures are retried with exponential backoff, capped at six hours and eight attempts. Exhausted work is dead-lettered.
- Coordinate revision changes supersede old queued/in-flight work and fence its lease. Weather evidence remains tied to its original revision.
- A provider timeout or outage must not block the core farm/decision-support transaction.
- Weather data is provider context, not physical IoT telemetry, a manual field observation, a raster or an agronomic prescription.

## Operational queries

Run these with an authorized operations role; do not grant the worker login direct queue-table access.

Queue health by state and oldest due age:

```sql
SELECT
  status,
  count(*) AS jobs,
  min(available_at) FILTER (WHERE status='queued') AS oldest_queued_at,
  max(attempt) FILTER (WHERE status='dead_letter') AS max_dead_letter_attempt
FROM tsrfarm.weather_ingestion_queue
GROUP BY status
ORDER BY status;
```

Provider freshness and failure state:

```sql
SELECT
  provider_code,
  state,
  count(*) AS locations,
  min(last_success_at) AS oldest_last_success_at,
  max(consecutive_failures) AS max_consecutive_failures,
  min(next_attempt_at) AS next_retry_at
FROM tsrfarm.weather_provider_status
GROUP BY provider_code, state
ORDER BY provider_code, state;
```

Recent ingestion outcomes:

```sql
SELECT
  status,
  count(*) AS attempts,
  max(created_at) AS latest_attempt_at,
  max(next_attempt_at) AS latest_scheduled_retry
FROM tsrfarm.weather_ingestion_runs
WHERE created_at >= now() - interval '24 hours'
GROUP BY status
ORDER BY status;
```

Alert on sustained queue growth, oldest due work exceeding the operational SLO, repeated provider failures, stale evidence beyond the 24-hour serving limit, or any dead-letter growth. The worker does not expose an HTTP health endpoint; supervise its process/container exit state and structured logs.

Structured log events:
- `weather_worker_started`, `weather_worker_stopping`: process lifecycle and configured bounds.
- `weather_queue_claimed`: batch claim count.
- `weather_ingestion_succeeded`: location revision, attempt, processing duration and next refresh.
- `weather_ingestion_provider_not_fresh`: provider status, retry/dead-letter queue state and duration.
- `weather_ingestion_retry_recorded`, `weather_ingestion_failed`: worker exception and queue transition.
- `weather_lease_ack_rejected`, `weather_lease_failure_recording_failed`: lease fencing or queue-control failures.
- `weather_ingestion_interrupted_for_shutdown`: in-flight work left for lease recovery.

Do not log provider response payloads, database connection strings, access tokens or credentials. Correlate alerts using queue/location identifiers and the PostgreSQL operational queries above.

## Operational gates still required

Before enabling this worker in production:

1. Apply migrations 0057–0060 through the reviewed migration process.
2. Provision the dedicated LOGIN principal and verify both capability memberships.
3. Configure verified PostgreSQL TLS and outbound HTTPS egress.
4. Run migration/RLS, worker queue fencing, retry, and disposable staging tests on the exact release commit.
5. Run a controlled staging soak: multiple worker replicas, process termination during fetch, lease expiry/reclaim, provider timeout, coordinate change during a lease, and dead-letter recovery.
6. Add queue depth, oldest due age, provider success ratio, stale snapshot age, retry count and dead-letter alerts.
7. Approve production deployment separately.

No worker is enabled and no production database, Cloudflare deployment or credential is changed by this document.
