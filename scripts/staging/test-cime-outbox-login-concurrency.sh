#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGPORT:?PGPORT is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGPASSWORD:?PGPASSWORD is required}"

worker_password="ci-only-not-for-production"
worker_one="cime_outbox_worker_ci"
worker_two="cime_outbox_worker_ci_alt"
tmp_dir="$(mktemp -d)"
cleanup() { rm -rf "$tmp_dir"; }
trap cleanup EXIT

psql_admin() {
  PGPASSWORD="$PGPASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"
}
psql_worker() {
  local username="$1"; shift
  PGPASSWORD="$worker_password" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$username" -d "$PGDATABASE" "$@"
}

psql_admin <<SQL
DO \$roles\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$worker_one') THEN
    CREATE ROLE $worker_one LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$worker_password';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$worker_two') THEN
    CREATE ROLE $worker_two LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$worker_password';
  END IF;
END
\$roles\$;
ALTER ROLE $worker_one LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$worker_password';
ALTER ROLE $worker_two LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$worker_password';
GRANT cime_monitor_worker TO $worker_one, $worker_two;

INSERT INTO tsrfarm.maintenance_outbox_events(
  event_type,aggregate_type,aggregate_id,idempotency_key,payload,
  status,attempt,max_attempts,available_at
)
SELECT 'ci.outbox.login_race','ci_test','login-race-'||n,
  'ci-outbox-login-race-'||n||'-'||gen_random_uuid()::text,
  jsonb_build_object('correlationId','ci-outbox-login-race','ordinal',n),
  'queued',0,3,clock_timestamp()
FROM generate_series(1,10) AS n;

DO \$least_privilege\$
BEGIN
  IF has_table_privilege('$worker_one','tsrfarm.maintenance_outbox_events','SELECT')
     OR has_table_privilege('$worker_one','tsrfarm.maintenance_outbox_events','UPDATE') THEN
    RAISE EXCEPTION 'LOGIN outbox worker inherited direct table privileges';
  END IF;
  IF NOT has_function_privilege('$worker_one','tsrfarm.cime_claim_outbox_events(integer,integer)','EXECUTE')
     OR NOT has_function_privilege('$worker_one','tsrfarm.cime_ack_outbox_event(uuid,bigint)','EXECUTE') THEN
    RAISE EXCEPTION 'LOGIN outbox worker lacks dispatcher function capability';
  END IF;
END
\$least_privilege\$;
SQL

PGPASSWORD="$worker_password" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$worker_one" -d "$PGDATABASE" -At -F '|' \
  -c "SELECT event_id,lease_generation FROM tsrfarm.cime_claim_outbox_events(5,120) ORDER BY event_id" > "$tmp_dir/worker-one.txt" &
pid_one=$!
PGPASSWORD="$worker_password" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$worker_two" -d "$PGDATABASE" -At -F '|' \
  -c "SELECT event_id,lease_generation FROM tsrfarm.cime_claim_outbox_events(5,120) ORDER BY event_id" > "$tmp_dir/worker-two.txt" &
pid_two=$!
wait "$pid_one"
wait "$pid_two"

count_one="$(wc -l < "$tmp_dir/worker-one.txt" | tr -d ' ')"
count_two="$(wc -l < "$tmp_dir/worker-two.txt" | tr -d ' ')"
[[ "$count_one" == "5" && "$count_two" == "5" ]] || {
  echo "Expected two LOGIN workers to claim five outbox events each; got $count_one and $count_two" >&2
  exit 1
}
unique_claims="$(cat "$tmp_dir/worker-one.txt" "$tmp_dir/worker-two.txt" | cut -d'|' -f1 | sort -u | wc -l | tr -d ' ')"
[[ "$unique_claims" == "10" ]] || {
  echo "Concurrent outbox claim race produced duplicate or missing claims: $unique_claims unique" >&2
  exit 1
}

IFS='|' read -r event_id lease_generation < "$tmp_dir/worker-one.txt"
wrong_owner_result="$(psql_worker "$worker_two" -Atqc "SELECT tsrfarm.cime_ack_outbox_event('$event_id'::uuid,$lease_generation::bigint)")"
[[ "$wrong_owner_result" == "f" ]] || {
  echo "A different LOGIN worker unexpectedly acknowledged another worker's event" >&2
  exit 1
}
ack_result="$(psql_worker "$worker_one" -Atqc "SELECT tsrfarm.cime_ack_outbox_event('$event_id'::uuid,$lease_generation::bigint)")"
[[ "$ack_result" == "t" ]] || {
  echo "The owning LOGIN worker could not acknowledge its fenced event" >&2
  exit 1
}

psql_admin -Atqc "DO \$assert_completion\$
BEGIN
  IF (SELECT status FROM tsrfarm.maintenance_outbox_events WHERE id='$event_id'::uuid) <> 'delivered' THEN
    RAISE EXCEPTION 'LOGIN worker acknowledgement did not persist delivered state';
  END IF;
  IF (SELECT count(*) FROM tsrfarm.maintenance_outbox_events
      WHERE payload->>'correlationId'='ci-outbox-login-race'
        AND status='leased' AND lease_generation=1
        AND lease_owner IN ('$worker_one','$worker_two')) <> 10 THEN
    RAISE EXCEPTION 'Concurrent LOGIN outbox claims were not uniquely fenced to session_user';
  END IF;
END
\$assert_completion\$;"

echo "CIME outbox LOGIN identity, concurrent claim and owner-fenced acknowledgement checks passed."
