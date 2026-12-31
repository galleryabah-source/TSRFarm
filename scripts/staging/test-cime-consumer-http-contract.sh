#!/usr/bin/env bash
set -euo pipefail
: "${PGHOST:?PGHOST required}" : "${PGPORT:?PGPORT required}" : "${PGDATABASE:?PGDATABASE required}" : "${PGUSER:?PGUSER required}" : "${PGPASSWORD:?PGPASSWORD required}"
API_DIR="${API_DIR:-apps/api}"
consumer_login="cime_event_consumer_ci"
consumer_password="ci-only-not-for-production"
token="ci-cime-http-contract-token-0123456789abcdef"
port="${CIME_HTTP_TEST_PORT:-18093}"
base="http://127.0.0.1:$port"
event_id="57000000-0000-4000-8000-000000000061"
tenant_id="57000000-0000-4000-8000-000000000062"
cycle_id="57000000-0000-4000-8000-000000000063"
task_id="57000000-0000-4000-8000-000000000064"
key="care_task.completed:$tenant_id:$task_id"
consumer_pid=""

psql_admin() { PGPASSWORD="$PGPASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"; }
cleanup() {
  [[ -n "$consumer_pid" ]] && kill "$consumer_pid" 2>/dev/null || true
  [[ -n "$consumer_pid" ]] && wait "$consumer_pid" 2>/dev/null || true
  psql_admin -c "DROP TRIGGER IF EXISTS cime_http_test_force_failure ON tsrfarm.cime_consumer_inbox; DROP FUNCTION IF EXISTS tsrfarm.cime_http_test_force_failure(); DELETE FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id IN ('$event_id','57000000-0000-4000-8000-000000000065'); DELETE FROM tsrfarm.cime_consumer_inbox WHERE event_id IN ('$event_id','57000000-0000-4000-8000-000000000065');" >/dev/null 2>&1 || true
}
trap cleanup EXIT

psql_admin <<SQL
DO \$role\$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='$consumer_login') THEN
  CREATE ROLE $consumer_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$consumer_password';
 END IF;
END
\$role\$;
ALTER ROLE $consumer_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$consumer_password';
GRANT cime_event_consumer TO $consumer_login;

INSERT INTO tsrfarm.cime_consumer_inbox(event_id,idempotency_key,event_type,schema_version,payload)
VALUES ('$event_id','$key','care_task.completed',1,
 jsonb_build_object('tenantId','$tenant_id','plantingCycleId','$cycle_id','careTaskId','$task_id','correlationId','http-contract-original'));
INSERT INTO tsrfarm.cime_care_task_completion_receipts(inbox_id,event_id,idempotency_key,tenant_id,planting_cycle_id,care_task_id)
SELECT id,'$event_id','$key','$tenant_id','$cycle_id','$task_id'
FROM tsrfarm.cime_consumer_inbox WHERE event_id='$event_id';

CREATE OR REPLACE FUNCTION tsrfarm.cime_http_test_force_failure()
RETURNS trigger LANGUAGE plpgsql AS \$fn\$
BEGIN
 IF NEW.event_id='57000000-0000-4000-8000-000000000065'::uuid THEN
  RAISE EXCEPTION 'forced consumer persistence failure';
 END IF;
 RETURN NEW;
END
\$fn\$;
CREATE TRIGGER cime_http_test_force_failure
BEFORE INSERT ON tsrfarm.cime_consumer_inbox
FOR EACH ROW EXECUTE FUNCTION tsrfarm.cime_http_test_force_failure();
SQL

(
 cd "$API_DIR"
 DATABASE_URL="postgresql://$consumer_login:$consumer_password@$PGHOST:$PGPORT/$PGDATABASE" \
 CIME_CONSUMER_BEARER_TOKEN="$token" CIME_CONSUMER_HOST=127.0.0.1 CIME_CONSUMER_PORT="$port" NODE_ENV=test \
 node --import tsx src/cime-consumer.ts
) >/tmp/tsrfarm-cime-consumer-http-contract.log 2>&1 &
consumer_pid=$!

for attempt in $(seq 1 50); do
 if node -e "fetch('$base/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then break; fi
 kill -0 "$!" 2>/dev/null || true
 sleep 0.1
done

export CIME_HTTP_TEST_BASE="$base" CIME_HTTP_TEST_TOKEN="$token" CIME_HTTP_TEST_EVENT_ID="$event_id" CIME_HTTP_TEST_TENANT_ID="$tenant_id" CIME_HTTP_TEST_CYCLE_ID="$cycle_id" CIME_HTTP_TEST_TASK_ID="$task_id"

node --input-type=module <<'NODE'
const base = process.env.CIME_HTTP_TEST_BASE;
const token = process.env.CIME_HTTP_TEST_TOKEN;
const eventId = process.env.CIME_HTTP_TEST_EVENT_ID;
const tenantId = process.env.CIME_HTTP_TEST_TENANT_ID;
const cycleId = process.env.CIME_HTTP_TEST_CYCLE_ID;
const taskId = process.env.CIME_HTTP_TEST_TASK_ID;
const key = `care_task.completed:${tenantId}:${taskId}`;
const payload = {tenantId, plantingCycleId:cycleId, careTaskId:taskId, correlationId:"http-contract-original"};
const event = {eventId, eventType:"care_task.completed", schemaVersion:1, aggregateType:"care_task", aggregateId:taskId, idempotencyKey:key, payload};
async function post(body) {
 const response = await fetch(`${base}/events`, {method:"POST",headers:{"authorization":`Bearer ${token}`,"content-type":"application/json","idempotency-key":body.idempotencyKey},body:JSON.stringify(body)});
 return {status:response.status,body:await response.json()};
}
const duplicate = await post(event);
if (duplicate.status !== 200 || duplicate.body.duplicate !== true) throw new Error(`identical replay expected 200 duplicate=true, got ${JSON.stringify(duplicate)}`);
const conflict = await post({...event,payload:{...payload,correlationId:"different-payload"}});
if (conflict.status !== 409 || conflict.body.error !== "IDEMPOTENCY_KEY_CONFLICT") throw new Error(`payload conflict expected 409, got ${JSON.stringify(conflict)}`);
const failingEvent = {...event,eventId:"57000000-0000-4000-8000-000000000065",idempotencyKey:"care_task.completed:57000000-0000-4000-8000-000000000066:57000000-0000-4000-8000-000000000067",aggregateId:"57000000-0000-4000-8000-000000000067",payload:{tenantId:"57000000-0000-4000-8000-000000000066",plantingCycleId:"57000000-0000-4000-8000-000000000068",careTaskId:"57000000-0000-4000-8000-000000000067",correlationId:"forced-persistence-failure"}};
const failure = await post(failingEvent);
if (failure.status !== 503 || failure.body.error !== "CONSUMER_PERSISTENCE_UNAVAILABLE") throw new Error(`persistence failure expected 503, got ${JSON.stringify(failure)}`);
process.stdout.write("CIME HTTP contract passed: identical replay 200; payload conflict 409; persistence failure 503.\n");
NODE
