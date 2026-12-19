\set ON_ERROR_STOP on

DO $cime_capability_acl$
BEGIN
  IF has_table_privilege('app_cime_monitor', 'tsrfarm.maintenance_jobs', 'SELECT')
     OR has_table_privilege('app_cime_monitor', 'tsrfarm.maintenance_jobs', 'UPDATE')
     OR has_table_privilege('app_cime_monitor', 'tsrfarm.maintenance_outbox_events', 'SELECT')
     OR has_table_privilege('app_cime_monitor', 'tsrfarm.maintenance_outbox_events', 'INSERT') THEN
    RAISE EXCEPTION 'Monitor worker has direct table privileges';
  END IF;
  IF NOT has_function_privilege('app_cime_monitor',
       'tsrfarm.claim_monitor_maintenance_job(text,integer)', 'EXECUTE')
     OR NOT has_function_privilege('app_cime_monitor',
       'tsrfarm.complete_monitor_maintenance_job(uuid,text,uuid,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Monitor worker is missing narrow execution capabilities';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('app_cime_monitor','app_cime_monitor_executor')
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole)
  ) THEN
    RAISE EXCEPTION 'CIME monitor capability identities have unsafe attributes';
  END IF;
END;
$cime_capability_acl$;

INSERT INTO tsrfarm.maintenance_jobs(
  id, job_type, scope, status, autonomy_level, idempotency_key,
  policy_version, attempt, max_attempts, scheduled_at, available_at, correlation_id
) VALUES (
  '00000000-0000-4000-8000-000000000024',
  'health_check', '{"probe":"lease-fencing"}'::jsonb, 'queued',
  'automatic', 'ci-cime-lease-fencing-probe', 'cime-v1',
  0, 4, now() - interval '1 minute', now() - interval '1 minute',
  'ci-cime-lease-fencing'
);

INSERT INTO tsrfarm.maintenance_jobs(
  id, job_type, scope, status, autonomy_level, idempotency_key,
  policy_version, attempt, max_attempts, scheduled_at, available_at
) VALUES (
  '00000000-0000-4000-8000-000000000025',
  'knowledge_ingestion', '{}'::jsonb, 'queued',
  'controlled', 'ci-cime-monitor-deny-knowledge', 'cime-v1',
  0, 4, now() - interval '1 minute', now() - interval '1 minute'
);

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-monitor-worker-a', 60) \gset first_
SELECT tsrfarm.start_monitor_maintenance_job(
  :'first_job_id'::uuid, 'ci-monitor-worker-a', :'first_lease_token'::uuid
) AS first_started \gset
RESET ROLE;

SELECT 1 / CASE WHEN (
  :'first_job_id'::uuid = '00000000-0000-4000-8000-000000000024'::uuid
  AND :'first_started'::boolean
) THEN 1 ELSE 0 END AS first_claim_assertion;

UPDATE tsrfarm.maintenance_jobs
   SET lease_until = now() - interval '1 second'
 WHERE id = :'first_job_id'::uuid;

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-monitor-worker-b', 60) \gset second_
SELECT tsrfarm.heartbeat_monitor_maintenance_job(
  :'first_job_id'::uuid, 'ci-monitor-worker-a', :'first_lease_token'::uuid, 60
) AS stale_heartbeat \gset
SELECT tsrfarm.complete_monitor_maintenance_job(
  :'first_job_id'::uuid, 'ci-monitor-worker-a', :'first_lease_token'::uuid,
  '{"stale":true}'::jsonb
) AS stale_completion \gset
SELECT tsrfarm.start_monitor_maintenance_job(
  :'second_job_id'::uuid, 'ci-monitor-worker-b', :'second_lease_token'::uuid
) AS second_started \gset
SELECT tsrfarm.heartbeat_monitor_maintenance_job(
  :'second_job_id'::uuid, 'ci-monitor-worker-b', :'second_lease_token'::uuid, 60
) AS current_heartbeat \gset
SELECT tsrfarm.complete_monitor_maintenance_job(
  :'second_job_id'::uuid, 'ci-monitor-worker-b', :'second_lease_token'::uuid,
  '{"probe":"completed","version":1}'::jsonb
) AS current_completion \gset
RESET ROLE;

