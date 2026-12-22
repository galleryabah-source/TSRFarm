\\set ON_ERROR_STOP on

DO $outbox_acl$
BEGIN
  IF NOT has_function_privilege('cime_monitor_worker',
      'tsrfarm.cime_claim_outbox_events(integer,integer)', 'EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker',
      'tsrfarm.cime_ack_outbox_event(uuid,bigint)', 'EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker',
      'tsrfarm.cime_fail_outbox_event(uuid,bigint,text,text,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'CIME outbox dispatcher function grants are incomplete';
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
RETURNING id AS outbox_test_event_id \\gset
SELECT set_config('cime.outbox_test_id', :'outbox_test_event_id', false);

SET ROLE cime_monitor_worker;
SELECT event_id AS outbox_first_id, lease_generation AS outbox_first_generation
FROM tsrfarm.cime_claim_outbox_events(5, 60)
WHERE event_id = :'outbox_test_event_id'::uuid
\\gset
RESET ROLE;

UPDATE tsrfarm.maintenance_outbox_events
SET lease_until = clock_timestamp() - interval '1 second'
WHERE id = current_setting('cime.outbox_test_id')::uuid;

SET ROLE cime_monitor_worker;
SELECT event_id AS outbox_second_id, lease_generation AS outbox_second_generation
FROM tsrfarm.cime_claim_outbox_events(5, 60)
WHERE event_id = :'outbox_test_event_id'::uuid
\\gset
SELECT tsrfarm.cime_ack_outbox_event(
  :'outbox_second_id'::uuid, :'outbox_first_generation'::bigint
) AS outbox_stale_ack \\gset
SELECT tsrfarm.cime_ack_outbox_event(
  :'outbox_second_id'::uuid, :'outbox_second_generation'::bigint
) AS outbox_current_ack \\gset
SELECT tsrfarm.cime_fail_outbox_event(
  :'outbox_second_id'::uuid, :'outbox_second_generation'::bigint,
  'SHOULD_NOT_APPLY', 'Already acknowledged event.', true
) AS outbox_post_ack_failure \\gset
SELECT set_config('cime.outbox_stale_ack', :'outbox_stale_ack', false);
SELECT set_config('cime.outbox_current_ack', :'outbox_current_ack', false);
SELECT set_config('cime.outbox_post_ack_failure', coalesce(:'outbox_post_ack_failure','<null>'), false);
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

SELECT 'cime_outbox_dispatcher_fencing_checks_passed' AS result;
