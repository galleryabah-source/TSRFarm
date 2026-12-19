\set ON_ERROR_STOP on

DO $outbox_capability_acl$
BEGIN
  IF has_table_privilege('app_cime_outbox_dispatcher', 'tsrfarm.maintenance_outbox_events', 'SELECT')
     OR has_table_privilege('app_cime_outbox_dispatcher', 'tsrfarm.maintenance_outbox_events', 'INSERT')
     OR has_table_privilege('app_cime_outbox_dispatcher', 'tsrfarm.maintenance_outbox_events', 'UPDATE')
     OR has_table_privilege('app_cime_outbox_dispatcher', 'tsrfarm.maintenance_jobs', 'SELECT')
     OR has_table_privilege('app_cime_outbox_dispatcher', 'tsrfarm.maintenance_jobs', 'UPDATE') THEN
    RAISE EXCEPTION 'Outbox dispatcher has direct table privileges';
  END IF;
  IF NOT has_function_privilege('app_cime_outbox_dispatcher',
       'tsrfarm.claim_cime_outbox_event(text,integer)', 'EXECUTE')
     OR NOT has_function_privilege('app_cime_outbox_dispatcher',
       'tsrfarm.ack_cime_outbox_event(uuid,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_cime_outbox_dispatcher',
       'tsrfarm.fail_cime_outbox_event(uuid,text,uuid,text,text,boolean)', 'EXECUTE')
     OR NOT has_function_privilege('app_cime_outbox_dispatcher',
       'tsrfarm.heartbeat_cime_outbox_event(uuid,text,uuid,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Outbox dispatcher is missing a narrow function capability';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('app_cime_outbox_dispatcher','app_cime_outbox_executor')
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole
           OR rolreplication OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'Outbox capability roles have unsafe attributes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE roleid IN (SELECT oid FROM pg_roles
      WHERE rolname IN ('app_cime_outbox_dispatcher','app_cime_outbox_executor'))
       OR member IN (SELECT oid FROM pg_roles
      WHERE rolname IN ('app_cime_outbox_dispatcher','app_cime_outbox_executor'))
  ) THEN
    RAISE EXCEPTION 'Outbox capability roles must not participate in role inheritance';
  END IF;
END;
$outbox_capability_acl$;

INSERT INTO tsrfarm.maintenance_outbox_events(
  id, event_type, aggregate_type, aggregate_id, idempotency_key, payload, available_at
) VALUES
('00000000-0000-4000-8000-000000000031','maintenance.job.test_ack','maintenance_job',
 '00000000-0000-4000-8000-000000000024','ci-outbox-ack','{"correlationId":"ci-outbox-ack"}',
 now() - interval '1 minute'),
('00000000-0000-4000-8000-000000000032','maintenance.job.test_retry','maintenance_job',
 '00000000-0000-4000-8000-000000000024','ci-outbox-retry','{"correlationId":"ci-outbox-retry"}',
 now() - interval '1 minute'),
('00000000-0000-4000-8000-000000000033','maintenance.job.test_dead_letter','maintenance_job',
 '00000000-0000-4000-8000-000000000024','ci-outbox-dead-letter','{"correlationId":"ci-outbox-dead-letter"}',
 now() + interval '1 day'),
('00000000-0000-4000-8000-000000000034','maintenance.job.test_exhausted','maintenance_job',
 '00000000-0000-4000-8000-000000000024','ci-outbox-exhausted','{"correlationId":"ci-outbox-exhausted"}',
 now() + interval '1 day');

UPDATE tsrfarm.maintenance_outbox_events
   SET max_attempts = 1
 WHERE id = '00000000-0000-4000-8000-000000000034';

SET ROLE app_cime_outbox_dispatcher;
SELECT * FROM tsrfarm.claim_cime_outbox_event('ci-outbox-worker-a', 60) \gset ack_
RESET ROLE;

SELECT (:'ack_event_id'::uuid = '00000000-0000-4000-8000-000000000031'::uuid
  AND :'ack_attempt_count'::integer = 1
  AND :'ack_lease_generation'::bigint = 1) AS first_claim_ok \gset
