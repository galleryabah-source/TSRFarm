#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGPORT:?PGPORT is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGPASSWORD:?PGPASSWORD is required}"

# Use isolated per-run LOGIN principals and a throwaway random password.
# Never reuse or rotate a persistent staging credential from this test.
run_suffix="$(date +%s)_${BASHPID}"
worker_password="$(od -An -N24 -tx1 /dev/urandom | tr -d '[:space:]')"
worker_one="cime_monitor_ci_${run_suffix}"
worker_two="cime_monitor_ci_alt_${run_suffix}"
tmp_dir="$(mktemp -d)"
roles_created=0
cleanup() {
  if [[ "$roles_created" == "1" ]]; then
    psql_admin -v ON_ERROR_STOP=1 -c "
      SELECT pg_terminate_backend(pid)
      FROM pg_stat_activity
      WHERE usename IN ('$worker_one', '$worker_two')
        AND pid <> pg_backend_pid();
      DROP ROLE IF EXISTS $worker_one;
      DROP ROLE IF EXISTS $worker_two;
    " >/dev/null 2>&1 || true
  fi
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

psql_admin() {
  PGPASSWORD="$PGPASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"
}
psql_worker() {
  local username="$1"; shift
  PGPASSWORD="$worker_password" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$username" -d "$PGDATABASE" "$@"
}

roles_created=1
psql_admin <<SQL
CREATE ROLE $worker_one LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$worker_password';
CREATE ROLE $worker_two LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$worker_password';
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
complete_result="$(psql_worker "$worker_one" -Atqc "SELECT tsrfarm.cime_monitor_complete('$job_id'::uuid,$lease_generation::bigint,'{}'::jsonb)")"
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
