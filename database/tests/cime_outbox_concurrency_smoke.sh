#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGPORT:?PGPORT is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGPASSWORD:?PGPASSWORD is required}"
: "${PGDATABASE:?PGDATABASE is required}"

event_id="00000000-0000-4000-8000-000000000041"
app_name="cime-outbox-claim-a"
lock_log="$(mktemp)"

cleanup() {
  if [[ -n "${lock_pid:-}" ]]; then
    wait "$lock_pid" 2>/dev/null || true
  fi
  psql -X -v ON_ERROR_STOP=1 >/dev/null <<SQL
DROP TRIGGER IF EXISTS cime_outbox_test_delay_claim ON tsrfarm.maintenance_outbox_events;
DROP FUNCTION IF EXISTS tsrfarm.cime_outbox_test_delay_claim();
DELETE FROM tsrfarm.maintenance_outbox_events WHERE id = '$event_id';
SQL
  rm -f "$lock_log"
}
trap cleanup EXIT

psql -X -v ON_ERROR_STOP=1 <<SQL
INSERT INTO tsrfarm.maintenance_outbox_events(
  id, event_type, aggregate_type, aggregate_id, idempotency_key, payload, available_at
) VALUES (
  '$event_id', 'maintenance.job.concurrent_claim_probe', 'maintenance_job',
  '00000000-0000-4000-8000-000000000024',
  'ci-outbox-concurrent-claim-probe', '{"probe":"concurrent-claim"}',
  now() - interval '1 minute'
);
SQL

psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE OR REPLACE FUNCTION tsrfarm.cime_outbox_test_delay_claim()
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

GRANT EXECUTE ON FUNCTION tsrfarm.cime_outbox_test_delay_claim()
  TO app_cime_outbox_executor;

CREATE TRIGGER cime_outbox_test_delay_claim
BEFORE UPDATE ON tsrfarm.maintenance_outbox_events
FOR EACH ROW
EXECUTE FUNCTION tsrfarm.cime_outbox_test_delay_claim();
SQL
PGAPPNAME="$app_name" psql -X -v ON_ERROR_STOP=1 \
  -c "SET ROLE app_cime_outbox_dispatcher; SELECT * FROM tsrfarm.claim_cime_outbox_event('race-worker-a', 60);" \
  >"$lock_log" 2>&1 &
lock_pid=$!

locked=0
for _ in $(seq 1 60); do
  active="$(psql -X -A -t -v ON_ERROR_STOP=1 -c "
    SELECT count(*)
      FROM pg_stat_activity
     WHERE application_name = '$app_name'
       AND state = 'active'
       AND query LIKE '%claim_cime_outbox_event%'
  ")"
  if [[ "$active" == "1" ]]; then
    locked=1
    break
  fi
  sleep 0.1
done

if [[ "$locked" != "1" ]]; then
  cat "$lock_log"
  echo "First outbox claimant did not enter the locked claim operation" >&2
  exit 1
fi

second_claim_count="$(
  PGAPPNAME=cime-outbox-claim-b psql -X -q -A -t -v ON_ERROR_STOP=1 <<'SQL'
SET ROLE app_cime_outbox_dispatcher;
SELECT count(*) FROM tsrfarm.claim_cime_outbox_event('race-worker-b', 60);
SQL
)"

if [[ "$second_claim_count" != "0" ]]; then
  echo "Concurrent claimant unexpectedly claimed a row: $second_claim_count" >&2
  exit 1
fi

wait "$lock_pid"
lock_pid=""

owner_state="$(psql -X -A -t -v ON_ERROR_STOP=1 -c "
  SELECT lease_owner || ':' || status || ':' || lease_generation::text
    FROM tsrfarm.maintenance_outbox_events
   WHERE id = '$event_id'
")"

if [[ "$owner_state" != "race-worker-a:leased:1" ]]; then
  echo "Unexpected winning outbox lease state: $owner_state" >&2
  exit 1
fi

third_claim_count="$(
  PGAPPNAME=cime-outbox-claim-c psql -X -q -A -t -v ON_ERROR_STOP=1 <<'SQL'
SET ROLE app_cime_outbox_dispatcher;
SELECT count(*) FROM tsrfarm.claim_cime_outbox_event('race-worker-c', 60);
SQL
)"

if [[ "$third_claim_count" != "0" ]]; then
  echo "A second worker claimed an already leased outbox event: $third_claim_count" >&2
  exit 1
fi

echo "CIME outbox concurrent claim isolation checks passed."
