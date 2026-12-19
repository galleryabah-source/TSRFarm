\set ON_ERROR_STOP on

DO $scheduler_capability_acl$
BEGIN
  IF has_table_privilege('app_cime_scheduler', 'tsrfarm.maintenance_jobs', 'SELECT')
     OR has_table_privilege('app_cime_scheduler', 'tsrfarm.maintenance_jobs', 'INSERT')
     OR has_table_privilege('app_cime_scheduler', 'tsrfarm.maintenance_jobs', 'UPDATE')
     OR has_table_privilege('app_cime_scheduler', 'tsrfarm.maintenance_outbox_events', 'SELECT')
     OR has_table_privilege('app_cime_scheduler', 'tsrfarm.maintenance_outbox_events', 'INSERT')
     OR has_table_privilege('app_cime_scheduler', 'tsrfarm.maintenance_outbox_events', 'UPDATE') THEN
    RAISE EXCEPTION 'Scheduler has direct table privileges';
  END IF;
  IF NOT has_function_privilege('app_cime_scheduler',
       'tsrfarm.enqueue_cime_maintenance_job(text,jsonb,text,text,text,text,timestamp with time zone,integer,text)',
       'EXECUTE') THEN
    RAISE EXCEPTION 'Scheduler enqueue function capability is missing';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('app_cime_scheduler','app_cime_scheduler_executor')
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole
           OR rolreplication OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'Scheduler roles have unsafe attributes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE roleid IN (SELECT oid FROM pg_roles
      WHERE rolname IN ('app_cime_scheduler','app_cime_scheduler_executor'))
       OR member IN (SELECT oid FROM pg_roles
      WHERE rolname IN ('app_cime_scheduler','app_cime_scheduler_executor'))
  ) THEN
    RAISE EXCEPTION 'Scheduler roles must not participate in role inheritance';
  END IF;
END;
$scheduler_capability_acl$;

SET ROLE app_cime_scheduler;
SELECT * FROM tsrfarm.enqueue_cime_maintenance_job(
  'health_check', '{"probe":"scheduler-ci","target":"database"}',
  'ci-cime-scheduler-idempotency-001',
  repeat('a', 64), 'cime-policy-v1', 'automatic', NULL, 5, 'ci-cime-scheduler'
) \gset first_

SELECT * FROM tsrfarm.enqueue_cime_maintenance_job(
  'health_check', '{"probe":"scheduler-ci","target":"database"}',
  'ci-cime-scheduler-idempotency-001',
  repeat('a', 64), 'cime-policy-v1', 'automatic', NULL, 5, 'ci-cime-scheduler'
) \gset replay_

RESET ROLE;

SELECT (
  :'first_created'::boolean = true
  AND :'replay_created'::boolean = false
  AND :'first_job_id'::uuid = :'replay_job_id'::uuid
) AS idempotent_enqueue_ok \gset
\if :idempotent_enqueue_ok
\else
  \echo 'Scheduler idempotent enqueue assertion failed'
  \quit 1
\endif

SET ROLE app_cime_scheduler;
DO $conflicting_key$
BEGIN
  BEGIN
    PERFORM * FROM tsrfarm.enqueue_cime_maintenance_job(
      'health_check', '{"probe":"scheduler-ci","target":"different"}',
      'ci-cime-scheduler-idempotency-001',
      repeat('b', 64), 'cime-policy-v1', 'automatic', NULL, 5, 'ci-cime-scheduler'
    );
    RAISE EXCEPTION 'Expected idempotency-key conflict was not raised';
  EXCEPTION
    WHEN unique_violation THEN NULL;
  END;

  BEGIN
    PERFORM * FROM tsrfarm.enqueue_cime_maintenance_job(
      'health_check', '{"password":"must-not-be-accepted"}',
      'ci-cime-scheduler-credential-probe',
      repeat('c', 64), 'cime-policy-v1', 'automatic', NULL, 5, 'ci-cime-scheduler'
    );
    RAISE EXCEPTION 'Credential-like scope field was accepted';
  EXCEPTION
    WHEN invalid_parameter_value THEN NULL;
  END;
END;
$conflicting_key$;
RESET ROLE;

DO $scheduler_persistence$
DECLARE
  job_count integer;
  outbox_count integer;
  audit_count integer;
  job_row tsrfarm.maintenance_jobs%ROWTYPE;
BEGIN
  SELECT count(*) INTO job_count
    FROM tsrfarm.maintenance_jobs
   WHERE idempotency_key = 'ci-cime-scheduler-idempotency-001';
  SELECT * INTO job_row
    FROM tsrfarm.maintenance_jobs
   WHERE idempotency_key = 'ci-cime-scheduler-idempotency-001';

  SELECT count(*) INTO outbox_count
    FROM tsrfarm.maintenance_outbox_events
   WHERE idempotency_key = 'maintenance.job.queued:' || job_row.id::text;
  SELECT count(*) INTO audit_count
    FROM tsrfarm.maintenance_audit_events
   WHERE target_type = 'maintenance_job'
     AND target_id = job_row.id::text
     AND action = 'maintenance_job.queued';

  IF job_count <> 1 OR job_row.status <> 'queued'
     OR job_row.input_hash <> repeat('a', 64) THEN
    RAISE EXCEPTION 'Scheduler job persistence/idempotency state is incorrect';
  END IF;
  IF outbox_count <> 1 OR audit_count <> 1 THEN
    RAISE EXCEPTION 'Scheduler enqueue must atomically emit exactly one audit and outbox event';
  END IF;
END;
$scheduler_persistence$;

DELETE FROM tsrfarm.maintenance_audit_events
 WHERE target_type = 'maintenance_job'
   AND target_id = (
     SELECT id::text FROM tsrfarm.maintenance_jobs
     WHERE idempotency_key = 'ci-cime-scheduler-idempotency-001'
   );
DELETE FROM tsrfarm.maintenance_outbox_events
 WHERE idempotency_key = (
   SELECT 'maintenance.job.queued:' || id::text
   FROM tsrfarm.maintenance_jobs
   WHERE idempotency_key = 'ci-cime-scheduler-idempotency-001'
 );
DELETE FROM tsrfarm.maintenance_jobs
 WHERE idempotency_key = 'ci-cime-scheduler-idempotency-001';

SELECT 'cime_scheduler_enqueue_checks_passed' AS result;
