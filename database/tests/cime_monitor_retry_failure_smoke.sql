\set ON_ERROR_STOP on

INSERT INTO tsrfarm.maintenance_jobs(
  id, job_type, scope, status, autonomy_level, idempotency_key,
  policy_version, max_attempts, scheduled_at, available_at
) VALUES
(
  '00000000-0000-4000-8000-000000000061',
  'health_check', '{"probe":"transient-retry-exhaustion"}', 'queued',
  'automatic', 'ci-cime-monitor-retry-exhaustion',
  'cime-policy-v1', 2, now() - interval '2 minutes', now() - interval '2 minutes'
),
(
  '00000000-0000-4000-8000-000000000062',
  'database_integrity', '{"probe":"permanent-failure"}', 'queued',
  'automatic', 'ci-cime-monitor-permanent-failure',
  'cime-policy-v1', 4, now() + interval '1 day', now() + interval '1 day'
);

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-retry-worker-a', 60) \gset retry_first_
SELECT tsrfarm.start_monitor_maintenance_job(
  :'retry_first_job_id'::uuid, 'ci-retry-worker-a', :'retry_first_lease_token'::uuid
) AS retry_first_started \gset
SELECT tsrfarm.fail_monitor_maintenance_job(
  :'retry_first_job_id'::uuid, 'ci-retry-worker-a', :'retry_first_lease_token'::uuid,
  'TRANSIENT_DB_TIMEOUT', 'Injected transient failure on attempt one', true
) AS retry_first_status \gset
RESET ROLE;

SELECT 1 / CASE WHEN (
  :'retry_first_job_id'::uuid = '00000000-0000-4000-8000-000000000061'::uuid
  AND :'retry_first_started'::boolean
  AND :'retry_first_status' = 'queued'
) THEN 1 ELSE 0 END AS transient_retry_scheduled;

UPDATE tsrfarm.maintenance_jobs
   SET available_at = now() - interval '1 second'
 WHERE id = '00000000-0000-4000-8000-000000000061';

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-retry-worker-b', 60) \gset retry_second_
SELECT tsrfarm.start_monitor_maintenance_job(
  :'retry_second_job_id'::uuid, 'ci-retry-worker-b', :'retry_second_lease_token'::uuid
) AS retry_second_started \gset
SELECT tsrfarm.fail_monitor_maintenance_job(
  :'retry_second_job_id'::uuid, 'ci-retry-worker-b', :'retry_second_lease_token'::uuid,
  'TRANSIENT_DB_TIMEOUT', 'Injected transient failure at retry exhaustion', true
) AS retry_second_status \gset
RESET ROLE;

SELECT 1 / CASE WHEN (
  :'retry_second_job_id'::uuid = :'retry_first_job_id'::uuid
  AND :'retry_second_lease_token'::uuid <> :'retry_first_lease_token'::uuid
  AND :'retry_second_lease_generation'::bigint = 2
  AND :'retry_second_attempt'::integer = 2
  AND :'retry_second_started'::boolean
  AND :'retry_second_status' = 'dead_letter'
) THEN 1 ELSE 0 END AS retry_exhaustion_assertion;

UPDATE tsrfarm.maintenance_jobs
   SET scheduled_at = now() - interval '1 second',
       available_at = now() - interval '1 second'
 WHERE id = '00000000-0000-4000-8000-000000000062';

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-permanent-worker', 60) \gset permanent_
SELECT tsrfarm.start_monitor_maintenance_job(
  :'permanent_job_id'::uuid, 'ci-permanent-worker', :'permanent_lease_token'::uuid
) AS permanent_started \gset
SELECT tsrfarm.fail_monitor_maintenance_job(
  :'permanent_job_id'::uuid, 'ci-permanent-worker', :'permanent_lease_token'::uuid,
  'PERMANENT_POLICY_REJECTION', 'Injected permanent policy failure', false
) AS permanent_status \gset
RESET ROLE;

SELECT 1 / CASE WHEN (
  :'permanent_job_id'::uuid = '00000000-0000-4000-8000-000000000062'::uuid
  AND :'permanent_started'::boolean
  AND :'permanent_status' = 'failed'
) THEN 1 ELSE 0 END AS permanent_failure_assertion;

DO $monitor_retry_final_state$
DECLARE
  retry_row tsrfarm.maintenance_jobs%ROWTYPE;
  permanent_row tsrfarm.maintenance_jobs%ROWTYPE;
  terminal_events integer;
  retry_audits integer;
BEGIN
  SELECT * INTO retry_row FROM tsrfarm.maintenance_jobs
   WHERE id = '00000000-0000-4000-8000-000000000061';
  SELECT * INTO permanent_row FROM tsrfarm.maintenance_jobs
   WHERE id = '00000000-0000-4000-8000-000000000062';

  IF retry_row.status <> 'dead_letter'
     OR retry_row.attempt <> 2
     OR retry_row.last_error_code <> 'TRANSIENT_DB_TIMEOUT'
     OR retry_row.lease_owner IS NOT NULL
     OR retry_row.lease_token IS NOT NULL
     OR retry_row.lease_until IS NOT NULL
     OR retry_row.completed_at IS NULL THEN
    RAISE EXCEPTION 'Transient retry exhaustion did not produce a clean dead-letter state';
  END IF;

  IF permanent_row.status <> 'failed'
     OR permanent_row.attempt <> 1
     OR permanent_row.last_error_code <> 'PERMANENT_POLICY_REJECTION'
     OR permanent_row.completed_at IS NULL THEN
    RAISE EXCEPTION 'Permanent failure did not become terminal failed state';
  END IF;

  SELECT count(*) INTO terminal_events
    FROM tsrfarm.maintenance_outbox_events
   WHERE aggregate_id IN (
     '00000000-0000-4000-8000-000000000061',
     '00000000-0000-4000-8000-000000000062'
   )
     AND event_type IN ('maintenance.job.dead_letter','maintenance.job.failed');

  SELECT count(*) INTO retry_audits
    FROM tsrfarm.maintenance_audit_events
   WHERE target_type = 'maintenance_job'
     AND target_id IN (
       '00000000-0000-4000-8000-000000000061',
       '00000000-0000-4000-8000-000000000062'
     )
     AND action IN ('maintenance_job.queued','maintenance_job.dead_letter','maintenance_job.failed');

  IF terminal_events <> 2 OR retry_audits <> 4 THEN
    RAISE EXCEPTION 'Terminal failure audit/outbox counts are incorrect (events %, audits %)',
      terminal_events, retry_audits;
  END IF;
END;
$monitor_retry_final_state$;

DELETE FROM tsrfarm.maintenance_audit_events
 WHERE target_type = 'maintenance_job'
   AND target_id IN (
     '00000000-0000-4000-8000-000000000061',
     '00000000-0000-4000-8000-000000000062'
   );
DELETE FROM tsrfarm.maintenance_outbox_events
 WHERE aggregate_id IN (
   '00000000-0000-4000-8000-000000000061',
   '00000000-0000-4000-8000-000000000062'
 );
DELETE FROM tsrfarm.maintenance_jobs
 WHERE id IN (
   '00000000-0000-4000-8000-000000000061',
   '00000000-0000-4000-8000-000000000062'
 );

SELECT 'cime_monitor_retry_failure_matrix_passed' AS result;
