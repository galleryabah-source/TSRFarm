\set ON_ERROR_STOP on

DO $inbox_capability_acl$
BEGIN
  IF has_table_privilege('app_cime_inbox_consumer',
       'tsrfarm.maintenance_inbox_receipts', 'SELECT')
     OR has_table_privilege('app_cime_inbox_consumer',
       'tsrfarm.maintenance_inbox_receipts', 'INSERT')
     OR has_table_privilege('app_cime_inbox_consumer',
       'tsrfarm.maintenance_outbox_events', 'SELECT')
     OR has_table_privilege('app_cime_inbox_consumer',
       'tsrfarm.maintenance_audit_events', 'INSERT')
     OR NOT has_function_privilege('app_cime_inbox_consumer',
       'tsrfarm.consume_cime_inbox_event(text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_cime_inbox_executor',
       'tsrfarm.consume_cime_inbox_event(text,uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime',
       'tsrfarm.consume_cime_inbox_event(text,uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime_ci',
       'tsrfarm.consume_cime_inbox_event(text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'CIME inbox consumer capability is not least-privileged';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('app_cime_inbox_consumer','app_cime_inbox_executor')
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole
           OR rolreplication OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'CIME inbox roles have unsafe attributes';
  END IF;
END;
$inbox_capability_acl$;

CREATE TEMP TABLE cime_inbox_effects (
  event_id uuid PRIMARY KEY,
  effect_count integer NOT NULL DEFAULT 1
);
GRANT INSERT, SELECT ON cime_inbox_effects TO app_cime_inbox_consumer;

INSERT INTO tsrfarm.maintenance_outbox_events(
  id, event_type, schema_version, aggregate_type, aggregate_id,
  idempotency_key, payload, status, attempt_count, max_attempts,
  lease_owner, lease_token, lease_until, lease_generation
) VALUES (
  '00000000-0000-4000-8000-0000000000a1',
  'maintenance.job.completed', 1, 'maintenance_job',
  '00000000-0000-4000-8000-0000000000a2',
  'ci-cime-inbox-event-atomicity',
  '{"jobId":"00000000-0000-4000-8000-0000000000a2","status":"completed"}',
  'leased', 1, 8, 'ci-inbox-dispatcher',
  '00000000-0000-4000-8000-0000000000a3',
  now() + interval '2 minutes', 1
);

-- Simulate consumer crash before commit: both inbox receipt and local side effect roll back.
BEGIN;
SET ROLE app_cime_inbox_consumer;
SELECT accepted AS first_attempt_accepted
  FROM tsrfarm.consume_cime_inbox_event(
    'maintenance_reporter', '00000000-0000-4000-8000-0000000000a1'
  ) \gset rollback_
INSERT INTO pg_temp.cime_inbox_effects(event_id)
VALUES ('00000000-0000-4000-8000-0000000000a1');
RESET ROLE;
ROLLBACK;

SELECT 1 / CASE WHEN NOT EXISTS (
  SELECT 1 FROM tsrfarm.maintenance_inbox_receipts
   WHERE consumer_name = 'maintenance_reporter'
     AND event_id = '00000000-0000-4000-8000-0000000000a1'
) AND NOT EXISTS (
  SELECT 1 FROM pg_temp.cime_inbox_effects
   WHERE event_id = '00000000-0000-4000-8000-0000000000a1'
) THEN 1 ELSE 0 END AS receipt_and_effect_rolled_back_together;

-- Redelivery after rollback is accepted; receipt and local side effect commit atomically.
BEGIN;
SET ROLE app_cime_inbox_consumer;
SELECT accepted AS committed_attempt_accepted
  FROM tsrfarm.consume_cime_inbox_event(
    'maintenance_reporter', '00000000-0000-4000-8000-0000000000a1'
  ) \gset committed_
INSERT INTO pg_temp.cime_inbox_effects(event_id)
VALUES ('00000000-0000-4000-8000-0000000000a1');
RESET ROLE;
COMMIT;

SELECT 1 / CASE WHEN :'committed_accepted'::boolean THEN 1 ELSE 0 END
  AS redelivery_after_rollback_accepted;

-- Duplicate delivery is acknowledged without repeating local effects.
SET ROLE app_cime_inbox_consumer;
SELECT accepted AS duplicate_accepted
  FROM tsrfarm.consume_cime_inbox_event(
    'maintenance_reporter', '00000000-0000-4000-8000-0000000000a1'
  ) \gset duplicate_
RESET ROLE;

SELECT 1 / CASE WHEN NOT :'duplicate_accepted'::boolean
  AND (SELECT count(*) FROM pg_temp.cime_inbox_effects
       WHERE event_id = '00000000-0000-4000-8000-0000000000a1') = 1
  AND (SELECT count(*) FROM tsrfarm.maintenance_inbox_receipts
       WHERE consumer_name = 'maintenance_reporter'
         AND event_id = '00000000-0000-4000-8000-0000000000a1') = 1
  THEN 1 ELSE 0 END AS duplicate_does_not_repeat_effect;

-- Unknown, queued, or dead-letter events are not consumable.
SET ROLE app_cime_inbox_consumer;
SELECT accepted AS unknown_accepted
  FROM tsrfarm.consume_cime_inbox_event(
    'maintenance_reporter', '00000000-0000-4000-8000-0000000000aff'
  ) \gset unknown_
RESET ROLE;

SELECT 1 / CASE WHEN NOT :'unknown_accepted'::boolean
  THEN 1 ELSE 0 END AS unknown_event_rejected;

DO $inbox_final_state$
DECLARE
  receipt_count integer;
  audit_count integer;
  effect_count integer;
BEGIN
  SELECT count(*) INTO receipt_count
    FROM tsrfarm.maintenance_inbox_receipts
   WHERE consumer_name = 'maintenance_reporter'
     AND event_id = '00000000-0000-4000-8000-0000000000a1';

  SELECT count(*) INTO audit_count
    FROM tsrfarm.maintenance_audit_events
   WHERE target_type = 'maintenance_outbox_event'
     AND target_id = '00000000-0000-4000-8000-0000000000a1'
     AND action = 'maintenance_inbox.received';

  SELECT count(*) INTO effect_count
    FROM pg_temp.cime_inbox_effects
   WHERE event_id = '00000000-0000-4000-8000-0000000000a1';

  IF receipt_count <> 1 OR audit_count <> 1 OR effect_count <> 1 THEN
    RAISE EXCEPTION 'Inbox atomicity/deduplication mismatch: receipts %, audits %, effects %',
      receipt_count, audit_count, effect_count;
  END IF;
END;
$inbox_final_state$;

DELETE FROM tsrfarm.maintenance_audit_events
 WHERE target_type = 'maintenance_outbox_event'
   AND target_id = '00000000-0000-4000-8000-0000000000a1'
   AND action = 'maintenance_inbox.received';
DELETE FROM tsrfarm.maintenance_inbox_receipts
 WHERE consumer_name = 'maintenance_reporter'
   AND event_id = '00000000-0000-4000-8000-0000000000a1';
DELETE FROM tsrfarm.maintenance_outbox_events
 WHERE id = '00000000-0000-4000-8000-0000000000a1';

SELECT 'cime_transactional_inbox_checks_passed' AS result;
