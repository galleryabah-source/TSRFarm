\\set ON_ERROR_STOP on

DO $cime_contract$
DECLARE
  required_columns text[] := ARRAY[
    'lease_owner','lease_token','lease_generation','lease_heartbeat_at',
    'available_at','input_hash','last_error_code','last_error_summary',
    'cancel_requested_at','replay_of_job_id'
  ];
  missing text[];
  column_name text;
BEGIN
  SELECT array_agg(required_name)
    INTO missing
  FROM unnest(required_columns) AS required_name
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns c
    WHERE c.table_schema = 'tsrfarm'
      AND c.table_name = 'maintenance_jobs'
      AND c.column_name = required_name
  );

  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'CIME durable job columns missing: %', missing;
  END IF;

  IF to_regclass('tsrfarm.maintenance_outbox_events') IS NULL THEN
    RAISE EXCEPTION 'Transactional maintenance outbox table is missing';
  END IF;

  IF has_table_privilege('app_runtime', 'tsrfarm.maintenance_jobs', 'SELECT')
     OR has_table_privilege('app_runtime', 'tsrfarm.maintenance_jobs', 'INSERT')
     OR has_table_privilege('app_runtime', 'tsrfarm.maintenance_jobs', 'UPDATE')
     OR has_table_privilege('app_runtime', 'tsrfarm.maintenance_outbox_events', 'SELECT')
     OR has_table_privilege('app_runtime', 'tsrfarm.maintenance_outbox_events', 'INSERT')
     OR has_table_privilege('app_runtime', 'tsrfarm.maintenance_outbox_events', 'UPDATE') THEN
    RAISE EXCEPTION 'app_runtime must not access CIME control-plane tables';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'tsrfarm' AND indexname = 'idx_maintenance_jobs_claimable'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'tsrfarm' AND indexname = 'idx_maintenance_jobs_expired_lease'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'tsrfarm' AND indexname = 'idx_maintenance_outbox_claimable'
  ) THEN
    RAISE EXCEPTION 'CIME claim/lease indexes are incomplete';
  END IF;

  -- No worker identity is provisioned or granted by this schema-only phase.
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname LIKE 'app_cime_%'
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole)
  ) THEN
    RAISE EXCEPTION 'Unexpected privileged or login-capable CIME role exists';
  END IF;
END;
$cime_contract$;

-- The database must reject a leased job without a complete fencing tuple.
DO $cime_lease_constraint$
BEGIN
  BEGIN
    INSERT INTO tsrfarm.maintenance_jobs(
      job_type, scope, status, idempotency_key, policy_version
    ) VALUES (
      'health_check', '{}'::jsonb, 'leased',
      'ci-invalid-lease-contract', 'cime-v1'
    );
    RAISE EXCEPTION 'CIME accepted a leased job without lease owner/token/expiry';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;
END;
$cime_lease_constraint$;

-- The outbox rejects payloads that are not JSON objects and unbounded content.
DO $cime_outbox_constraint$
BEGIN
  BEGIN
    INSERT INTO tsrfarm.maintenance_outbox_events(
      event_type, aggregate_type, aggregate_id, idempotency_key, payload
    ) VALUES (
      'maintenance.job.changed', 'maintenance_job',
      '00000000-0000-4000-8000-000000000001',
      'ci-invalid-outbox-payload', '[]'::jsonb
    );
    RAISE EXCEPTION 'CIME outbox accepted a non-object payload';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;
END;
$cime_outbox_constraint$;

SELECT 'cime_durable_execution_schema_checks_passed' AS result;
