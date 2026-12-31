#!/usr/bin/env bash
set -euo pipefail
: "${PGHOST:?PGHOST required}" : "${PGPORT:?PGPORT required}" : "${PGDATABASE:?PGDATABASE required}" : "${PGUSER:?PGUSER required}" : "${PGPASSWORD:?PGPASSWORD required}"

worker_login="cime_outbox_worker_ci"
worker_password="ci-only-worker-password"
consumer_login="cime_event_consumer_ci"
consumer_password="ci-only-not-for-production"
token="ci-cime-worker-consumer-token-0123456789abcdef"
event_id="57000000-0000-4000-8000-000000000041"
tenant_id="57000000-0000-4000-8000-000000000042"
cycle_id="57000000-0000-4000-8000-000000000043"
task_id="57000000-0000-4000-8000-000000000044"
key="care_task.completed:$tenant_id:$task_id"
consumer_pid=""
worker_pid=""
if [[ -z "${API_DIR:-}" ]]; then
  if [[ -d apps/api ]]; then API_DIR="apps/api"; else API_DIR="."; fi
fi

psql_admin() { PGPASSWORD="$PGPASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"; }
cleanup() {
  [[ -n "$worker_pid" ]] && kill "$worker_pid" 2>/dev/null || true
  [[ -n "$consumer_pid" ]] && kill "$consumer_pid" 2>/dev/null || true
  [[ -n "$worker_pid" ]] && wait "$worker_pid" 2>/dev/null || true
  [[ -n "$consumer_pid" ]] && wait "$consumer_pid" 2>/dev/null || true
  psql_admin -c "DELETE FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id='$event_id'; DELETE FROM tsrfarm.cime_consumer_inbox WHERE event_id='$event_id'; DELETE FROM tsrfarm.maintenance_outbox_events WHERE id='$event_id';" >/dev/null 2>&1 || true
}
trap cleanup EXIT

psql_admin <<SQL
DO \$roles\$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='$worker_login') THEN
  CREATE ROLE $worker_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$worker_password';
 END IF;
END
\$roles\$;
ALTER ROLE $worker_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$worker_password';
GRANT cime_monitor_worker TO $worker_login;
INSERT INTO tsrfarm.maintenance_outbox_events
 (id,event_type,aggregate_type,aggregate_id,schema_version,idempotency_key,payload,max_attempts)
VALUES
 ('$event_id','care_task.completed','care_task','$task_id',1,'$key',
  jsonb_build_object('tenantId','$tenant_id','plantingCycleId','$cycle_id','careTaskId','$task_id','correlationId','worker-crash-window-ci'),4);
SQL

export CIME_TEST_EVENT_ID="$event_id" CIME_TEST_TENANT_ID="$tenant_id" CIME_TEST_CYCLE_ID="$cycle_id" CIME_TEST_TASK_ID="$task_id" CIME_TEST_IDEMPOTENCY_KEY="$key"
(
 cd "$API_DIR"
 DATABASE_URL="postgresql://$consumer_login:$consumer_password@$PGHOST:$PGPORT/$PGDATABASE" \
 CIME_CONSUMER_BEARER_TOKEN="$token" CIME_CONSUMER_HOST=127.0.0.1 CIME_CONSUMER_PORT=18091 \
 CIME_TEST_DROP_RESPONSE_AFTER_COMMIT_ONCE=true CIME_TEST_RESPONSE_DELAY_AFTER_COMMIT_MS=2000 NODE_ENV=test \
 node --import tsx src/cime-consumer.ts
) > /tmp/tsrfarm-cime-consumer-crash-window.log 2>&1 &
consumer_pid=$!

(
 cd "$API_DIR"
 DATABASE_URL="postgresql://$worker_login:$worker_password@$PGHOST:$PGPORT/$PGDATABASE" \
 CIME_ALLOW_PRIVATE_HTTP_FOR_STAGING=true CIME_OUTBOX_DELIVERY_URL=http://127.0.0.1:18091/events CIME_OUTBOX_DELIVERY_TOKEN="$token" \
 CIME_OUTBOX_POLL_MS=500 CIME_OUTBOX_BATCH_SIZE=1 CIME_OUTBOX_REQUEST_TIMEOUT_MS=3000 NODE_ENV=test \
 node --import tsx src/cime-worker.ts
) > /tmp/tsrfarm-cime-worker-crash-window.log 2>&1 &
worker_pid=$!

