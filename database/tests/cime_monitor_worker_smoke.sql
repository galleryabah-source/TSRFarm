\set ON_ERROR_STOP on

DO $capability_acl$
BEGIN
  IF NOT has_schema_privilege('cime_monitor_worker', 'tsrfarm', 'USAGE')
     OR has_schema_privilege('cime_monitor_worker', 'tsrfarm', 'CREATE') THEN
    RAISE EXCEPTION 'Monitor worker schema privileges are not least-privilege';
  END IF;
  IF has_table_privilege('cime_monitor_worker', 'tsrfarm.maintenance_jobs', 'SELECT')
     OR has_table_privilege('cime_monitor_worker', 'tsrfarm.maintenance_jobs', 'UPDATE')
     OR has_table_privilege('cime_monitor_worker', 'tsrfarm.maintenance_audit_events', 'INSERT') THEN
    RAISE EXCEPTION 'Monitor worker received direct control-plane table access';
  END IF;
  IF NOT has_table_privilege('cime_control_owner', 'tsrfarm.maintenance_jobs', 'SELECT')
     OR NOT has_table_privilege('cime_control_owner', 'tsrfarm.maintenance_jobs', 'UPDATE')
     OR NOT has_table_privilege('cime_control_owner', 'tsrfarm.maintenance_audit_events', 'SELECT')
     OR NOT has_table_privilege('cime_control_owner', 'tsrfarm.maintenance_audit_events', 'INSERT') THEN
    RAISE EXCEPTION 'SECURITY DEFINER owner is missing its narrowly scoped control-plane privileges';
  END IF;
  IF NOT has_function_privilege('cime_monitor_worker', 'tsrfarm.cime_claim_monitor_jobs(integer,integer)', 'EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker', 'tsrfarm.cime_monitor_heartbeat(uuid,bigint,integer)', 'EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker', 'tsrfarm.cime_monitor_complete(uuid,bigint,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker', 'tsrfarm.cime_monitor_fail(uuid,bigint,text,text,boolean)', 'EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker', 'tsrfarm.cime_monitor_acknowledge_cancel(uuid,bigint)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Monitor worker function capability grants are incomplete';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'cime_control_owner'
      AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
      AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolinherit
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'cime_monitor_worker'
      AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
      AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolinherit
  ) THEN
    RAISE EXCEPTION 'CIME owner/capability roles have unsafe attributes';
  END IF;
END;
$capability_acl$;

INSERT INTO tsrfarm.maintenance_jobs(
  job_type, scope, status, autonomy_level, idempotency_key, policy_version,
  attempt, max_attempts, scheduled_at, available_at, correlation_id
)
VALUES (
  'health_check', '{"probe":"cime-lease-fencing"}'::jsonb, 'queued',
  'automatic', 'ci-cime-monitor-fencing-' || gen_random_uuid()::text,
  'ci-cime-v1', 0, 4, clock_timestamp(), clock_timestamp(), 'ci-cime-fencing'
)
RETURNING id AS cime_test_job_id \gset
SELECT set_config('cime.test_job_id', :'cime_test_job_id', false);

SET ROLE cime_monitor_worker;

DO $no_direct_read$
BEGIN
  BEGIN
    PERFORM count(*) FROM tsrfarm.maintenance_jobs;
    RAISE EXCEPTION 'Monitor worker unexpectedly read maintenance_jobs directly';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$no_direct_read$;

SELECT job_id AS cime_first_job_id, lease_generation AS cime_first_generation
FROM tsrfarm.cime_claim_monitor_jobs(1, 60)
WHERE job_id = :'cime_test_job_id'::uuid
\gset

SELECT tsrfarm.cime_monitor_heartbeat(
  :'cime_first_job_id'::uuid, :'cime_first_generation'::bigint, 60
) AS cime_first_heartbeat \gset
SELECT set_config('cime.test_first_heartbeat', :'cime_first_heartbeat', false);
SELECT set_config('cime.test_first_generation', :'cime_first_generation', false);

RESET ROLE;

