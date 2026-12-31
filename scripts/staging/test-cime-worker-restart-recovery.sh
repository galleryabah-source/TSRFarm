#!/usr/bin/env bash
set -euo pipefail
: "${PGHOST:?PGHOST required}" : "${PGPORT:?PGPORT required}" : "${PGDATABASE:?PGDATABASE required}" : "${PGUSER:?PGUSER required}" : "${PGPASSWORD:?PGPASSWORD required}"

worker_login="cime_outbox_worker_ci"
worker_password="ci-only-worker-password"
consumer_login="cime_event_consumer_ci"
consumer_password="ci-only-not-for-production"
token="ci-cime-worker-consumer-token-0123456789abcdef"
event_id="57000000-0000-4000-8000-000000000045"
tenant_id="57000000-0000-4000-8000-000000000046"
cycle_id="57000000-0000-4000-8000-000000000047"
task_id="57000000-0000-4000-8000-000000000048"
key="care_task.completed:$tenant_id:$task_id"
consumer_pid=""
worker_pid=""
API_DIR="${API_DIR:-apps/api}"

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
DO \$consumer_role\$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='$consumer_login') THEN
  CREATE ROLE $consumer_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$consumer_password';
 END IF;
END
\$consumer_role\$;
ALTER ROLE $consumer_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$consumer_password';
GRANT cime_event_consumer TO $consumer_login;
INSERT INTO tsrfarm.maintenance_outbox_events
 (id,event_type,aggregate_type,aggregate_id,schema_version,idempotency_key,payload,max_attempts)
VALUES
 ('$event_id','care_task.completed','care_task','$task_id',1,'$key',
  jsonb_build_object('tenantId','$tenant_id','plantingCycleId','$cycle_id','careTaskId','$task_id','correlationId','worker-restart-ci'),4);
SQL

export CIME_TEST_EVENT_ID="$event_id" CIME_TEST_TENANT_ID="$tenant_id" CIME_TEST_CYCLE_ID="$cycle_id" CIME_TEST_TASK_ID="$task_id" CIME_TEST_IDEMPOTENCY_KEY="$key"
(
 cd "$API_DIR"
 DATABASE_URL="postgresql://$consumer_login:$consumer_password@$PGHOST:$PGPORT/$PGDATABASE" \
 CIME_CONSUMER_BEARER_TOKEN="$token" CIME_CONSUMER_HOST=127.0.0.1 CIME_CONSUMER_PORT=18092 \
 CIME_TEST_RESPONSE_DELAY_AFTER_COMMIT_MS=2000 NODE_ENV=test \
 node --import tsx src/cime-consumer.ts
) > /tmp/tsrfarm-cime-consumer-restart.log 2>&1 &
consumer_pid=$!

consumer_ready=0
for attempt in $(seq 1 100); do
  if node -e "fetch('http://127.0.0.1:18092/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
    consumer_ready=1
    break
  fi
  if ! kill -0 "$consumer_pid" 2>/dev/null; then
    cat /tmp/tsrfarm-cime-consumer-restart.log >&2
    echo "CIME consumer exited before becoming ready." >&2
    exit 1
  fi
  sleep 0.1
done
if [[ "$consumer_ready" -ne 1 ]]; then
  cat /tmp/tsrfarm-cime-consumer-restart.log >&2
  echo "CIME consumer did not become ready before worker start." >&2
  exit 1
fi

start_worker() {
  (
    cd "$API_DIR"
    DATABASE_URL="postgresql://$worker_login:$worker_password@$PGHOST:$PGPORT/$PGDATABASE" \
    CIME_ALLOW_PRIVATE_HTTP_FOR_STAGING=true CIME_OUTBOX_DELIVERY_URL=http://127.0.0.1:18092/events CIME_OUTBOX_DELIVERY_TOKEN="$token" \
    CIME_OUTBOX_POLL_MS=250 CIME_OUTBOX_BATCH_SIZE=1 CIME_OUTBOX_REQUEST_TIMEOUT_MS=3000 \
    CIME_OUTBOX_LEASE_SECONDS=15 NODE_ENV=test \
    node --import tsx src/cime-worker.ts
  ) >> /tmp/tsrfarm-cime-worker-restart.log 2>&1 &
  worker_pid=$!
}