\if :first_claim_ok
\else
  \echo 'Outbox first claim assertion failed'
  \quit 1
\endif

SET ROLE app_cime_outbox_dispatcher;
SELECT tsrfarm.heartbeat_cime_outbox_event(
  :'ack_event_id'::uuid, 'ci-outbox-worker-a', :'ack_lease_token'::uuid, 120
) AS heartbeat_ok \gset
RESET ROLE;

SELECT (:'heartbeat_ok'::boolean) AS heartbeat_assertion \gset
\if :heartbeat_assertion
\else
  \echo 'Outbox lease heartbeat assertion failed'
  \quit 1
\endif

SELECT EXISTS (
  SELECT 1 FROM tsrfarm.maintenance_outbox_events
  WHERE id = :'ack_event_id'::uuid
    AND lease_until > :'ack_lease_until'::timestamptz
) AS heartbeat_extended \gset
\if :heartbeat_extended
\else
  \echo 'Outbox heartbeat did not extend the lease'
  \quit 1
\endif

SET ROLE app_cime_outbox_dispatcher;
SELECT tsrfarm.ack_cime_outbox_event(
  :'ack_event_id'::uuid, 'ci-outbox-worker-a', :'ack_lease_token'::uuid
) AS acked \gset
RESET ROLE;

SELECT (:'acked'::boolean) AS ack_ok \gset
\if :ack_ok
\else
  \echo 'Outbox acknowledgement assertion failed'
  \quit 1
\endif

SET ROLE app_cime_outbox_dispatcher;
SELECT * FROM tsrfarm.claim_cime_outbox_event('ci-outbox-worker-b', 60) \gset retry_first_
SELECT tsrfarm.fail_cime_outbox_event(
  :'retry_first_event_id'::uuid, 'ci-outbox-worker-b', :'retry_first_lease_token'::uuid,
  'TEMPORARY_DELIVERY_FAILURE', 'CI transient delivery failure', true
) AS retry_status \gset
RESET ROLE;

UPDATE tsrfarm.maintenance_outbox_events
   SET available_at = now() - interval '1 second'
 WHERE id = '00000000-0000-4000-8000-000000000032';

SET ROLE app_cime_outbox_dispatcher;
SELECT * FROM tsrfarm.claim_cime_outbox_event('ci-outbox-worker-c', 60) \gset retry_second_
SELECT tsrfarm.heartbeat_cime_outbox_event(
  :'retry_first_event_id'::uuid, 'ci-outbox-worker-b', :'retry_first_lease_token'::uuid, 60
) AS stale_heartbeat \gset
SELECT tsrfarm.ack_cime_outbox_event(
  :'retry_first_event_id'::uuid, 'ci-outbox-worker-b', :'retry_first_lease_token'::uuid
) AS stale_ack \gset
SELECT tsrfarm.ack_cime_outbox_event(
  :'retry_second_event_id'::uuid, 'ci-outbox-worker-c', :'retry_second_lease_token'::uuid
) AS retry_acked \gset
RESET ROLE;

SELECT (
  :'retry_status' = 'queued'
  AND :'retry_first_event_id'::uuid = :'retry_second_event_id'::uuid
  AND :'retry_first_lease_token'::uuid <> :'retry_second_lease_token'::uuid
  AND :'retry_second_lease_generation'::bigint = 2
  AND :'retry_second_attempt_count'::integer = 2
  AND :'stale_heartbeat'::boolean = false
  AND :'stale_ack'::boolean = false
  AND :'retry_acked'::boolean = true
) AS retry_fencing_ok \gset
\if :retry_fencing_ok
\else
  \echo 'Outbox retry and fencing assertion failed'
  \quit 1
\endif

UPDATE tsrfarm.maintenance_outbox_events
   SET available_at = now() - interval '1 second'
 WHERE id = '00000000-0000-4000-8000-000000000033';