UPDATE tsrfarm.maintenance_jobs
SET lease_until = clock_timestamp() - interval '1 second'
WHERE id = current_setting('cime.test_job_id')::uuid;

SET ROLE cime_monitor_worker;

SELECT job_id AS cime_second_job_id, lease_generation AS cime_second_generation
FROM tsrfarm.cime_claim_monitor_jobs(1, 60)
WHERE job_id = :'cime_test_job_id'::uuid
\gset

SELECT tsrfarm.cime_monitor_heartbeat(
  :'cime_second_job_id'::uuid, :'cime_first_generation'::bigint, 60
) AS cime_stale_heartbeat \gset
SELECT set_config('cime.test_stale_heartbeat', :'cime_stale_heartbeat', false);

SELECT tsrfarm.cime_monitor_heartbeat(
  :'cime_second_job_id'::uuid, :'cime_second_generation'::bigint, 60
) AS cime_current_heartbeat \gset
SELECT set_config('cime.test_current_heartbeat', :'cime_current_heartbeat', false);

SELECT tsrfarm.cime_monitor_complete(
  :'cime_second_job_id'::uuid,
  :'cime_second_generation'::bigint,
  '{"probe":"completed"}'::jsonb
) AS cime_completion \gset
SELECT set_config('cime.test_completion', :'cime_completion', false);
SELECT set_config('cime.test_second_generation', :'cime_second_generation', false);

RESET ROLE;

DO $fencing_assertions$
DECLARE
  v_generation bigint;
  v_status text;
BEGIN
  SELECT lease_generation, status
  INTO v_generation, v_status
  FROM tsrfarm.maintenance_jobs
  WHERE id = current_setting('cime.test_job_id')::uuid;

  IF current_setting('cime.test_first_heartbeat')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Current first lease heartbeat was rejected';
  END IF;
  IF current_setting('cime.test_stale_heartbeat')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Stale lease generation was accepted';
  END IF;
  IF current_setting('cime.test_current_heartbeat')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Current reclaimed lease heartbeat was rejected';
  END IF;
  IF current_setting('cime.test_completion')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Current lease completion was rejected';
  END IF;
  IF v_generation <> current_setting('cime.test_second_generation')::bigint
     OR v_status <> 'succeeded' THEN
    RAISE EXCEPTION 'Expected fenced generation and succeeded state; got %, %',
      v_generation, v_status;
  END IF;
END;
$fencing_assertions$;

SELECT 'cime_monitor_claim_and_fencing_checks_passed' AS result;

-- Retry budget is bounded and exponential availability is persisted. The
-- monitor capability cannot claim knowledge-ingestion jobs.
INSERT INTO tsrfarm.maintenance_jobs(
  job_type, scope, status, autonomy_level, idempotency_key, policy_version,
  attempt, max_attempts, scheduled_at, available_at, correlation_id
)
VALUES (
  'health_check', '{"probe":"cime-retry"}'::jsonb, 'queued',
  'automatic', 'ci-cime-monitor-retry-' || gen_random_uuid()::text,
  'ci-cime-v1', 0, 2, clock_timestamp(), clock_timestamp(), 'ci-cime-retry'
)
RETURNING id AS cime_retry_job_id \gset
SELECT set_config('cime.test_retry_job_id', :'cime_retry_job_id', false);

SET ROLE cime_monitor_worker;
SELECT job_id AS cime_retry_first_id, lease_generation AS cime_retry_first_generation
FROM tsrfarm.cime_claim_monitor_jobs(1, 60)
WHERE job_id = :'cime_retry_job_id'::uuid
\gset
SELECT tsrfarm.cime_monitor_fail(
  :'cime_retry_first_id'::uuid,
  :'cime_retry_first_generation'::bigint,
  'CI_TRANSIENT_FAILURE',
  'Disposable retry test failure.',
  true
) AS cime_retry_first_status \gset
SELECT set_config('cime.test_retry_first_status', :'cime_retry_first_status', false);
RESET ROLE;

DO $retry_assertion$
DECLARE
  v_status text;
  v_attempt integer;
  v_available_at timestamptz;
