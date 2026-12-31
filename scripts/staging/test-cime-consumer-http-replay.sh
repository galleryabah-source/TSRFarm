#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGPORT:?PGPORT is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGPASSWORD:?PGPASSWORD is required}"

consumer_login="cime_event_consumer_ci"
consumer_password="ci-only-not-for-production"
consumer_token="ci-cime-consumer-token-0123456789abcdef"
event_id="57000000-0000-4000-8000-000000000031"
tenant_id="57000000-0000-4000-8000-000000000032"
cycle_id="57000000-0000-4000-8000-000000000033"
task_id="57000000-0000-4000-8000-000000000034"
key="care_task.completed:$tenant_id:$task_id"

psql_admin() {
  PGPASSWORD="$PGPASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"
}

cleanup() {
  psql_admin -c "DELETE FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id='$event_id'; DELETE FROM tsrfarm.cime_consumer_inbox WHERE event_id='$event_id';" >/dev/null 2>&1 || true
}
trap cleanup EXIT

export PGHOST PGPORT PGDATABASE
export CIME_TEST_CONSUMER_LOGIN="$consumer_login"
export CIME_TEST_CONSUMER_PASSWORD="$consumer_password"
export CIME_TEST_CONSUMER_TOKEN="$consumer_token"
export CIME_CONSUMER_BEARER_TOKEN="$consumer_token"
export CIME_TEST_EVENT_ID="$event_id"
export CIME_TEST_TENANT_ID="$tenant_id"
export CIME_TEST_CYCLE_ID="$cycle_id"
export CIME_TEST_TASK_ID="$task_id"
export CIME_TEST_IDEMPOTENCY_KEY="$key"

node --input-type=module <<'NODE'
import { spawn } from "node:child_process";
import { createServer } from "node:net";

const env = process.env;
const dbUrl = `postgresql://${encodeURIComponent(env.CIME_TEST_CONSUMER_LOGIN)}:${encodeURIComponent(env.CIME_TEST_CONSUMER_PASSWORD)}@${env.PGHOST}:${env.PGPORT}/${env.PGDATABASE}`;
const token = env.CIME_TEST_CONSUMER_TOKEN;
const server = createServer();
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
server.close();

const child = spawn(process.execPath, ["--import", "tsx", "src/cime-consumer.ts"], {
  cwd: process.cwd(),
  env: { ...env, DATABASE_URL: dbUrl, NODE_ENV: "test", CIME_CONSUMER_BEARER_TOKEN: token, CIME_CONSUMER_HOST: "127.0.0.1", CIME_CONSUMER_PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"]
});
let output = "";
child.stdout.on("data", chunk => output += chunk.toString());
child.stderr.on("data", chunk => output += chunk.toString());

const base = `http://127.0.0.1:${port}`;
async function waitReady() {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error(`consumer exited early: ${output}`);
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`consumer did not become ready: ${output}`);
}
const payload = {
  eventId: env.CIME_TEST_EVENT_ID,
  eventType: "care_task.completed",
  schemaVersion: 1,
  aggregateType: "care_task",
  aggregateId: env.CIME_TEST_TASK_ID,
  idempotencyKey: env.CIME_TEST_IDEMPOTENCY_KEY,
  payload: {
    tenantId: env.CIME_TEST_TENANT_ID,
    plantingCycleId: env.CIME_TEST_CYCLE_ID,
    careTaskId: env.CIME_TEST_TASK_ID,
    correlationId: "consumer-http-smoke"
  }
};
const headers = { "content-type": "application/json", "idempotency-key": payload.idempotencyKey, authorization: `Bearer ${token}` };
try {
  await waitReady();
  const unauthorized = await fetch(`${base}/events`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  if (unauthorized.status !== 401) throw new Error(`expected 401 for missing bearer token, received ${unauthorized.status}`);

  const first = await fetch(`${base}/events`, { method: "POST", headers, body: JSON.stringify(payload) });
  const firstBody = await first.json();
  if (first.status !== 200 || firstBody.duplicate !== false) throw new Error(`first delivery failed: ${first.status} ${JSON.stringify(firstBody)}`);

  const second = await fetch(`${base}/events`, { method: "POST", headers, body: JSON.stringify(payload) });
  const secondBody = await second.json();
  if (second.status !== 200 || secondBody.duplicate !== true) throw new Error(`duplicate delivery failed: ${second.status} ${JSON.stringify(secondBody)}`);

  const conflictPayload = { ...payload, payload: { ...payload.payload, correlationId: "conflicting-replay" } };
  const conflict = await fetch(`${base}/events`, { method: "POST", headers, body: JSON.stringify(conflictPayload) });
  if (conflict.status !== 409) throw new Error(`expected 409 for idempotency key with changed payload, received ${conflict.status}`);

  process.stdout.write("CIME consumer HTTP auth, first delivery, duplicate replay and payload-conflict checks passed.\n");
} finally {
  child.kill("SIGTERM");
  await Promise.race([
    new Promise(resolve => child.once("exit", resolve)),
    new Promise(resolve => setTimeout(resolve, 5000))
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
}
NODE

psql_admin -Atqc "DO \$assert_receipt\$
BEGIN
  IF (SELECT count(*) FROM tsrfarm.cime_consumer_inbox WHERE event_id='$event_id') <> 1
     OR (SELECT count(*) FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id='$event_id') <> 1 THEN
    RAISE EXCEPTION 'Consumer HTTP replay did not preserve exactly one durable receipt';
  END IF;
END
\$assert_receipt\$;"

echo "CIME consumer HTTP integration passed."
