\set ON_ERROR_STOP on

DO $outbox_acl$
BEGIN
  IF NOT has_function_privilege('cime_monitor_worker',
      'tsrfarm.cime_claim_outbox_events(integer,integer)', 'EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker',
      'tsrfarm.cime_ack_outbox_event(uuid,bigint)', 'EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker',
      'tsrfarm.cime_fail_outbox_event(uuid,bigint,text,text,boolean)', 'EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker',
      'tsrfarm.cime_get_outbox_operational_metrics()', 'EXECUTE')
     OR has_function_privilege('app_runtime',
      'tsrfarm.cime_get_outbox_operational_metrics()', 'EXECUTE') THEN
    RAISE EXCEPTION 'CIME outbox dispatcher or metrics function grants are incomplete or over-broad';
  END IF;
  IF has_table_privilege('cime_monitor_worker',
      'tsrfarm.maintenance_outbox_events', 'SELECT')
     OR has_table_privilege('cime_monitor_worker',
      'tsrfarm.maintenance_outbox_events', 'UPDATE') THEN
    RAISE EXCEPTION 'CIME worker has direct outbox table access';
  END IF;
  IF NOT has_table_privilege('cime_control_owner',
      'tsrfarm.maintenance_outbox_events', 'SELECT')
     OR NOT has_table_privilege('cime_control_owner',
      'tsrfarm.maintenance_outbox_events', 'UPDATE') THEN
    RAISE EXCEPTION 'CIME control owner lacks bounded outbox access';
  END IF;
END;
$outbox_acl$;

INSERT INTO tsrfarm.maintenance_outbox_events(
  event_type, aggregate_type, aggregate_id, idempotency_key, payload,
  status, attempt, max_attempts, available_at
)
VALUES (
  'ci.outbox.dispatch', 'ci_test', 'aggregate-text-id',
  'ci-outbox-dispatch-' || gen_random_uuid()::text,
  '{"correlationId":"ci-outbox-dispatch"}'::jsonb,
  'queued', 0, 4, clock_timestamp()
)
RETURNING id AS outbox_test_event_id \gset
SELECT set_config('cime.outbox_test_id', :'outbox_test_event_id', false);

SET ROLE cime_monitor_worker;
DO $metrics_capability$
DECLARE
  v_metrics record;
BEGIN
  SELECT * INTO v_metrics FROM tsrfarm.cime_get_outbox_operational_metrics();
  IF v_metrics.queued_count < 1
     OR v_metrics.leased_count < 0 OR v_metrics.delivered_count < 0
     OR v_metrics.dead_letter_count < 0 OR v_metrics.oldest_queued_age_seconds < 0
     OR v_metrics.expired_lease_count < 0 OR v_metrics.retry_count < 0 THEN
    RAISE EXCEPTION 'CIME operational metrics did not include the queued fixture or returned a negative value';
  END IF;
END;
$metrics_capability$;
RESET ROLE;

SET ROLE cime_monitor_worker;
SELECT event_id AS outbox_first_id, lease_generation AS outbox_first_generation
FROM tsrfarm.cime_claim_outbox_events(5, 60)
WHERE event_id = :'outbox_test_event_id'::uuid
\gset
RESET ROLE;

UPDATE tsrfarm.maintenance_outbox_events
SET lease_until = clock_timestamp() - interval '1 second'
WHERE id = current_setting('cime.outbox_test_id')::uuid;

SET ROLE cime_monitor_worker;
SELECT event_id AS outbox_second_id, lease_generation AS outbox_second_generation
FROM tsrfarm.cime_claim_outbox_events(5, 60)
WHERE event_id = :'outbox_test_event_id'::uuid
\gset
SELECT set_config('cime.outbox_stale_ack',
  tsrfarm.cime_ack_outbox_event(
    :'outbox_second_id'::uuid, :'outbox_first_generation'::bigint
  )::text, false);
SELECT set_config('cime.outbox_current_ack',
  tsrfarm.cime_ack_outbox_event(
    :'outbox_second_id'::uuid, :'outbox_second_generation'::bigint
  )::text, false);
SELECT set_config('cime.outbox_post_ack_failure',
  COALESCE(tsrfarm.cime_fail_outbox_event(
    :'outbox_second_id'::uuid, :'outbox_second_generation'::bigint,
    'SHOULD_NOT_APPLY', 'Already acknowledged event.', true
  ), '<null>'), false);
RESET ROLE;

DO $outbox_fencing$
DECLARE
  v_status text;
  v_generation bigint;
  v_owner text;