start_worker
for attempt in $(seq 1 100); do
  status="$(psql_admin -Atqc "SELECT e.status||':'||e.attempt::text||':'||(SELECT count(*) FROM tsrfarm.cime_care_task_completion_receipts r WHERE r.event_id=e.id)::text FROM tsrfarm.maintenance_outbox_events e WHERE e.id='$event_id'")"
  [[ "$status" == "leased:1:1" ]] && break
  kill -0 "$worker_pid" 2>/dev/null || { cat /tmp/tsrfarm-cime-worker-restart.log >&2; exit 1; }
  kill -0 "$consumer_pid" 2>/dev/null || { cat /tmp/tsrfarm-cime-consumer-restart.log >&2; exit 1; }
  sleep 0.1
done
[[ "$status" == "leased:1:1" ]] || { cat /tmp/tsrfarm-cime-worker-restart.log >&2; cat /tmp/tsrfarm-cime-consumer-restart.log >&2; echo "Worker A did not reach durable consumer receipt under lease 1 (observed: $status)." >&2; exit 1; }

# Simulate an abrupt process crash after the consumer commit and before ACK.
kill -KILL "$worker_pid"
wait "$worker_pid" 2>/dev/null || true
worker_pid=""
sleep 16

# Worker B starts after lease expiry and must replay safely.
start_worker
for attempt in $(seq 1 70); do
  status="$(psql_admin -Atqc "SELECT e.status||':'||e.attempt::text||':'||(SELECT count(*) FROM tsrfarm.cime_care_task_completion_receipts r WHERE r.event_id=e.id)::text FROM tsrfarm.maintenance_outbox_events e WHERE e.id='$event_id'")"
  [[ "$status" == "delivered:2:1" ]] && break
  kill -0 "$worker_pid" 2>/dev/null || { cat /tmp/tsrfarm-cime-worker-restart.log >&2; exit 1; }
  kill -0 "$consumer_pid" 2>/dev/null || { cat /tmp/tsrfarm-cime-consumer-restart.log >&2; exit 1; }
  sleep 0.2
done
[[ "$status" == "delivered:2:1" ]] || {
  cat /tmp/tsrfarm-cime-worker-restart.log >&2
  cat /tmp/tsrfarm-cime-consumer-restart.log >&2
  echo "Worker B did not recover the expired lease and deliver the replay." >&2
  exit 1
}

psql_admin <<SQL
DO \$assert\$
DECLARE v_generation bigint; v_inbox integer; v_receipts integer;
BEGIN
 SELECT lease_generation INTO v_generation FROM tsrfarm.maintenance_outbox_events WHERE id='$event_id';
 SELECT count(*) INTO v_inbox FROM tsrfarm.cime_consumer_inbox WHERE event_id='$event_id';
 SELECT count(*) INTO v_receipts FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id='$event_id';
 IF v_generation <> 2 OR v_inbox <> 1 OR v_receipts <> 1 THEN
  RAISE EXCEPTION 'Restart replay invariant failed: generation %, inbox %, receipts %',v_generation,v_inbox,v_receipts;
 END IF;
END
\$assert\$;
SQL

kill -TERM "$worker_pid"
wait "$worker_pid"
worker_pid=""
grep -q '"message":"Shutdown drain complete."' /tmp/tsrfarm-cime-worker-restart.log || {
  cat /tmp/tsrfarm-cime-worker-restart.log >&2
  echo "Restarted worker did not drain cleanly." >&2
  exit 1
}
echo "CIME worker restart recovery passed: worker A crashed after durable consumer commit; lease expired; worker B replayed; one inbox and one receipt remained; event delivered with generation 2."
