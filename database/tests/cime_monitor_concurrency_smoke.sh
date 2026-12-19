#!/usr/bin/env bash
set -euo pipefail

: "\${PGHOST:?PGHOST is required}"
: "\${PGPORT:?PGPORT is required}"
: "\${PGUSER:?PGUSER is required}"
: "\${PGPASSWORD:?PGPASSWORD is required}"
: "\${PGDATABASE:?PGDATABASE is required}"

job_id="00000000-0000-4000-8000-000000000051"
app_name="cime-monitor-claim-a"
lock_log="$(mktemp)"

cleanup() {
  if [[ -n "\${lock_pid:-}" ]]; then
    wait "$lock_pid" 2>/dev/null || true
  fi
  psql -X -v ON_ERROR_STOP=1 >/dev/null <<SQL
DROP TRIGGER IF EXISTS cime_monitor_test_delay_claim ON tsrfarm.maintenance_jobs;
DROP FUNCTION IF EXISTS tsrfarm.cime_monitor_test_delay_claim();
DELETE FROM tsrfarm.maintenance_audit_events
 WHERE target_type = 'maintenance_job' AND target_id = '$job_id';
DELETE FROM tsrfarm.maintenance_jobs WHERE id = '$job_id';
SQL
  rm -f "$lock_log"
}
trap cleanup EXIT

psql -X -v ON_ERROR_STOP=1 <<SQL
INSERT INTO tsrfarm.maintenance_jobs(
  id, job_type, scope, status, idempotency_key, policy_version,
  max_attempts, scheduled_at, available_at
) VALUES (
  '$job_id', 'health_check', '{"probe":"concurrent-monitor-claim"}',
  'queued', 'ci-monitor-concurrent-claim-probe', 'cime-policy-v1',
  3, now() - interval '1 minute', now() - interval '1 minute'
);
SQL

psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE OR REPLACE FUNCTION tsrfarm.cime_monitor_test_delay_claim()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD.status = 'queued' AND NEW.status = 'leased' THEN
    PERFORM pg_sleep(3);
  END IF;
  RETURN NEW;
END;
$function$;

GRANT EXECUTE ON FUNCTION tsrfarm.cime_monitor_test_delay_claim()
  TO app_cime_monitor_executor;

CREATE TRIGGER cime_monitor_test_delay_claim
BEFORE UPDATE ON tsrfarm.maintenance_jobs
FOR EACH ROW
EXECUTE FUNCTION tsrfarm.cime_monitor_test_delay_claim();
SQL

PGAPPNAME="$app_name" psql -X -v ON_ERROR_STOP=1 \
  -c "SET ROLE app_cime_monitor; SELECT * FROM tsrfarm.claim_monitor_maintenance_job('monitor-race-worker-a', 60);" \
  >"$lock_log" 2>&1 &
lock_pid=$!

locked=0
for _ in $(seq 1 60); do
  active="$(psql -X -A -t -v ON_ERROR_STOP=1 -c "
    SELECT count(*)
      FROM pg_stat_activity
     WHERE application_name = '$app_name'
       AND state = 'active'
       AND query LIKE '%claim_monitor_maintenance_job%'
  ")"
  if [[ "$active" == "1" ]]; then
    locked=1
    break
  fi
  sleep 0.1
done

if [[ "$locked" != "1" ]]; then
  cat "$lock_log"
  echo "First monitor claimant did not enter the locked claim operation" >&2
  exit 1
fi

second_claim_count="$(
  PGAPPNAME=cime-monitor-claim-b psql -X -q -A -t -v ON_ERROR_STOP=1 <<'SQL'
SET ROLE app_cime_monitor;
SELECT count(*) FROM tsrfarm.claim_monitor_maintenance_job('monitor-race-worker-b', 60);
SQL
)"

if [[ "$second_claim_count" != "0" ]]; then
  echo "Concurrent monitor claimant unexpectedly claimed a row: $second_claim_count" >&2
  exit 1
fi

wait "$lock_pid"
lock_pid=""

owner_state="$(psql -X -A -t -v ON_ERROR_STOP=1 -c "
  SELECT lease_owner || ':' || status || ':' || lease_generation::text
    FROM tsrfarm.maintenance_jobs
   WHERE id = '$job_id'
")"

if [[ "$owner_state" != "monitor-race-worker-a:leased:1" ]]; then
  echo "Unexpected winning monitor lease state: $owner_state" >&2
  exit 1
fi

third_claim_count="$(
  PGAPPNAME=cime-monitor-claim-c psql -X -q -A -t -v ON_ERROR_STOP=1 <<'SQL'
SET ROLE app_cime_monitor;
SELECT count(*) FROM tsrfarm.claim_monitor_maintenance_job('monitor-race-worker-c', 60);
SQL
)"

if [[ "$third_claim_count" != "0" ]]; then
  echo "A second monitor worker claimed an already leased job: $third_claim_count" >&2
  exit 1
fi

echo "CIME monitor concurrent claim isolation checks passed."
