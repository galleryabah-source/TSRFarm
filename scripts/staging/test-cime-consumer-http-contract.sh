#!/usr/bin/env bash
set -euo pipefail
: "${PGHOST:?PGHOST required}" : "${PGPORT:?PGPORT required}" : "${PGDATABASE:?PGDATABASE required}" : "${PGUSER:?PGUSER required}" : "${PGPASSWORD:?PGPASSWORD required}"
API_DIR="${API_DIR:-apps/api}"
consumer_login="cime_event_consumer_ci"
consumer_password="ci-only-not-for-production"
token="ci-cime-http-contract-token-0123456789abcdef"
event_id="57000000-0000-4000-8000-000000000061"
tenant_id="57000000-0000-4000-8000-000000000062"
cycle_id="57000000-0000-4000-8000-000000000063"
task_id="57000000-0000-4000-8000-000000000064"
key="care_task.completed:$tenant_id:$task_id"
psql_admin() { PGPASSWORD="$PGPASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"; }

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
DELETE FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id IN ('$event_id','57000000-0000-4000-8000-000000000065');
DELETE FROM tsrfarm.cime_consumer_inbox WHERE event_id IN ('$event_id','57000000-0000-4000-8000-000000000065');
CREATE OR REPLACE FUNCTION tsrfarm.cime_http_test_force_failure()
RETURNS trigger LANGUAGE plpgsql AS \$fn\$
BEGIN
 IF NEW.event_id='57000000-0000-4000-8000-000000000065'::uuid THEN
  RAISE EXCEPTION 'forced consumer persistence failure';
 END IF;
 RETURN NEW;
END
\$fn\$;
DROP TRIGGER IF EXISTS cime_http_test_force_failure ON tsrfarm.cime_consumer_inbox;
CREATE TRIGGER cime_http_test_force_failure
BEFORE INSERT ON tsrfarm.cime_consumer_inbox
FOR EACH ROW EXECUTE FUNCTION tsrfarm.cime_http_test_force_failure();
SQL

export CIME_HTTP_TEST_TOKEN="$token"
export CIME_HTTP_TEST_EVENT_ID="$event_id"
export CIME_HTTP_TEST_TENANT_ID="$tenant_id"
export CIME_HTTP_TEST_CYCLE_ID="$cycle_id"
export CIME_HTTP_TEST_TASK_ID="$task_id"
export PGHOST PGPORT PGDATABASE
export CIME_HTTP_CONSUMER_LOGIN="$consumer_login"
export CIME_HTTP_CONSUMER_PASSWORD="$consumer_password"
(
 cd "$API_DIR"
 node --input-type=module <<'NODE'
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const env = process.env;
const server = createServer();
await new Promise((resolve,reject) => {
 server.once("error",reject);
 server.listen(0,"127.0.0.1",resolve);
});
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const base = `http://127.0.0.1:${port}`;
const token = env.CIME_HTTP_TEST_TOKEN;
const eventId = env.CIME_HTTP_TEST_EVENT_ID;
const tenantId = env.CIME_HTTP_TEST_TENANT_ID;
const cycleId = env.CIME_HTTP_TEST_CYCLE_ID;
const taskId = env.CIME_HTTP_TEST_TASK_ID;
const key = `care_task.completed:${tenantId}:${taskId}`;
const payload = {tenantId,plantingCycleId:cycleId,careTaskId:taskId,correlationId:"http-contract-original"};
const event = {eventId,eventType:"care_task.completed",schemaVersion:1,aggregateType:"care_task",aggregateId:taskId,idempotencyKey:key,payload};
const child = spawn(process.execPath,["--import","tsx","src/cime-consumer.ts"],{
 env:{...env,DATABASE_URL:`postgresql://${encodeURIComponent(env.CIME_HTTP_CONSUMER_LOGIN)}:${encodeURIComponent(env.CIME_HTTP_CONSUMER_PASSWORD)}@${env.PGHOST}:${env.PGPORT}/${env.PGDATABASE}`,CIME_CONSUMER_BEARER_TOKEN:token,CIME_CONSUMER_HOST:"127.0.0.1",CIME_CONSUMER_PORT:String(port),NODE_ENV:"test"},
 stdio:["ignore","pipe","pipe"]
});
let output="";
child.stdout.on("data",chunk=>output+=chunk.toString());
child.stderr.on("data",chunk=>output+=chunk.toString());
async function waitReady() {
 for(let i=0;i<100;i++) {
  if(child.exitCode!==null) throw new Error(`consumer exited early: ${output}`);
  try { const response=await fetch(`${base}/healthz`); if(response.ok)return; } catch {}
  await delay(100);
 }
 throw new Error(`consumer did not become ready: ${output}`);
}
async function post(body) {
 const response=await fetch(`${base}/events`,{method:"POST",headers:{"authorization":`Bearer ${token}`,"content-type":"application/json","idempotency-key":body.idempotencyKey},body:JSON.stringify(body)});
 return {status:response.status,body:await response.json()};
}
try {
 await waitReady();
 const first=await post(event);
 if(first.status!==200||first.body.duplicate!==false)throw new Error(`first delivery expected 200 duplicate=false, got ${JSON.stringify(first)}`);
 const duplicate=await post(event);
 if(duplicate.status!==200||duplicate.body.duplicate!==true)throw new Error(`identical replay expected 200 duplicate=true, got ${JSON.stringify(duplicate)}`);
 const conflict=await post({...event,payload:{...payload,correlationId:"different-payload"}});
 if(conflict.status!==409||conflict.body.error!=="IDEMPOTENCY_KEY_CONFLICT")throw new Error(`payload conflict expected 409, got ${JSON.stringify(conflict)}`);
 const failedEvent={...event,eventId:"57000000-0000-4000-8000-000000000065",idempotencyKey:"care_task.completed:57000000-0000-4000-8000-000000000066:57000000-0000-4000-8000-000000000067",aggregateId:"57000000-0000-4000-8000-000000000067",payload:{tenantId:"57000000-0000-4000-8000-000000000066",plantingCycleId:"57000000-0000-4000-8000-000000000068",careTaskId:"57000000-0000-4000-8000-000000000067",correlationId:"forced-persistence-failure"}};
 const failure=await post(failedEvent);
 if(failure.status!==503||failure.body.error!=="CONSUMER_PERSISTENCE_UNAVAILABLE")throw new Error(`persistence failure expected 503, got ${JSON.stringify(failure)}`);
 process.stdout.write("CIME HTTP contract passed: identical replay 200; payload conflict 409; persistence failure 503.\\n");
} finally {
 child.kill("SIGTERM");
 await Promise.race([new Promise(resolve=>child.once("exit",resolve)),delay(5000)]);
 if(child.exitCode===null)child.kill("SIGKILL");
}
NODE
)

psql_admin <<SQL
DROP TRIGGER IF EXISTS cime_http_test_force_failure ON tsrfarm.cime_consumer_inbox;
DROP FUNCTION IF EXISTS tsrfarm.cime_http_test_force_failure();
DELETE FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id IN ('$event_id','57000000-0000-4000-8000-000000000065');
DELETE FROM tsrfarm.cime_consumer_inbox WHERE event_id IN ('$event_id','57000000-0000-4000-8000-000000000065');
SQL
