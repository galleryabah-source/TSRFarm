\set ON_ERROR_STOP on

DO $approval_capability_acl$
BEGIN
  IF has_table_privilege('app_cime_approval_consumer', 'tsrfarm.maintenance_approvals', 'SELECT')
     OR has_table_privilege('app_cime_approval_consumer', 'tsrfarm.maintenance_approvals', 'UPDATE')
     OR has_table_privilege('app_cime_approval_consumer', 'tsrfarm.maintenance_jobs', 'SELECT')
     OR has_table_privilege('app_cime_approval_consumer', 'tsrfarm.maintenance_outbox_events', 'INSERT')
     OR NOT has_function_privilege('app_cime_approval_consumer',
       'tsrfarm.consume_cime_maintenance_approval(uuid,uuid,text,uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('app_cime_approval_executor',
       'tsrfarm.consume_cime_maintenance_approval(uuid,uuid,text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 
       'tsrfarm.consume_cime_maintenance_approval(uuid,uuid,text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('app_runtime_ci',
       'tsrfarm.consume_cime_maintenance_approval(uuid,uuid,text,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'CIME approval consumer capability is not least-privileged';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('app_cime_approval_consumer','app_cime_approval_executor')
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole
           OR rolreplication OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'CIME approval roles have unsafe attributes';
  END IF;
END;
$approval_capability_acl$;

INSERT INTO tsrfarm.app_users(id, auth_subject, email, display_name)
VALUES (
  '00000000-0000-4000-8000-000000000090',
  'ci:cime-approval-approver',
  'cime-approval-ci@example.invalid',
  'CIME Approval CI'
);

INSERT INTO tsrfarm.maintenance_jobs(
  id, job_type, scope, status, autonomy_level, idempotency_key,
  policy_version, max_attempts, scheduled_at, available_at
) VALUES
(
  '00000000-0000-4000-8000-000000000081',
  'database_integrity', '{"actionType":"data_repair"}', 'queued',
  'approval_required', 'ci-cime-approval-valid',
  'cime-policy-v1', 3, now() - interval '3 minutes', now() - interval '3 minutes'
),
(
  '00000000-0000-4000-8000-000000000082',
  'security_audit', '{"actionType":"security_change"}', 'queued',
  'approval_required', 'ci-cime-approval-expired',
  'cime-policy-v1', 3, now() - interval '2 minutes', now() - interval '2 minutes'
),
(
  '00000000-0000-4000-8000-000000000083',
  'health_check', '{"actionType":"retention_change"}', 'queued',
  'approval_required', 'ci-cime-approval-fenced',
  'cime-policy-v1', 3, now() - interval '1 minute', now() - interval '1 minute'
);

INSERT INTO tsrfarm.maintenance_approvals(
  id, job_id, action_type, status, requested_by, decided_by,
  rationale, expires_at, decided_at
) VALUES
(
  '00000000-0000-4000-8000-000000000091',
  '00000000-0000-4000-8000-000000000081',
  'data_repair', 'approved', 'ci-requester',
  '00000000-0000-4000-8000-000000000090',
  'Approved after evidence review', now() + interval '1 hour', now()
),
(
  '00000000-0000-4000-8000-000000000092',
  '00000000-0000-4000-8000-000000000081',
  'security_change', 'approved', 'ci-requester',
  '00000000-0000-4000-8000-000000000090',
  'Approval for a different action', now() + interval '1 hour', now()
),
(
  '00000000-0000-4000-8000-000000000093',
  '00000000-0000-4000-8000-000000000082',
  'security_change', 'approved', 'ci-requester',
  '00000000-0000-4000-8000-000000000090',
  'Expired approval must fail closed', now() - interval '1 minute', now() - interval '2 minutes'
),
(
  '00000000-0000-4000-8000-000000000094',
  '00000000-0000-4000-8000-000000000083',
  'retention_change', 'approved', 'ci-requester',
  '00000000-0000-4000-8000-000000000090',
  'Approved for fenced retry test', now() + interval '1 hour', now()
);

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-approval-worker-a', 60) \gset valid_
SELECT tsrfarm.start_monitor_maintenance_job(
  :'valid_job_id'::uuid, 'ci-approval-worker-a', :'valid_lease_token'::uuid
) AS valid_started \gset
RESET ROLE;

SELECT 1 / CASE WHEN :'valid_job_id'::uuid = '00000000-0000-4000-8000-000000000081'::uuid
  AND :'valid_started'::boolean THEN 1 ELSE 0 END AS valid_job_claim_assertion;

SET ROLE app_cime_approval_consumer;
SELECT 1 / CASE WHEN NOT tsrfarm.consume_cime_maintenance_approval(
  '00000000-0000-4000-8000-000000000092',
  :'valid_job_id'::uuid, 'ci-approval-worker-a', :'valid_lease_token'::uuid,
  'data_repair'
) THEN 1 ELSE 0 END AS mismatched_approval_rejected;

SELECT 1 / CASE WHEN tsrfarm.consume_cime_maintenance_approval(
  '00000000-0000-4000-8000-000000000091',
  :'valid_job_id'::uuid, 'ci-approval-worker-a', :'valid_lease_token'::uuid,
  'data_repair'
) THEN 1 ELSE 0 END AS valid_approval_consumed;

SELECT 1 / CASE WHEN tsrfarm.consume_cime_maintenance_approval(
  '00000000-0000-4000-8000-000000000091',
  :'valid_job_id'::uuid, 'ci-approval-worker-a', :'valid_lease_token'::uuid,
  'data_repair'
) THEN 1 ELSE 0 END AS same_execution_retry_accepted;

SELECT 1 / CASE WHEN NOT tsrfarm.consume_cime_maintenance_approval(
  '00000000-0000-4000-8000-000000000091',
  :'valid_job_id'::uuid, 'different-worker', :'valid_lease_token'::uuid,
  'data_repair'
) THEN 1 ELSE 0 END AS different_worker_rejected;
RESET ROLE;

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-expired-approval-worker', 60) \gset expired_
SELECT tsrfarm.start_monitor_maintenance_job(
  :'expired_job_id'::uuid, 'ci-expired-approval-worker', :'expired_lease_token'::uuid
) AS expired_started \gset
RESET ROLE;

SELECT 1 / CASE WHEN :'expired_job_id'::uuid = '00000000-0000-4000-8000-000000000082'::uuid
  AND :'expired_started'::boolean THEN 1 ELSE 0 END AS expired_job_claim_assertion;

SET ROLE app_cime_approval_consumer;
SELECT 1 / CASE WHEN NOT tsrfarm.consume_cime_maintenance_approval(
  '00000000-0000-4000-8000-000000000093',
  :'expired_job_id'::uuid, 'ci-expired-approval-worker', :'expired_lease_token'::uuid,
  'security_change'
) THEN 1 ELSE 0 END AS expired_approval_rejected;
RESET ROLE;

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-fenced-approval-worker-a', 60) \gset fenced_first_
SELECT tsrfarm.start_monitor_maintenance_job(
  :'fenced_first_job_id'::uuid, 'ci-fenced-approval-worker-a', :'fenced_first_lease_token'::uuid
) AS fenced_first_started \gset
RESET ROLE;

SELECT 1 / CASE WHEN :'fenced_first_job_id'::uuid = '00000000-0000-4000-8000-000000000083'::uuid
  AND :'fenced_first_started'::boolean THEN 1 ELSE 0 END AS fenced_job_claim_assertion;

UPDATE tsrfarm.maintenance_jobs
   SET lease_until = now() - interval '1 second'
 WHERE id = :'fenced_first_job_id'::uuid;

SET ROLE app_cime_monitor;
SELECT * FROM tsrfarm.claim_monitor_maintenance_job('ci-fenced-approval-worker-b', 60) \gset fenced_second_
SELECT tsrfarm.start_monitor_maintenance_job(
  :'fenced_second_job_id'::uuid, 'ci-fenced-approval-worker-b', :'fenced_second_lease_token'::uuid
) AS fenced_second_started \gset
RESET ROLE;

SELECT 1 / CASE WHEN :'fenced_second_job_id'::uuid = :'fenced_first_job_id'::uuid
  AND :'fenced_second_lease_generation'::bigint = 2
  AND :'fenced_second_started'::boolean THEN 1 ELSE 0 END AS approval_lease_reclaimed;

SET ROLE app_cime_approval_consumer;
SELECT 1 / CASE WHEN NOT tsrfarm.consume_cime_maintenance_approval(
  '00000000-0000-4000-8000-000000000094',
  :'fenced_second_job_id'::uuid, 'ci-fenced-approval-worker-a', :'fenced_first_lease_token'::uuid,
  'retention_change'
) THEN 1 ELSE 0 END AS stale_worker_approval_rejected;

SELECT 1 / CASE WHEN tsrfarm.consume_cime_maintenance_approval(
  '00000000-0000-4000-8000-000000000094',
  :'fenced_second_job_id'::uuid, 'ci-fenced-approval-worker-b', :'fenced_second_lease_token'::uuid,
  'retention_change'
) THEN 1 ELSE 0 END AS current_worker_approval_consumed;
RESET ROLE;

DO $approval_consumption_final_state$
DECLARE
  valid_row tsrfarm.maintenance_approvals%ROWTYPE;
  expired_row tsrfarm.maintenance_approvals%ROWTYPE;
  fenced_row tsrfarm.maintenance_approvals%ROWTYPE;
  emitted integer;
  audited integer;
BEGIN
  SELECT * INTO valid_row FROM tsrfarm.maintenance_approvals
   WHERE id = '00000000-0000-4000-8000-000000000091';
  SELECT * INTO expired_row FROM tsrfarm.maintenance_approvals
   WHERE id = '00000000-0000-4000-8000-000000000093';
  SELECT * INTO fenced_row FROM tsrfarm.maintenance_approvals
   WHERE id = '00000000-0000-4000-8000-000000000094';

  IF valid_row.consumed_at IS NULL
     OR valid_row.consumed_by_job_id <> valid_row.job_id
     OR valid_row.consumed_by_worker_id <> 'ci-approval-worker-a'
     OR valid_row.consumed_by_lease_generation <> 1 THEN
    RAISE EXCEPTION 'Valid approval consumption binding is incorrect';
  END IF;
  IF expired_row.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Expired approval was consumed';
  END IF;
  IF fenced_row.consumed_at IS NULL
     OR fenced_row.consumed_by_worker_id <> 'ci-fenced-approval-worker-b'
     OR fenced_row.consumed_by_lease_generation <> 2 THEN
    RAISE EXCEPTION 'Approval was not bound to the current fenced worker generation';
  END IF;

  SELECT count(*) INTO emitted
    FROM tsrfarm.maintenance_outbox_events
   WHERE aggregate_type = 'maintenance_approval'
     AND aggregate_id IN (
       '00000000-0000-4000-8000-000000000091',
       '00000000-0000-4000-8000-000000000092',
       '00000000-0000-4000-8000-000000000093',
       '00000000-0000-4000-8000-000000000094'
     )
     AND event_type = 'maintenance.approval.consumed';

  SELECT count(*) INTO audited
    FROM tsrfarm.maintenance_audit_events
   WHERE target_type = 'maintenance_approval'
     AND target_id IN (
       '00000000-0000-4000-8000-000000000091',
       '00000000-0000-4000-8000-000000000094'
     )
     AND action = 'maintenance_approval.consumed';

  IF emitted <> 2 OR audited <> 2 THEN
    RAISE EXCEPTION 'Approval consumption must emit exactly one audit/outbox per approval';
  END IF;
END;
$approval_consumption_final_state$;

DELETE FROM tsrfarm.maintenance_audit_events
 WHERE target_type IN ('maintenance_job','maintenance_approval')
   AND (
     target_id IN (
       '00000000-0000-4000-8000-000000000081',
       '00000000-0000-4000-8000-000000000082',
       '00000000-0000-4000-8000-000000000083',
       '00000000-0000-4000-8000-000000000091',
       '00000000-0000-4000-8000-000000000094'
     )
   );
DELETE FROM tsrfarm.maintenance_outbox_events
 WHERE aggregate_id IN (
   '00000000-0000-4000-8000-000000000081',
   '00000000-0000-4000-8000-000000000082',
   '00000000-0000-4000-8000-000000000083',
   '00000000-0000-4000-8000-000000000091',
   '00000000-0000-4000-8000-000000000092',
   '00000000-0000-4000-8000-000000000093',
   '00000000-0000-4000-8000-000000000094'
 );
DELETE FROM tsrfarm.maintenance_approvals
 WHERE id IN (
   '00000000-0000-4000-8000-000000000091',
   '00000000-0000-4000-8000-000000000092',
   '00000000-0000-4000-8000-000000000093',
   '00000000-0000-4000-8000-000000000094'
 );
DELETE FROM tsrfarm.maintenance_jobs
 WHERE id IN (
   '00000000-0000-4000-8000-000000000081',
   '00000000-0000-4000-8000-000000000082',
   '00000000-0000-4000-8000-000000000083'
 );
DELETE FROM tsrfarm.app_users
 WHERE id = '00000000-0000-4000-8000-000000000090';

SELECT 'cime_single_use_approval_consumption_checks_passed' AS result;
