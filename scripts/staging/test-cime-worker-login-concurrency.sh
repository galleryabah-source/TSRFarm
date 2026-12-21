#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGPORT:?PGPORT is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGPASSWORD:?PGPASSWORD is required}"

worker_password="ci-only-not-for-production"
worker_one="cime_monitor_worker_ci"
worker_two="cime_monitor_worker_ci_alt"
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

INSERT INTO tsrfarm.maintenance_jobs(
  job_type,scope,status,autonomy_level,idempotency_key,policy_version,
  attempt,max_attempts,scheduled_at,available_at
)
SELECT
  'health_check',jsonb_build_object('probe','login-concurrency', 'ordinal',n),
  'queued','automatic','ci-cime-login-race-'||n||'-'||gen_random_uuid()::text,
  'ci-cime-login-v1',0,3,clock_timestamp(),clock_timestamp()
FROM generate_series(1,10) AS n;

DO \$least_privilege\$
BEGIN
  IF has_table_privilege('$worker_one','tsrfarm.maintenance_jobs','SELECT')
     OR has_table_privilege('$worker_one','tsrfarm.maintenance_jobs','UPDATE')
     OR has_table_privilege('$worker_one','tsrfarm.maintenance_audit_events','SELECT') THEN
    RAISE EXCEPTION 'LOGIN worker inherited direct control-plane table privileges';
  END IF;
  IF NOT has_function_privilege('$worker_one','tsrfarm.cime_claim_monitor_jobs(integer,integer)','EXECUTE')
     OR NOT has_function_privilege('$worker_one','tsrfarm.cime_monitor_heartbeat(uuid,bigint,integer)','EXECUTE')
     OR NOT has_function_privilege('$worker_one','tsrfarm.cime_monitor_complete(uuid,bigint,jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'LOGIN worker did not inherit the monitor function capability';
  END IF;
END
\$least_privilege\$;
SQL

PGPASSWORD="$worker_password" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$worker_one" -d "$PGDATABASE" -At -F '|' \
  -c "SELECT job_id,lease_generation FROM tsrfarm.cime_claim_monitor_jobs(5,120) ORDER BY job_id" > "$tmp_dir/worker-one.txt" &
pid_one=$!
PGPASSWORD="$worker_password" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$worker_two" -d "$PGDATABASE" -At -F '|' \
  -c "SELECT job_id,lease_generation FROM tsrfarm.cime_claim_monitor_jobs(5,120) ORDER BY job_id" > "$tmp_dir/worker-two.txt" &
pid_two=$!
wait "$pid_one"
wait "$pid_two"

count_one="$(wc -l < "$tmp_dir/worker-one.txt" | tr -d ' ')"
count_two="$(wc -l < "$tmp_dir/worker-two.txt" | tr -d ' ')"
[[ "$count_one" == "5" && "$count_two" == "5" ]] || {
  echo "Expected two LOGIN sessions to claim five jobs each; got $count_one and $count_two" >&2
  exit 1
}
unique_claims="$(cat "$tmp_dir/worker-one.txt" "$tmp_dir/worker-two.txt" | cut -d'|' -f1 | sort -u | wc -l | tr -d ' ')"
[[ "$unique_claims" == "10" ]] || {
  echo "Concurrent claim race produced duplicate or missing job claims: $unique_claims unique" >&2
  exit 1
}

psql_admin -Atqc "DO \$assert_claims\$
BEGIN
  IF (SELECT count(*) FROM tsrfarm.maintenance_jobs
      WHERE idempotency_key LIKE 'ci-cime-login-race-%'
        AND status='leased'
        AND lease_owner IN ('$worker_one','$worker_two')
        AND lease_generation=1
        AND attempt=1) <> 10 THEN
    RAISE EXCEPTION 'Concurrent LOGIN claims were not uniquely fenced to actual session_user identities';
  END IF;
END
\$assert_claims\$;"

IFS='|' read -r job_id lease_generation < "$tmp_dir/worker-one.txt"
wrong_owner_result="$(psql_worker "$worker_two" -Atqc "SELECT tsrfarm.cime_monitor_heartbeat('$job_id'::uuid,$lease_generation::bigint,60)")"
[[ "$wrong_owner_result" == "f" ]] || {
  echo "A different LOGIN worker unexpectedly renewed another worker's lease" >&2
  exit 1
}
heartbeat_result="$(psql_worker "$worker_one" -Atqc "SELECT tsrfarm.cime_monitor_heartbeat('$job_id'::uuid,$lease_generation::bigint,60)")"
[[ "$heartbeat_result" == "t" ]] || {
  echo "The owning LOGIN worker could not renew its fenced lease" >&2
  exit 1
}
complete_result="$(psql_worker "$worker_one" -Atqc "SELECT tsrfarm.cime_monitor_complete('$job_id'::uuid,$lease_generation::bigint,'{"source":"login-smoke"}'::jsonb)")"
[[ "$complete_result" == "t" ]] || {
  echo "The owning LOGIN worker could not complete its fenced lease" >&2
  exit 1
}

psql_admin -Atqc "DO \$assert_completion\$
BEGIN
  IF (SELECT status FROM tsrfarm.maintenance_jobs WHERE id='$job_id'::uuid) <> 'succeeded' THEN
    RAISE EXCEPTION 'LOGIN worker completion did not persist succeeded state';
  END IF;
END
\$assert_completion\$;"

echo "CIME LOGIN identity, function-only privilege and concurrent claim fencing checks passed."