BEGIN
  SELECT status, attempt, available_at
  INTO v_status, v_attempt, v_available_at
  FROM tsrfarm.maintenance_jobs
  WHERE id = current_setting('cime.test_retry_job_id')::uuid;
  IF v_status <> 'queued' OR v_attempt <> 1 OR v_available_at <= clock_timestamp()
     OR current_setting('cime.test_retry_first_status') <> 'queued' THEN
    RAISE EXCEPTION 'First transient failure did not schedule bounded retry';
  END IF;
END;
$retry_assertion$;

UPDATE tsrfarm.maintenance_jobs
SET available_at = clock_timestamp()
WHERE id = current_setting('cime.test_retry_job_id')::uuid;

SET ROLE cime_monitor_worker;
SELECT job_id AS cime_retry_second_id, lease_generation AS cime_retry_second_generation
FROM tsrfarm.cime_claim_monitor_jobs(1, 60)
WHERE job_id = :'cime_retry_job_id'::uuid
\gset
SELECT tsrfarm.cime_monitor_fail(
  :'cime_retry_second_id'::uuid,
  :'cime_retry_second_generation'::bigint,
  'CI_RETRY_BUDGET_EXHAUSTED',
  'Disposable final retry test failure.',
  true
) AS cime_retry_final_status \gset
SELECT set_config('cime.test_retry_final_status', :'cime_retry_final_status', false);
RESET ROLE;

INSERT INTO tsrfarm.maintenance_jobs(
  job_type, scope, status, autonomy_level, idempotency_key, policy_version,
  scheduled_at, available_at
)
VALUES (
  'knowledge_ingestion', '{"probe":"monitor-allowlist"}'::jsonb, 'queued',
  'automatic', 'ci-cime-monitor-allowlist-' || gen_random_uuid()::text,
  'ci-cime-v1', clock_timestamp(), clock_timestamp()
)
RETURNING id AS cime_disallowed_job_id \gset
SELECT set_config('cime.test_disallowed_job_id', :'cime_disallowed_job_id', false);

SET ROLE cime_monitor_worker;
SELECT count(*) AS cime_disallowed_claim_count
FROM tsrfarm.cime_claim_monitor_jobs(5, 60)
\gset
SELECT set_config('cime.test_disallowed_claim_count', :'cime_disallowed_claim_count', false);
RESET ROLE;

DO $retry_and_allowlist_assertions$
DECLARE
  v_status text;
  v_completed_at timestamptz;
  v_disallowed_status text;
BEGIN
  SELECT status, completed_at INTO v_status, v_completed_at
  FROM tsrfarm.maintenance_jobs
  WHERE id = current_setting('cime.test_retry_job_id')::uuid;
  SELECT status INTO v_disallowed_status
  FROM tsrfarm.maintenance_jobs
  WHERE id = current_setting('cime.test_disallowed_job_id')::uuid;

  IF current_setting('cime.test_retry_final_status') <> 'dead_letter'
     OR v_status <> 'dead_letter' OR v_completed_at IS NULL THEN
    RAISE EXCEPTION 'Retry budget exhaustion did not dead-letter the job';
  END IF;
  IF current_setting('cime.test_disallowed_claim_count')::integer <> 0
     OR v_disallowed_status <> 'queued' THEN
    RAISE EXCEPTION 'Monitor capability claimed a job outside its allowlist';
  END IF;
END;
$retry_and_allowlist_assertions$;

SELECT 'cime_monitor_claim_fencing_retry_and_allowlist_checks_passed' AS result;


-- Cancellation is terminal for queued work and cannot consume a worker attempt.
INSERT INTO tsrfarm.maintenance_jobs(
  job_type, scope, status, autonomy_level, idempotency_key, policy_version,
  attempt, max_attempts, scheduled_at, available_at, cancel_requested_at
)
VALUES (
  'health_check', '{"probe":"cime-cancel-before-claim"}'::jsonb, 'queued',
  'automatic', 'ci-cime-cancel-queued-' || gen_random_uuid()::text,
  'ci-cime-v1', 0, 4, clock_timestamp(), clock_timestamp(), clock_timestamp()
)
RETURNING id AS cime_cancel_queued_id \gset
SELECT set_config('cime.test_cancel_queued_id', :'cime_cancel_queued_id', false);