SET ROLE app_cime_outbox_dispatcher;
SELECT * FROM tsrfarm.claim_cime_outbox_event('ci-outbox-worker-d', 60) \gset dead_
SELECT tsrfarm.fail_cime_outbox_event(
  :'dead_event_id'::uuid, 'ci-outbox-worker-d', :'dead_lease_token'::uuid,
  'PERMANENT_DELIVERY_FAILURE', 'CI permanent delivery failure', false
) AS dead_status \gset
RESET ROLE;

UPDATE tsrfarm.maintenance_outbox_events
   SET available_at = now() - interval '1 second'
 WHERE id = '00000000-0000-4000-8000-000000000034';

SET ROLE app_cime_outbox_dispatcher;
SELECT * FROM tsrfarm.claim_cime_outbox_event('ci-outbox-worker-e', 60) \gset exhausted_
RESET ROLE;

UPDATE tsrfarm.maintenance_outbox_events
   SET lease_until = now() - interval '1 second'
 WHERE id = '00000000-0000-4000-8000-000000000034';

SET ROLE app_cime_outbox_dispatcher;
SELECT count(*) AS no_claimed_event
  FROM tsrfarm.claim_cime_outbox_event('ci-outbox-worker-f', 60) \gset exhausted_result_
RESET ROLE;

DO $outbox_final_state$
DECLARE
  delivered_row tsrfarm.maintenance_outbox_events%ROWTYPE;
  retry_row tsrfarm.maintenance_outbox_events%ROWTYPE;
  dead_row tsrfarm.maintenance_outbox_events%ROWTYPE;
  exhausted_row tsrfarm.maintenance_outbox_events%ROWTYPE;
  delivered_audits integer;
BEGIN
  SELECT * INTO delivered_row FROM tsrfarm.maintenance_outbox_events
   WHERE id = '00000000-0000-4000-8000-000000000031';
  SELECT * INTO retry_row FROM tsrfarm.maintenance_outbox_events
   WHERE id = '00000000-0000-4000-8000-000000000032';
  SELECT * INTO dead_row FROM tsrfarm.maintenance_outbox_events
   WHERE id = '00000000-0000-4000-8000-000000000033';
  SELECT * INTO exhausted_row FROM tsrfarm.maintenance_outbox_events
   WHERE id = '00000000-0000-4000-8000-000000000034';

  IF delivered_row.status <> 'delivered' OR delivered_row.delivered_at IS NULL
     OR delivered_row.lease_owner IS NOT NULL OR delivered_row.lease_token IS NOT NULL THEN
    RAISE EXCEPTION 'Outbox acknowledgement did not produce a clean delivered state';
  END IF;
  IF retry_row.status <> 'delivered' OR retry_row.attempt_count <> 2
     OR retry_row.lease_generation <> 2 OR retry_row.delivered_at IS NULL THEN
    RAISE EXCEPTION 'Outbox retry/reclaim state is incorrect';
  END IF;
  IF dead_row.status <> 'dead_letter' OR dead_row.last_error_code <> 'PERMANENT_DELIVERY_FAILURE' THEN
    RAISE EXCEPTION 'Permanent outbox failure was not dead-lettered';
  END IF;
  IF exhausted_row.status <> 'dead_letter'
     OR exhausted_row.attempt_count <> exhausted_row.max_attempts
     OR exhausted_row.lease_owner IS NOT NULL OR exhausted_row.lease_token IS NOT NULL THEN
    RAISE EXCEPTION 'Expired outbox event did not dead-letter after attempt exhaustion';
  END IF;

  SELECT count(*) INTO delivered_audits
    FROM tsrfarm.maintenance_audit_events
   WHERE target_type = 'maintenance_outbox_event'
     AND target_id IN (
       '00000000-0000-4000-8000-000000000031',
       '00000000-0000-4000-8000-000000000032'
     )
     AND action = 'maintenance_outbox.delivered';
  IF delivered_audits <> 2 THEN
    RAISE EXCEPTION 'Expected two delivered outbox audit events, got %', delivered_audits;
  END IF;
END;
$outbox_final_state$;

SELECT 'cime_outbox_dispatcher_checks_passed' AS result;
