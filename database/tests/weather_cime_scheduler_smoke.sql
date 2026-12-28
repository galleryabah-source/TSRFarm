\set ON_ERROR_STOP on
BEGIN;

DO $weather_queue_acl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid='tsrfarm.weather_ingestion_queue'::regclass
      AND relrowsecurity AND relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'Weather scheduler queue must enable and force RLS';
  END IF;
  IF has_table_privilege('app_runtime','tsrfarm.weather_ingestion_queue','SELECT')
     OR has_table_privilege('app_runtime','tsrfarm.weather_ingestion_queue','INSERT')
     OR has_table_privilege('cime_monitor_worker','tsrfarm.weather_ingestion_queue','SELECT')
     OR has_table_privilege('cime_monitor_worker','tsrfarm.weather_ingestion_queue','UPDATE')
     OR has_table_privilege('weather_ingestion_runtime','tsrfarm.weather_ingestion_queue','SELECT')
     OR has_table_privilege('weather_ingestion_runtime','tsrfarm.farms','SELECT') THEN
    RAISE EXCEPTION 'Weather scheduler queue and farm data must not be directly exposed to worker capabilities';
  END IF;
  IF NOT has_table_privilege('weather_ingestion_runtime','tsrfarm.weather_locations','SELECT')
     OR NOT has_table_privilege('weather_ingestion_runtime','tsrfarm.weather_observation_snapshots','INSERT')
     OR NOT has_table_privilege('weather_ingestion_runtime','tsrfarm.weather_provider_status','UPDATE') THEN
    RAISE EXCEPTION 'Weather runtime worker privileges are incomplete';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM pg_roles
       WHERE rolname='weather_location_lock_owner'
         AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
     )
     OR NOT has_table_privilege(
       'weather_location_lock_owner','tsrfarm.weather_locations','SELECT')
     OR has_table_privilege(
       'weather_location_lock_owner','tsrfarm.weather_locations','UPDATE')
     OR NOT has_column_privilege(
       'weather_location_lock_owner','tsrfarm.weather_locations','location_revision','UPDATE')
     OR has_column_privilege(
       'weather_location_lock_owner','tsrfarm.weather_locations','latitude','UPDATE')
     OR has_column_privilege(
       'weather_location_lock_owner','tsrfarm.weather_locations','longitude','UPDATE')
     OR has_table_privilege(
       'weather_ingestion_runtime','tsrfarm.weather_locations','UPDATE')
     OR has_column_privilege(
       'weather_ingestion_runtime','tsrfarm.weather_locations','location_revision','UPDATE')
     OR NOT has_function_privilege(
       'weather_ingestion_runtime',
       'tsrfarm.weather_lock_location_revision(uuid,uuid)','EXECUTE')
     OR NOT has_function_privilege(
       'app_runtime',
       'tsrfarm.weather_lock_location_revision(uuid,uuid)','EXECUTE')
     OR (SELECT r.rolname
         FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner
         WHERE p.oid='tsrfarm.weather_lock_location_revision(uuid,uuid)'::regprocedure)
        <> 'weather_location_lock_owner' THEN
    RAISE EXCEPTION 'Weather location revision lock must use its isolated SELECT-only NOLOGIN owner';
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

INSERT INTO tsrfarm.tenants(id,name,slug) VALUES
 ('73000000-0000-4000-8000-000000000001','Weather Queue Alpha','weather-queue-alpha'),
 ('74000000-0000-4000-8000-000000000002','Weather Queue Beta','weather-queue-beta');
INSERT INTO tsrfarm.app_users(id,auth_issuer,auth_subject,email) VALUES
 ('73000000-0000-4000-8000-000000000011','https://issuer.weather-queue.test','weather-queue-alpha','weather-queue-alpha@example.test'),
 ('74000000-0000-4000-8000-000000000022','https://issuer.weather-queue.test','weather-queue-beta','weather-queue-beta@example.test');
INSERT INTO tsrfarm.tenant_memberships(id,tenant_id,user_id,role,status) VALUES
 ('73000000-0000-4000-8000-000000000111','73000000-0000-4000-8000-000000000001','73000000-0000-4000-8000-000000000011','owner','active'),
 ('74000000-0000-4000-8000-000000000222','74000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000022','owner','active');
INSERT INTO tsrfarm.farms(id,tenant_id,name,latitude,longitude,timezone) VALUES
 ('73000000-0000-4000-8000-000000000101','73000000-0000-4000-8000-000000000001','Weather Queue Alpha Farm',-6.712345,107.112345,'Asia/Jakarta'),
 ('74000000-0000-4000-8000-000000000202','74000000-0000-4000-8000-000000000002','Weather Queue Beta Farm',-6.812345,107.212345,'Asia/Jakarta');
INSERT INTO tsrfarm.weather_locations(
 id,tenant_id,farm_id,location_code,latitude,longitude,timezone,
 coordinate_source,created_by_membership_id
) VALUES
 ('73000000-0000-4000-8000-000000000301','73000000-0000-4000-8000-000000000001',
  '73000000-0000-4000-8000-000000000101','weather-queue-farm',-6.712345,107.112345,
  'Asia/Jakarta','farm_point','73000000-0000-4000-8000-000000000111'),
 ('74000000-0000-4000-8000-000000000302','74000000-0000-4000-8000-000000000002',
  '74000000-0000-4000-8000-000000000202','weather-queue-farm',-6.812345,107.212345,
  'Asia/Jakarta','farm_point','74000000-0000-4000-8000-000000000222');

SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','73000000-0000-4000-8000-000000000001',true);
SELECT tsrfarm.weather_enqueue_location(
 '73000000-0000-4000-8000-000000000001',
 '73000000-0000-4000-8000-000000000301',
 1,-6.712345,107.112345,'Asia/Jakarta',
 '73000000-0000-4000-8000-000000000111'
) AS old_revision_queue_id \gset
SELECT set_config('weather.test_old_queue_id', :'old_revision_queue_id', true);

DO $weather_enqueue_scope$
BEGIN
  BEGIN
    PERFORM tsrfarm.weather_enqueue_location(
      '74000000-0000-4000-8000-000000000002',
      '74000000-0000-4000-8000-000000000302',
      1,-6.812345,107.212345,'Asia/Jakarta',
      '74000000-0000-4000-8000-000000000222'
    );
    RAISE EXCEPTION 'Cross-tenant weather enqueue unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$weather_enqueue_scope$;
RESET ROLE;

UPDATE tsrfarm.weather_locations
SET latitude=-6.722345,longitude=107.122345,location_revision=2
WHERE tenant_id='73000000-0000-4000-8000-000000000001'
  AND id='73000000-0000-4000-8000-000000000301';

SET LOCAL ROLE app_runtime;
SELECT tsrfarm.weather_enqueue_location(
 '73000000-0000-4000-8000-000000000001',
 '73000000-0000-4000-8000-000000000301',
 2,-6.722345,107.122345,'Asia/Jakarta',
 '73000000-0000-4000-8000-000000000111'
) AS weather_queue_id \gset
RESET ROLE;
SELECT set_config('weather.test_queue_id', :'weather_queue_id', true);

DO $weather_revision_fence$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM tsrfarm.weather_ingestion_queue
    WHERE id=current_setting('weather.test_old_queue_id')::uuid
      AND status='dead_letter'
      AND last_error_code='WEATHER_LOCATION_REVISION_SUPERSEDED'
  ) THEN
    RAISE EXCEPTION 'Old coordinate revision was not fenced from future processing';
  END IF;
END;
$weather_revision_fence$;

SET LOCAL ROLE cime_monitor_worker;
SELECT queue_id AS weather_first_claim_id, lease_generation AS weather_first_generation
FROM tsrfarm.cime_claim_weather_locations(1,60)
WHERE queue_id=:'weather_queue_id'::uuid
\gset
SELECT count(*) AS weather_duplicate_claim_count
FROM tsrfarm.cime_claim_weather_locations(1,60)
WHERE queue_id=:'weather_queue_id'::uuid
\gset
SELECT set_config('weather.test_duplicate_claim_count', :'weather_duplicate_claim_count', true);
RESET ROLE;

DO $weather_active_lease_exclusive$
BEGIN
  IF current_setting('weather.test_duplicate_claim_count')::integer <> 0 THEN
    RAISE EXCEPTION 'An active weather lease was claimed by a second worker';
  END IF;
END;
$weather_active_lease_exclusive$;

UPDATE tsrfarm.weather_ingestion_queue
SET lease_until=clock_timestamp()-interval '1 second'
WHERE id=:'weather_queue_id'::uuid;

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
  FROM tsrfarm.weather_ingestion_queue
  WHERE id=current_setting('weather.test_queue_id')::uuid;
  IF current_setting('weather.test_stale_ack')::boolean IS DISTINCT FROM false
     OR current_setting('weather.test_current_ack')::boolean IS DISTINCT FROM true
     OR v_status<>'queued'
     OR v_generation<>current_setting('weather.test_second_generation')::bigint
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
  FROM tsrfarm.weather_ingestion_queue
  WHERE id=current_setting('weather.test_queue_id')::uuid;
  IF current_setting('weather.test_retry_status') <> 'queued'
     OR v_status<>'queued' OR v_attempt<>1 OR v_available<=clock_timestamp() THEN
    RAISE EXCEPTION 'Weather scheduler did not persist bounded retry backoff';
  END IF;
END;
$weather_retry$;

-- Exhaust the retry budget and prove that the queue moves to dead-letter.
UPDATE tsrfarm.weather_ingestion_queue
SET attempt=max_attempts-1,available_at=clock_timestamp()
WHERE id=current_setting('weather.test_queue_id')::uuid
  AND status='queued';

SET LOCAL ROLE cime_monitor_worker;
SELECT queue_id AS weather_exhausted_claim_id, lease_generation AS weather_exhausted_generation
FROM tsrfarm.cime_claim_weather_locations(1,60)
WHERE queue_id=:'weather_queue_id'::uuid
\gset
SELECT tsrfarm.cime_fail_weather_location(
  :'weather_exhausted_claim_id'::uuid, :'weather_exhausted_generation'::bigint,
  'CI_RETRY_BUDGET_EXHAUSTED','Disposable exhausted retry probe.',true
) AS weather_dead_letter_status \gset
SELECT set_config('weather.test_dead_letter_status', :'weather_dead_letter_status', true);
RESET ROLE;

DO $weather_dead_letter$
DECLARE v_status text; v_attempt integer; v_max_attempts integer;
BEGIN
  SELECT status,attempt,max_attempts INTO v_status,v_attempt,v_max_attempts
  FROM tsrfarm.weather_ingestion_queue
  WHERE id=current_setting('weather.test_queue_id')::uuid;
  IF current_setting('weather.test_dead_letter_status')<>'dead_letter'
     OR v_status<>'dead_letter' OR v_attempt<>v_max_attempts
     OR v_max_attempts<>8 THEN
    RAISE EXCEPTION 'Weather scheduler did not dead-letter exhausted work';
  END IF;
END;
$weather_dead_letter$;

ROLLBACK;
\echo 'Weather CIME queue, tenant scope, revision supersession, function-only ACL, active-lease exclusivity, lease fencing, retry and dead-letter checks passed.'