SET ROLE cime_monitor_worker;
SELECT count(*) AS cime_cancel_claim_count
FROM tsrfarm.cime_claim_monitor_jobs(5, 60)
\gset
SELECT set_config('cime.test_cancel_claim_count', :'cime_cancel_claim_count', false);
RESET ROLE;

DO $queued_cancel_assertion$
DECLARE
  v_status text;
  v_attempt integer;
BEGIN
  SELECT status, attempt INTO v_status, v_attempt
  FROM tsrfarm.maintenance_jobs
  WHERE id = current_setting('cime.test_cancel_queued_id')::uuid;
  IF v_status <> 'cancelled' OR v_attempt <> 0
     OR current_setting('cime.test_cancel_claim_count')::integer <> 0 THEN
    RAISE EXCEPTION 'Cancellation-requested queued job was claimed or not cancelled';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM tsrfarm.maintenance_audit_events
    WHERE target_id = current_setting('cime.test_cancel_queued_id')
      AND action = 'cime.monitor_job.cancelled'
  ) THEN
    RAISE EXCEPTION 'Queued cancellation recovery did not write an audit event';
  END IF;
END;
$queued_cancel_assertion$;

-- An active worker acknowledges cancellation with the current fenced lease.
INSERT INTO tsrfarm.maintenance_jobs(
  job_type, scope, status, autonomy_level, idempotency_key, policy_version,
  attempt, max_attempts, scheduled_at, available_at
)
VALUES (
  'health_check', '{"probe":"cime-cancel-ack"}'::jsonb, 'queued',
  'automatic', 'ci-cime-cancel-ack-' || gen_random_uuid()::text,
  'ci-cime-v1', 0, 4, clock_timestamp(), clock_timestamp()
)
RETURNING id AS cime_cancel_active_id \gset
SELECT set_config('cime.test_cancel_active_id', :'cime_cancel_active_id', false);

SET ROLE cime_monitor_worker;
SELECT job_id AS cime_cancel_claimed_id, lease_generation AS cime_cancel_generation
FROM tsrfarm.cime_claim_monitor_jobs(1, 60)
WHERE job_id = :'cime_cancel_active_id'::uuid
\gset
RESET ROLE;

UPDATE tsrfarm.maintenance_jobs
SET cancel_requested_at = clock_timestamp()
WHERE id = current_setting('cime.test_cancel_active_id')::uuid;

SET ROLE cime_monitor_worker;
SELECT tsrfarm.cime_monitor_heartbeat(
  :'cime_cancel_claimed_id'::uuid, :'cime_cancel_generation'::bigint, 60
) AS cime_cancel_heartbeat \gset
SELECT tsrfarm.cime_monitor_acknowledge_cancel(
  :'cime_cancel_claimed_id'::uuid, :'cime_cancel_generation'::bigint
) AS cime_cancel_ack \gset
SELECT set_config('cime.test_cancel_heartbeat', :'cime_cancel_heartbeat', false);
SELECT set_config('cime.test_cancel_ack', :'cime_cancel_ack', false);
RESET ROLE;

DO $active_cancel_assertion$
DECLARE
  v_status text;
  v_lease_owner text;
BEGIN
  SELECT status, lease_owner INTO v_status, v_lease_owner
  FROM tsrfarm.maintenance_jobs
  WHERE id = current_setting('cime.test_cancel_active_id')::uuid;
  IF current_setting('cime.test_cancel_heartbeat')::boolean IS DISTINCT FROM false
     OR current_setting('cime.test_cancel_ack')::boolean IS DISTINCT FROM true
     OR v_status <> 'cancelled' OR v_lease_owner IS NOT NULL THEN
    RAISE EXCEPTION 'Active cancellation was not fenced and acknowledged correctly';
  END IF;
END;
$active_cancel_assertion$;

SELECT 'cime_cancellation_recovery_and_acknowledgement_checks_passed' AS result;
