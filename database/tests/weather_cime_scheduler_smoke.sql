\set ON_ERROR_STOP on
BEGIN;

DO $weather_queue_acl$
BEGIN
  IF has_table_privilege('app_runtime','tsrfarm.weather_ingestion_queue','SELECT')
     OR has_table_privilege('app_runtime','tsrfarm.weather_ingestion_queue','INSERT')
     OR has_table_privilege('cime_monitor_worker','tsrfarm.weather_ingestion_queue','SELECT')
     OR has_table_privilege('cime_monitor_worker','tsrfarm.weather_ingestion_queue','UPDATE') THEN
    RAISE EXCEPTION 'Weather scheduler queue must not expose direct table access';
  END IF;
  IF has_table_privilege('weather_ingestion_runtime','tsrfarm.weather_ingestion_queue','SELECT')
     OR has_table_privilege('weather_ingestion_runtime','tsrfarm.farms','SELECT')
     OR NOT has_table_privilege('weather_ingestion_runtime','tsrfarm.weather_locations','SELECT')
     OR NOT has_table_privilege('weather_ingestion_runtime','tsrfarm.weather_observation_snapshots','INSERT')
     OR NOT has_table_privilege('weather_ingestion_runtime','tsrfarm.weather_provider_status','UPDATE') THEN
    RAISE EXCEPTION 'Weather runtime worker privileges are not least-privilege';
  END IF;
  IF NOT has_function_privilege('app_runtime',
      'tsrfarm.weather_enqueue_location(uuid,uuid,bigint,numeric,numeric,text,uuid)','EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker',
      'tsrfarm.cime_claim_weather_locations(integer,integer)','EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker',
      'tsrfarm.cime_ack_weather_location(uuid,bigint,integer)','EXECUTE')
     OR NOT has_function_privilege('cime_monitor_worker',
      'tsrfarm.cime_fail_weather_location(uuid,bigint,text,text,boolean)','EXECUTE') THEN
    RAISE EXCEPTION 'Weather scheduler function-only capability grants are incomplete';
  END IF;
END;
$weather_queue_acl$;

SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','71000000-0000-4000-8000-000000000001',true);

DO $weather_enqueue_scope$
DECLARE v_id uuid;
BEGIN
  SELECT tsrfarm.weather_enqueue_location(
    '71000000-0000-4000-8000-000000000001',
    '71000000-0000-4000-8000-000000000301',
    2,-6.722345,107.122345,'Asia/Jakarta',
    '71000000-0000-4000-8000-000000000111'
  ) INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'Weather location enqueue returned no queue id'; END IF;

  BEGIN
    PERFORM tsrfarm.weather_enqueue_location(
      '72000000-0000-4000-8000-000000000002',
      '72000000-0000-4000-8000-000000000302',
      1,-6.812345,107.212345,'Asia/Jakarta',
      '72000000-0000-4000-8000-000000000222'
    );
    RAISE EXCEPTION 'Cross-tenant weather enqueue unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$weather_enqueue_scope$;

RESET ROLE;

SELECT id AS weather_queue_id
FROM tsrfarm.weather_ingestion_queue
WHERE tenant_id='71000000-0000-4000-8000-000000000001'
  AND location_id='71000000-0000-4000-8000-000000000301'
  AND location_revision=2
\gset
SELECT set_config('weather.test_queue_id', :'weather_queue_id', true);

SET LOCAL ROLE cime_monitor_worker;
SELECT queue_id AS weather_first_claim_id, lease_generation AS weather_first_generation
FROM tsrfarm.cime_claim_weather_locations(1,60)
WHERE queue_id=:'weather_queue_id'::uuid
\gset
RESET ROLE;

UPDATE tsrfarm.weather_ingestion_queue
SET lease_until=clock_timestamp()-interval '1 second'
WHERE id=current_setting('weather.test_queue_id')::uuid;

SET LOCAL ROLE cime_monitor_worker;
SELECT queue_id AS weather_second_claim_id, lease_generation AS weather_second_generation
FROM tsrfarm.cime_claim_weather_locations(1,60)
WHERE queue_id=:'weather_queue_id'::uuid
\gset

SELECT tsrfarm.cime_ack_weather_location(
  :'weather_second_claim_id'::uuid, :'weather_first_generation'::bigint, 600
) AS weather_stale_ack \gset
SELECT tsrfarm.cime_ack_weather_location(
  :'weather_second_claim_id'::uuid, :'weather_second_generation'::bigint, 600
) AS weather_current_ack \gset
SELECT set_config('weather.test_stale_ack', :'weather_stale_ack', true);
SELECT set_config('weather.test_current_ack', :'weather_current_ack', true);
SELECT set_config('weather.test_second_generation', :'weather_second_generation', true);
RESET ROLE;

DO $weather_fencing$
DECLARE v_status text; v_generation bigint; v_lease_owner text;
BEGIN
  SELECT status,lease_generation,lease_owner
  INTO v_status,v_generation,v_lease_owner
  FROM tsrfarm.weather_ingestion_queue WHERE id=current_setting('weather.test_queue_id')::uuid;
  IF current_setting('weather.test_stale_ack')::boolean IS DISTINCT FROM false
     OR current_setting('weather.test_current_ack')::boolean IS DISTINCT FROM true
     OR v_status<>'queued' OR v_generation<>current_setting('weather.test_second_generation')::bigint
     OR v_lease_owner IS NOT NULL THEN
    RAISE EXCEPTION 'Weather scheduler accepted a stale lease or failed current lease acknowledgement';
  END IF;
END;
$weather_fencing$;

UPDATE tsrfarm.weather_ingestion_queue
SET available_at=clock_timestamp()
WHERE id=current_setting('weather.test_queue_id')::uuid;

SET LOCAL ROLE cime_monitor_worker;
SELECT queue_id AS weather_retry_claim_id, lease_generation AS weather_retry_generation
FROM tsrfarm.cime_claim_weather_locations(1,60)
WHERE queue_id=:'weather_queue_id'::uuid
\gset
SELECT tsrfarm.cime_fail_weather_location(
  :'weather_retry_claim_id'::uuid, :'weather_retry_generation'::bigint,
  'CI_TRANSIENT_PROVIDER_FAILURE','Disposable weather retry probe.',true
) AS weather_retry_status \gset
SELECT set_config('weather.test_retry_status', :'weather_retry_status', true);
RESET ROLE;

DO $weather_retry$
DECLARE v_status text; v_attempt integer; v_available timestamptz;
BEGIN
  SELECT status,attempt,available_at INTO v_status,v_attempt,v_available
  FROM tsrfarm.weather_ingestion_queue WHERE id=current_setting('weather.test_queue_id')::uuid;
  IF current_setting('weather.test_retry_status') <> 'queued' OR v_status<>'queued'
     OR v_attempt<>1 OR v_available<=clock_timestamp() THEN
    RAISE EXCEPTION 'Weather scheduler did not persist bounded retry backoff';
  END IF;
END;
$weather_retry$;

ROLLBACK;
\echo 'Weather CIME queue, tenant scope, function-only ACL, lease fencing and retry checks passed.'
