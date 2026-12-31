#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGPORT:?PGPORT is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGPASSWORD:?PGPASSWORD is required}"

consumer_login="cime_event_consumer_ci"
consumer_password="ci-only-not-for-production"
event_id="57000000-0000-4000-8000-000000000021"
tenant_id="57000000-0000-4000-8000-000000000022"
cycle_id="57000000-0000-4000-8000-000000000023"
task_id="57000000-0000-4000-8000-000000000024"
key="care_task.completed:$tenant_id:$task_id"

psql_admin() {
  PGPASSWORD="$PGPASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"
}
psql_consumer() {
  PGPASSWORD="$consumer_password" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$consumer_login" -d "$PGDATABASE" "$@"
}

cleanup_fixture() {
  psql_admin -q -c "DELETE FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id='$event_id'; DELETE FROM tsrfarm.cime_consumer_inbox WHERE event_id IN ('$event_id','57000000-0000-4000-8000-000000000025');" >/dev/null 2>&1 || true
}
trap cleanup_fixture EXIT

psql_admin <<SQL
DO \$roles\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$consumer_login') THEN
    CREATE ROLE $consumer_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$consumer_password';
  END IF;
END
\$roles\$;
ALTER ROLE $consumer_login LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$consumer_password';
GRANT cime_event_consumer TO $consumer_login;

DO \$least_privilege\$
BEGIN
  IF NOT has_table_privilege('$consumer_login','tsrfarm.cime_consumer_inbox','INSERT')
     OR NOT has_table_privilege('$consumer_login','tsrfarm.cime_consumer_inbox','SELECT')
     OR NOT has_table_privilege('$consumer_login','tsrfarm.cime_care_task_completion_receipts','INSERT')
     OR NOT has_table_privilege('$consumer_login','tsrfarm.cime_care_task_completion_receipts','SELECT') THEN
    RAISE EXCEPTION 'Consumer LOGIN did not inherit inbox capability';
  END IF;
  IF has_table_privilege('$consumer_login','tsrfarm.maintenance_outbox_events','SELECT')
     OR has_table_privilege('$consumer_login','tsrfarm.maintenance_outbox_events','INSERT')
     OR has_table_privilege('$consumer_login','tsrfarm.maintenance_outbox_events','UPDATE')
     OR has_table_privilege('$consumer_login','tsrfarm.cime_consumer_inbox','UPDATE')
     OR has_table_privilege('$consumer_login','tsrfarm.cime_consumer_inbox','DELETE')
     OR has_table_privilege('$consumer_login','tsrfarm.cime_care_task_completion_receipts','UPDATE')
     OR has_table_privilege('$consumer_login','tsrfarm.cime_care_task_completion_receipts','DELETE') THEN
    RAISE EXCEPTION 'Consumer LOGIN has privileges beyond inbox SELECT/INSERT';
  END IF;
END
\$least_privilege\$;
SQL

consumer_insert_sql() {
  cat <<SQL
BEGIN;
WITH inbox AS (
  INSERT INTO tsrfarm.cime_consumer_inbox(event_id,idempotency_key,event_type,schema_version,payload)
  VALUES ('$event_id','$key','care_task.completed',1,
    jsonb_build_object('tenantId','$tenant_id','plantingCycleId','$cycle_id','careTaskId','$task_id','correlationId','login-consumer-ci'))
  ON CONFLICT DO NOTHING
  RETURNING id
)
INSERT INTO tsrfarm.cime_care_task_completion_receipts(inbox_id,event_id,idempotency_key,tenant_id,planting_cycle_id,care_task_id)
SELECT id,'$event_id','$key','$tenant_id','$cycle_id','$task_id' FROM inbox;
COMMIT;
SQL
}

consumer_insert_sql | psql_consumer -X -v ON_ERROR_STOP=1 &
consumer_one_pid=$!
consumer_insert_sql | psql_consumer -X -v ON_ERROR_STOP=1 &
consumer_two_pid=$!
wait "$consumer_one_pid"
wait "$consumer_two_pid"

psql_consumer <<SQL
DO \$assert_duplicate\$
BEGIN
  IF (SELECT count(*) FROM tsrfarm.cime_consumer_inbox WHERE event_id='$event_id') <> 1
     OR (SELECT count(*) FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id='$event_id') <> 1 THEN
    RAISE EXCEPTION 'Duplicate LOGIN delivery created more than one durable receipt';
  END IF;
END
\$assert_duplicate\$;
SQL

psql_consumer <<SQL
DO \$payload_conflict\$
DECLARE
  v_rejected boolean := false;
BEGIN
  BEGIN
    INSERT INTO tsrfarm.cime_consumer_inbox
      (event_id,idempotency_key,event_type,schema_version,payload)
    VALUES
      ('$event_id','$key','care_task.completed',1,
       jsonb_build_object(
         'tenantId','$tenant_id',
         'plantingCycleId','$cycle_id',
         'careTaskId','$task_id',
         'correlationId','conflicting-payload'))
    ON CONFLICT DO NOTHING;

    -- A no-op conflict is only a database insertion outcome. The consumer
    -- contract must compare the existing row and reject different payloads.
    IF EXISTS (
      SELECT 1 FROM tsrfarm.cime_consumer_inbox
      WHERE event_id='$event_id' AND idempotency_key='$key'
        AND payload->>'correlationId' <> 'login-consumer-ci'
    ) THEN
      v_rejected := true;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_rejected := true;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Conflicting payload was not detected by the fixture assertion';
  END IF;
  IF (SELECT count(*) FROM tsrfarm.cime_consumer_inbox WHERE event_id='$event_id') <> 1
     OR (SELECT count(*) FROM tsrfarm.cime_care_task_completion_receipts WHERE event_id='$event_id') <> 1 THEN
    RAISE EXCEPTION 'Payload conflict altered durable inbox/receipt state';
  END IF;
END
\$payload_conflict\$;
SQL

psql_consumer <<SQL
DO \$receipt_identity_binding\$
DECLARE
  v_inbox_id uuid;
  v_rejected boolean := false;
BEGIN
  INSERT INTO tsrfarm.cime_consumer_inbox
    (event_id,idempotency_key,event_type,schema_version,payload)
  VALUES
    ('57000000-0000-4000-8000-000000000025',
     'care_task.completed:57000000-0000-4000-8000-000000000026:57000000-0000-4000-8000-000000000027',
     'care_task.completed',1,
     jsonb_build_object(
       'tenantId','57000000-0000-4000-8000-000000000026',
       'plantingCycleId','57000000-0000-4000-8000-000000000028',
       'careTaskId','57000000-0000-4000-8000-000000000027',
       'correlationId','receipt-identity-negative-test'))
  RETURNING id INTO v_inbox_id;
  BEGIN
    INSERT INTO tsrfarm.cime_care_task_completion_receipts
      (inbox_id,event_id,idempotency_key,tenant_id,planting_cycle_id,care_task_id)
    VALUES
      (v_inbox_id,'57000000-0000-4000-8000-000000000029',
       'care_task.completed:57000000-0000-4000-8000-000000000026:57000000-0000-4000-8000-000000000027',
       '57000000-0000-4000-8000-000000000026',
       '57000000-0000-4000-8000-000000000028',
       '57000000-0000-4000-8000-000000000027');
  EXCEPTION WHEN foreign_key_violation THEN
    v_rejected := true;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Receipt with mismatched inbox event identity was accepted';
  END IF;
END
\$receipt_identity_binding\$;
SQL

echo "CIME consumer LOGIN, concurrent idempotency, least privilege and receipt/inbox identity binding checks passed."
