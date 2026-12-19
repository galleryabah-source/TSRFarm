\set ON_ERROR_STOP on

DO $cime_control_acl$
BEGIN
  IF has_table_privilege('app_cime_control', 'tsrfarm.maintenance_jobs', 'SELECT')
     OR has_table_privilege('app_cime_control', 'tsrfarm.maintenance_jobs', 'UPDATE')
     OR has_table_privilege('app_cime_control', 'tsrfarm.maintenance_outbox_events', 'INSERT')
     OR NOT has_function_privilege('app_cime_control',
       'tsrfarm.request_cime_maintenance_job_cancellation(uuid,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('app_cime_monitor',
       'tsrfarm.finish_monitor_maintenance_job_cancellation(uuid,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'CIME cancellation capabilities are not least-privileged';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('app_cime_control','app_cime_control_executor')
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole
           OR rolreplication OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'CIME control roles have unsafe attributes';
  END IF;
END;
$cime_control_acl$;

INSERT INTO tsrfarm.maintenance_jobs(
  id, job_type, scope, status, autonomy_level, idempotency_key,
  policy_version, max_attempts, scheduled_at, available_at
) VALUES
(
  '00000000-0000-4000-8000-000000000071',
  'health_check', '{"probe":"queued-cancellation"}', 'queued',
  'automatic', 'ci-cime-cancel-queued',
  'cime-policy-v1', 3, now() - interval '3 minutes', now() - interval '3 minutes'
),
(
  '00000000-0000-4000-8000-000000000072',
  'database_integrity', '{"probe":"active-cancellation"}', 'queued',
  'automatic', 'ci-cime-cancel-active',
  'cime-policy-v1', 3, now() - interval '2 minutes', now() - interval '2 minutes'
),
(
  '00000000-0000-4000-8000-000000000073',
  'security_audit', '{"probe":"expired-cancellation"}', 'queued',
  'automatic', 'ci-cime-cancel-expired',
  'cime-policy-v1', 3, now() - interval '1 minute', now() - interval '1 minute'
);

SET ROLE app_cime_control;
SELECT tsrfarm.request_cime_maintenance_job_cancellation(
  '00000000-0000-4000-8000-000000000071',
  'ci-operator',
  'Queued job is no longer required'
) AS queued_cancel_status \gset
RESET ROLE;

SELECT 1 / CASE WHEN :'queued_cancel_status' = 'cancelled'
  AND (SELECT status FROM tsrfarm.maintenance_jobs
       WHERE id = '00000000-0000-4000-8000-000000000071') = 'cancelled'
  THEN 1 ELSE 0 END AS queued_cancellation_assertion;

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-active-cancel-worker', 60) \gset active_
SELECT tsrfarm.start_monitor_maintenance_job(
  :'active_job_id'::uuid, 'ci-active-cancel-worker', :'active_lease_token'::uuid
) AS active_started \gset
RESET ROLE;

SELECT 1 / CASE WHEN :'active_job_id'::uuid = '00000000-0000-4000-8000-000000000072'::uuid
  AND :'active_started'::boolean THEN 1 ELSE 0 END AS active_claim_assertion;

SET ROLE app_cime_control;
SELECT tsrfarm.request_cime_maintenance_job_cancellation(
  :'active_job_id'::uuid,
  'ci-operator',
  'Stop the active worker cooperatively'
) AS active_cancel_status \gset
RESET ROLE;

SELECT 1 / CASE WHEN :'active_cancel_status' = 'cancellation_requested'
  THEN 1 ELSE 0 END AS active_request_assertion;

SET ROLE app_cime_monitor;
SELECT 1 / CASE WHEN NOT tsrfarm.heartbeat_monitor_maintenance_job(
  :'active_job_id'::uuid, 'ci-active-cancel-worker', :'active_lease_token'::uuid, 60
) THEN 1 ELSE 0 END AS cancelled_heartbeat_rejected;
SELECT 1 / CASE WHEN NOT tsrfarm.complete_monitor_maintenance_job(
  :'active_job_id'::uuid, 'ci-active-cancel-worker', :'active_lease_token'::uuid,
  '{"shouldNotComplete":true}'::jsonb
) THEN 1 ELSE 0 END AS cancelled_completion_rejected;
SELECT 1 / CASE WHEN tsrfarm.fail_monitor_maintenance_job(
  :'active_job_id'::uuid, 'ci-active-cancel-worker', :'active_lease_token'::uuid,
  'CANCELLED_WORKER_PROBE', 'Cancellation must take precedence over failure', false
) IS NULL THEN 1 ELSE 0 END AS cancelled_failure_rejected;
SELECT 1 / CASE WHEN tsrfarm.finish_monitor_maintenance_job_cancellation(
  :'active_job_id'::uuid, 'ci-active-cancel-worker', :'active_lease_token'::uuid
) THEN 1 ELSE 0 END AS cooperative_cancel_acknowledged;
RESET ROLE;

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-expired-cancel-worker', 60) \gset expired_
SELECT tsrfarm.start_monitor_maintenance_job(
  :'expired_job_id'::uuid, 'ci-expired-cancel-worker', :'expired_lease_token'::uuid
) AS expired_started \gset
RESET ROLE;

SELECT 1 / CASE WHEN :'expired_job_id'::uuid = '00000000-0000-4000-8000-000000000073'::uuid
  AND :'expired_started'::boolean THEN 1 ELSE 0 END AS expired_claim_assertion;

SET ROLE app_cime_control;
SELECT tsrfarm.request_cime_maintenance_job_cancellation(
  :'expired_job_id'::uuid,
  'ci-operator',
  'Worker lease expired after cancellation request'
) AS expired_cancel_status \gset
RESET ROLE;

UPDATE tsrfarm.maintenance_jobs
   SET lease_until = now() - interval '1 second'
 WHERE id = :'expired_job_id'::uuid;

SET ROLE app_cime_monitor;
SELECT count(*) AS post_cancel_claim_count
  FROM tsrfarm.claim_monitor_maintenance_job('ci-post-cancel-worker', 60) \gset
RESET ROLE;

SELECT 1 / CASE WHEN :'post_cancel_claim_count'::integer = 0
  AND (SELECT status FROM tsrfarm.maintenance_jobs
       WHERE id = :'expired_job_id'::uuid) = 'cancelled'
  THEN 1 ELSE 0 END AS expired_cancellation_not_reclaimed;

DO $cime_cancellation_final_state$
DECLARE
  queued_row tsrfarm.maintenance_jobs%ROWTYPE;
  active_row tsrfarm.maintenance_jobs%ROWTYPE;
  expired_row tsrfarm.maintenance_jobs%ROWTYPE;
  cancellation_events integer;
BEGIN
  SELECT * INTO queued_row FROM tsrfarm.maintenance_jobs
   WHERE id = '00000000-0000-4000-8000-000000000071';
  SELECT * INTO active_row FROM tsrfarm.maintenance_jobs
   WHERE id = '00000000-0000-4000-8000-000000000072';
  SELECT * INTO expired_row FROM tsrfarm.maintenance_jobs
   WHERE id = '00000000-0000-4000-8000-000000000073';

  IF queued_row.status <> 'cancelled' OR queued_row.cancel_requested_at IS NULL
     OR queued_row.completed_at IS NULL THEN
    RAISE EXCEPTION 'Queued cancellation did not complete immediately';
  END IF;
  IF active_row.status <> 'cancelled' OR active_row.cancel_requested_at IS NULL
     OR active_row.lease_owner IS NOT NULL OR active_row.lease_token IS NOT NULL
     OR active_row.lease_until IS NOT NULL THEN
    RAISE EXCEPTION 'Active cooperative cancellation did not clear its lease';
  END IF;
  IF expired_row.status <> 'cancelled' OR expired_row.cancel_requested_at IS NULL
     OR expired_row.lease_owner IS NOT NULL OR expired_row.lease_token IS NOT NULL THEN
    RAISE EXCEPTION 'Expired cancellation was not finalized before worker reclaim';
  END IF;

  SELECT count(*) INTO cancellation_events
    FROM tsrfarm.maintenance_outbox_events
   WHERE aggregate_id IN (
     '00000000-0000-4000-8000-000000000071',
     '00000000-0000-4000-8000-000000000072',
     '00000000-0000-4000-8000-000000000073'
   )
     AND event_type IN (
       'maintenance.job.cancelled',
       'maintenance.job.cancellation_requested'
     );

  IF cancellation_events <> 5 THEN
    RAISE EXCEPTION 'Expected five cancellation lifecycle outbox events, found %',
      cancellation_events;
  END IF;
END;
$cime_cancellation_final_state$;

DELETE FROM tsrfarm.maintenance_audit_events
 WHERE target_type = 'maintenance_job'
   AND target_id IN (
     '00000000-0000-4000-8000-000000000071',
     '00000000-0000-4000-8000-000000000072',
     '00000000-0000-4000-8000-000000000073'
   );
DELETE FROM tsrfarm.maintenance_outbox_events
 WHERE aggregate_id IN (
   '00000000-0000-4000-8000-000000000071',
   '00000000-0000-4000-8000-000000000072',
   '00000000-0000-4000-8000-000000000073'
 );
DELETE FROM tsrfarm.maintenance_jobs
 WHERE id IN (
   '00000000-0000-4000-8000-000000000071',
   '00000000-0000-4000-8000-000000000072',
   '00000000-0000-4000-8000-000000000073'
 );

SELECT 'cime_cooperative_cancellation_checks_passed' AS result;