SELECT 1 / CASE WHEN (
  :'first_lease_token'::uuid <> :'second_lease_token'::uuid
  AND :'second_lease_generation'::bigint = 2
  AND :'stale_heartbeat'::boolean = false
  AND :'stale_completion'::boolean = false
  AND :'second_started'::boolean = true
  AND :'current_heartbeat'::boolean = true
  AND :'current_completion'::boolean = true
) THEN 1 ELSE 0 END AS fencing_assertion;

DO $cime_final_state$
DECLARE
  job_row tsrfarm.maintenance_jobs%ROWTYPE;
  outbox_count integer;
BEGIN
  SELECT * INTO job_row FROM tsrfarm.maintenance_jobs
   WHERE id = '00000000-0000-4000-8000-000000000024';
  IF job_row.status <> 'succeeded' OR job_row.attempt <> 2
     OR job_row.lease_generation <> 2 OR job_row.lease_owner IS NOT NULL
     OR job_row.lease_token IS NOT NULL OR job_row.lease_until IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected final CIME job state: %', row_to_json(job_row);
  END IF;
  SELECT count(*) INTO outbox_count FROM tsrfarm.maintenance_outbox_events
   WHERE aggregate_id = job_row.id AND event_type = 'maintenance.job.succeeded';
  IF outbox_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one transactional success outbox event, got %', outbox_count;
  END IF;
  IF (SELECT status FROM tsrfarm.maintenance_jobs
       WHERE id = '00000000-0000-4000-8000-000000000025') <> 'queued' THEN
    RAISE EXCEPTION 'Monitor worker claimed a job outside its capability allowlist';
  END IF;
END;
$cime_final_state$;

BEGIN;
UPDATE tsrfarm.maintenance_jobs SET result_metadata = '{"rollback_probe":true}'::jsonb
 WHERE id = '00000000-0000-4000-8000-000000000024';
INSERT INTO tsrfarm.maintenance_outbox_events(
  event_type, aggregate_type, aggregate_id, idempotency_key, payload
) VALUES (
  'maintenance.job.rollback_probe', 'maintenance_job',
  '00000000-0000-4000-8000-000000000024',
  'ci-cime-outbox-rollback-probe', '{"probe":true}'::jsonb
);
ROLLBACK;

DO $cime_rollback_assertion$
BEGIN
  IF (SELECT result_metadata ? 'rollback_probe'
        FROM tsrfarm.maintenance_jobs
       WHERE id = '00000000-0000-4000-8000-000000000024')
     OR EXISTS (
       SELECT 1 FROM tsrfarm.maintenance_outbox_events
       WHERE idempotency_key = 'ci-cime-outbox-rollback-probe'
     ) THEN
    RAISE EXCEPTION 'CIME state/outbox rollback was not atomic';
  END IF;
END;
$cime_rollback_assertion$;

DELETE FROM tsrfarm.maintenance_audit_events
 WHERE target_type = 'maintenance_job'
   AND target_id IN (
     '00000000-0000-4000-8000-000000000024',
     '00000000-0000-4000-8000-000000000025'
   );
DELETE FROM tsrfarm.maintenance_outbox_events
 WHERE aggregate_id IN (
   '00000000-0000-4000-8000-000000000024',
   '00000000-0000-4000-8000-000000000025'
 )
 OR idempotency_key = 'ci-cime-outbox-rollback-probe';
DELETE FROM tsrfarm.maintenance_jobs
 WHERE id IN (
   '00000000-0000-4000-8000-000000000024',
   '00000000-0000-4000-8000-000000000025'
 );

SELECT 'cime_monitor_lease_protocol_checks_passed' AS result;