for attempt in $(seq 1 70); do
  status=$(psql_admin -Atqc "SELECT e.status || ':' || e.attempt::text || ':' || (SELECT count(*) FROM tsrfarm.cime_care_task_completion_receipts r WHERE r.event_id=e.id)::text FROM tsrfarm.maintenance_outbox_events e WHERE e.id='$event_id'")
  # Second attempt has committed its receipt, but the test consumer deliberately
  # holds the HTTP response open. Signal the worker in this in-flight window.
  if [[ "$status" == "leased:2:1" ]]; then break; fi
  if ! kill -0 "$consumer_pid" 2>/dev/null; then cat /tmp/tsrfarm-cime-consumer-crash-window.log; exit 1; fi
  if ! kill -0 "$worker_pid" 2>/dev/null; then cat /tmp/tsrfarm-cime-worker-crash-window.log; exit 1; fi
  sleep 0.2
done
[[ "$status" == "leased:2:1" ]] || {
  cat /tmp/tsrfarm-cime-worker-crash-window.log >&2
  cat /tmp/tsrfarm-cime-consumer-crash-window.log >&2
  echo "Did not reach committed receipt with HTTP response still in flight." >&2
  exit 1
}

# Simulate PostgreSQL severing the worker's pooled connection while the
# consumer has committed its receipt but the HTTP response is still delayed.
# The subsequent ACK must recover through node-postgres Pool reconnection.
terminated_connections="$(psql_admin -Atqc "WITH target AS (SELECT pid FROM pg_stat_activity WHERE application_name='tsrfarm-cime-outbox-worker' AND usename='$worker_login' AND state='idle' AND pid<>pg_backend_pid() ORDER BY backend_start LIMIT 1) SELECT count(*) FROM target WHERE pg_terminate_backend(pid)")"
[[ "$terminated_connections" -eq 1 ]] || {
  cat /tmp/tsrfarm-cime-worker-crash-window.log >&2
  echo "Could not terminate an idle CIME worker PostgreSQL backend for recovery test." >&2
  exit 1
}

# SIGTERM now arrives while fetch() is awaiting the delayed consumer response.
kill -TERM "$worker_pid"
if ! wait "$worker_pid"; then
  cat /tmp/tsrfarm-cime-worker-crash-window.log >&2
  echo "CIME worker did not drain the in-flight delivery after SIGTERM." >&2
  exit 1
fi
worker_pid=""

psql_admin <<SQL
DO \$assert\$
DECLARE v_status text; v_attempt integer; v_generation bigint; v_inbox integer; v_receipts integer; v_error text;
BEGIN
 SELECT status,attempt,lease_generation,last_error_code INTO v_status,v_attempt,v_generation,v_error
 FROM tsrfarm.maintenance_outbox_events WHERE id='$event_id';
 SELECT count(*) INTO v_inbox FROM tsrfarm.cime_consumer_inbox WHERE event_id='$event_id';
 SELECT count(*) INTO v_receipts FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id='$event_id';
 IF v_status <> 'delivered' OR v_attempt <> 2 OR v_generation <> 2 OR v_inbox <> 1 OR v_receipts <> 1 OR v_error <> 'DELIVERY_NETWORK_ERROR' THEN
   RAISE EXCEPTION 'Crash-window invariant failed: status %, attempt %, generation %, inbox %, receipts %, last_error %',v_status,v_attempt,v_generation,v_inbox,v_receipts,v_error;
 END IF;
END
\$assert\$;
SQL

# The worker was signalled during the in-flight HTTP request above.
grep -q '"message":"Shutdown drain complete."' /tmp/tsrfarm-cime-worker-crash-window.log || {
  cat /tmp/tsrfarm-cime-worker-crash-window.log >&2
  echo "CIME worker shutdown drain completion was not observed." >&2
  exit 1
}

echo "CIME worker crash-window replay and graceful SIGTERM shutdown passed: consumer committed then dropped first response; worker retried; receipt remained unique; current lease ACK delivered event; worker drained and exited."