BEGIN
  SELECT status, lease_generation, lease_owner
  INTO v_status, v_generation, v_owner
  FROM tsrfarm.maintenance_outbox_events
  WHERE id = current_setting('cime.outbox_test_id')::uuid;

  IF current_setting('cime.outbox_stale_ack')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Stale outbox lease generation was accepted';
  END IF;
  IF current_setting('cime.outbox_current_ack')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Current outbox lease generation was rejected';
  END IF;
  IF current_setting('cime.outbox_post_ack_failure') <> '<null>' THEN
    RAISE EXCEPTION 'Acknowledged outbox event accepted a later failure';
  END IF;
  IF v_status <> 'delivered' OR v_generation <> 2 OR v_owner IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected outbox terminal state: %, %, %', v_status, v_generation, v_owner;
  END IF;
END;
$outbox_fencing$;


-- Retry is bounded; an expired final lease is moved to dead_letter and audited.
INSERT INTO tsrfarm.maintenance_outbox_events(
  event_type, aggregate_type, aggregate_id, idempotency_key, payload,
  status, attempt, max_attempts, available_at
)
VALUES (
  'ci.outbox.retry', 'ci_test', 'aggregate-retry-id',
  'ci-outbox-retry-' || gen_random_uuid()::text,
  '{"correlationId":"ci-outbox-retry"}'::jsonb,
  'queued', 0, 2, clock_timestamp()
)
RETURNING id AS outbox_retry_event_id \gset
SELECT set_config('cime.outbox_retry_id', :'outbox_retry_event_id', false);

SET ROLE cime_monitor_worker;
SELECT event_id AS outbox_retry_first_id, lease_generation AS outbox_retry_first_generation
FROM tsrfarm.cime_claim_outbox_events(5, 60)
WHERE event_id = :'outbox_retry_event_id'::uuid
\gset
SELECT tsrfarm.cime_fail_outbox_event(
  :'outbox_retry_first_id'::uuid, :'outbox_retry_first_generation'::bigint,
  'CI_TRANSIENT_FAILURE', 'Disposable transient delivery failure.', true
) AS outbox_retry_first_status \gset
SELECT set_config('cime.outbox_retry_first_status', :'outbox_retry_first_status', false);
RESET ROLE;

UPDATE tsrfarm.maintenance_outbox_events
SET available_at = clock_timestamp()
WHERE id = current_setting('cime.outbox_retry_id')::uuid;

SET ROLE cime_monitor_worker;
SELECT event_id AS outbox_retry_second_id, lease_generation AS outbox_retry_second_generation
FROM tsrfarm.cime_claim_outbox_events(5, 60)
WHERE event_id = :'outbox_retry_event_id'::uuid
\gset
RESET ROLE;

UPDATE tsrfarm.maintenance_outbox_events
SET lease_until = clock_timestamp() - interval '1 second'
WHERE id = current_setting('cime.outbox_retry_id')::uuid;

SET ROLE cime_monitor_worker;
SELECT count(*) AS outbox_retry_reclaim_count
FROM tsrfarm.cime_claim_outbox_events(5, 60)
WHERE event_id = :'outbox_retry_event_id'::uuid
\gset
SELECT set_config('cime.outbox_retry_reclaim_count', :'outbox_retry_reclaim_count', false);
RESET ROLE;

DO $outbox_retry_assertions$
DECLARE
  v_status text;
  v_attempt integer;
  v_generation bigint;
BEGIN
  SELECT status, attempt, lease_generation
  INTO v_status, v_attempt, v_generation
  FROM tsrfarm.maintenance_outbox_events
  WHERE id = current_setting('cime.outbox_retry_id')::uuid;
  IF current_setting('cime.outbox_retry_first_status') <> 'queued'
     OR current_setting('cime.outbox_retry_reclaim_count')::integer <> 0
     OR v_status <> 'dead_letter' OR v_attempt <> 2 OR v_generation <> 2 THEN
    RAISE EXCEPTION 'Outbox retry exhaustion invariant failed: %, %, %', v_status, v_attempt, v_generation;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM tsrfarm.maintenance_audit_events
    WHERE target_id = current_setting('cime.outbox_retry_id')
      AND action = 'maintenance_outbox.dead_letter'
  ) THEN
    RAISE EXCEPTION 'Outbox retry exhaustion did not write a dead-letter audit event';
  END IF;
END;
$outbox_retry_assertions$;

SET ROLE cime_monitor_worker;
DO $metrics_terminal_state$
DECLARE
  v_metrics record;
BEGIN
  SELECT * INTO v_metrics FROM tsrfarm.cime_get_outbox_operational_metrics();
  IF v_metrics.delivered_count < 1
     OR v_metrics.dead_letter_count < 1
     OR v_metrics.retry_count < 1 THEN
    RAISE EXCEPTION 'CIME metrics failed to reflect delivered, dead-letter or retry transitions: %, %, %',
      v_metrics.delivered_count, v_metrics.dead_letter_count, v_metrics.retry_count;
  END IF;
END;
$metrics_terminal_state$;
RESET ROLE;

SELECT 'cime_outbox_retry_and_dead_letter_checks_passed' AS result;

