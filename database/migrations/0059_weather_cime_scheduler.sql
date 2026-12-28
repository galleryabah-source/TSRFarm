-- TSRFARM WGIS-3: durable weather scheduler with CIME lease fencing.
-- The queue is platform control-plane metadata, not tenant-readable weather evidence.
BEGIN;
SET LOCAL search_path TO tsrfarm, public;

DO $weather_worker_role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='weather_ingestion_runtime') THEN
    CREATE ROLE weather_ingestion_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END;
$weather_worker_role$;
ALTER ROLE weather_ingestion_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS
  NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
GRANT USAGE ON SCHEMA tsrfarm TO weather_ingestion_runtime;
GRANT SELECT ON tsrfarm.weather_locations TO weather_ingestion_runtime;
GRANT SELECT, INSERT ON tsrfarm.weather_observation_snapshots TO weather_ingestion_runtime;
GRANT SELECT, INSERT ON tsrfarm.weather_forecast_runs TO weather_ingestion_runtime;
GRANT INSERT ON tsrfarm.weather_forecast_periods TO weather_ingestion_runtime;
GRANT INSERT ON tsrfarm.weather_ingestion_runs TO weather_ingestion_runtime;
GRANT SELECT, INSERT, UPDATE ON tsrfarm.weather_provider_status TO weather_ingestion_runtime;

CREATE TABLE tsrfarm.weather_ingestion_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  location_id uuid NOT NULL,
  location_revision bigint NOT NULL CHECK (location_revision >= 1),
  latitude numeric(9,6) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  timezone text NOT NULL CHECK (length(trim(timezone)) BETWEEN 1 AND 80),
  requested_by_membership_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','leased','dead_letter')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_owner text,
  lease_generation bigint NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_until timestamptz,
  last_error_code text CHECK (last_error_code IS NULL OR length(last_error_code) <= 120),
  last_error_summary text CHECK (last_error_summary IS NULL OR length(last_error_summary) <= 1000),
  last_succeeded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, location_id, location_revision),
  FOREIGN KEY (tenant_id, location_id)
    REFERENCES weather_locations(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, requested_by_membership_id)
    REFERENCES tenant_memberships(tenant_id, id) ON DELETE RESTRICT,
  CHECK (
    (status='leased' AND lease_owner IS NOT NULL AND lease_until IS NOT NULL AND lease_generation > 0)
    OR (status<>'leased' AND lease_owner IS NULL AND lease_until IS NULL)
  )
);

CREATE INDEX idx_weather_ingestion_queue_claimable
  ON tsrfarm.weather_ingestion_queue(available_at, created_at)
  WHERE status='queued';
CREATE INDEX idx_weather_ingestion_queue_expired
  ON tsrfarm.weather_ingestion_queue(lease_until)
  WHERE status='leased';

-- The global scheduler table has tenant_id metadata but is not a tenant API
-- relation. FORCE RLS and permit only the narrowly scoped SECURITY DEFINER owner.
ALTER TABLE tsrfarm.weather_ingestion_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE tsrfarm.weather_ingestion_queue FORCE ROW LEVEL SECURITY;
CREATE POLICY weather_ingestion_queue_control_plane
  ON tsrfarm.weather_ingestion_queue
  USING (
    current_user='cime_control_owner'
    AND tenant_id IS NOT NULL
    AND (
      NULLIF(current_setting('app.tenant_id',true),'') IS NULL
      OR tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid
    )
  )
  WITH CHECK (
    current_user='cime_control_owner'
    AND tenant_id IS NOT NULL
    AND (
      NULLIF(current_setting('app.tenant_id',true),'') IS NULL
      OR tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid
    )
  );

REVOKE ALL ON tsrfarm.weather_ingestion_queue FROM PUBLIC, app_runtime, app_runtime_ci;
GRANT SELECT, INSERT, UPDATE ON tsrfarm.weather_ingestion_queue TO cime_control_owner;

CREATE OR REPLACE FUNCTION tsrfarm.weather_enqueue_location(
  p_tenant_id uuid,
  p_location_id uuid,
  p_location_revision bigint,
  p_latitude numeric,
  p_longitude numeric,
  p_timezone text,
  p_membership_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE v_id uuid;
BEGIN
  IF p_tenant_id IS NULL OR p_location_id IS NULL OR p_location_revision < 1
     OR p_latitude NOT BETWEEN -90 AND 90 OR p_longitude NOT BETWEEN -180 AND 180
     OR p_timezone IS NULL OR length(trim(p_timezone)) NOT BETWEEN 1 AND 80
     OR p_membership_id IS NULL THEN
    RAISE EXCEPTION 'Invalid weather queue location metadata' USING ERRCODE='22023';
  END IF;
  IF p_tenant_id IS DISTINCT FROM
     NULLIF(current_setting('app.tenant_id',true),'')::uuid THEN
    RAISE EXCEPTION 'Weather queue tenant context mismatch' USING ERRCODE='42501';
  END IF;

  -- Fence queued or in-flight work tied to superseded farm coordinates.
  UPDATE tsrfarm.weather_ingestion_queue q
  SET status='dead_letter',lease_owner=NULL,lease_until=NULL,
      lease_generation=q.lease_generation+1,
      last_error_code='WEATHER_LOCATION_REVISION_SUPERSEDED',
      last_error_summary='Location coordinates changed; this queued revision is no longer eligible.',
      updated_at=clock_timestamp()
  WHERE q.tenant_id=p_tenant_id AND q.location_id=p_location_id
    AND q.location_revision<>p_location_revision
    AND q.status<>'dead_letter';

  INSERT INTO tsrfarm.weather_ingestion_queue(
    tenant_id, location_id, location_revision, latitude, longitude,
    timezone, requested_by_membership_id
  ) VALUES (
    p_tenant_id,p_location_id,p_location_revision,p_latitude,p_longitude,
    p_timezone,p_membership_id
  )
  ON CONFLICT (tenant_id,location_id,location_revision)
  DO UPDATE SET
    requested_by_membership_id=EXCLUDED.requested_by_membership_id,
    updated_at=clock_timestamp()
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.cime_claim_weather_locations(
  p_batch_size integer DEFAULT 5,
  p_lease_seconds integer DEFAULT 120
)
RETURNS TABLE(
  queue_id uuid,
  tenant_id uuid,
  location_id uuid,
  location_revision bigint,
  latitude numeric,
  longitude numeric,
  timezone text,
  membership_id uuid,
  attempt integer,
  lease_generation bigint,
  lease_until timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
BEGIN
  IF p_batch_size IS NULL OR p_batch_size NOT BETWEEN 1 AND 20
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RAISE EXCEPTION 'Invalid weather claim bounds' USING ERRCODE='22023';
  END IF;

  RETURN QUERY
  WITH exhausted AS (
    UPDATE tsrfarm.weather_ingestion_queue q
    SET status='dead_letter', lease_owner=NULL, lease_until=NULL,
        last_error_code='WEATHER_LEASE_EXPIRED_RETRY_EXHAUSTED',
        last_error_summary='Weather ingestion lease expired after retry budget exhaustion.',
        updated_at=clock_timestamp()
    WHERE q.status='leased' AND q.lease_until <= clock_timestamp()
      AND q.attempt >= q.max_attempts
    RETURNING q.id
  ), candidates AS (
    SELECT q.id
    FROM tsrfarm.weather_ingestion_queue q
    WHERE q.attempt < q.max_attempts
      AND (
        (q.status='queued' AND q.available_at <= clock_timestamp())
        OR (q.status='leased' AND q.lease_until <= clock_timestamp())
      )
      AND NOT EXISTS (SELECT 1 FROM exhausted e WHERE e.id=q.id)
    ORDER BY q.available_at,q.created_at,q.id
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE tsrfarm.weather_ingestion_queue q
    SET status='leased', lease_owner=session_user,
        lease_generation=q.lease_generation+1,
        lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),
        attempt=q.attempt+1, updated_at=clock_timestamp()
    FROM candidates c
    WHERE q.id=c.id
    RETURNING q.id,q.tenant_id,q.location_id,q.location_revision,
      q.latitude,q.longitude,q.timezone,q.requested_by_membership_id,
      q.attempt,q.lease_generation,q.lease_until
  )
  SELECT c.id,c.tenant_id,c.location_id,c.location_revision,c.latitude,
    c.longitude,c.timezone,c.requested_by_membership_id,c.attempt,
    c.lease_generation,c.lease_until
  FROM claimed c;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.cime_ack_weather_location(
  p_queue_id uuid,
  p_lease_generation bigint,
  p_refresh_seconds integer DEFAULT 600
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
BEGIN
  IF p_refresh_seconds IS NULL OR p_refresh_seconds NOT BETWEEN 60 AND 86400 THEN
    RAISE EXCEPTION 'Invalid weather refresh interval' USING ERRCODE='22023';
  END IF;
  UPDATE tsrfarm.weather_ingestion_queue q
  SET status='queued', attempt=0, available_at=clock_timestamp()+make_interval(secs=>p_refresh_seconds),
      lease_owner=NULL, lease_until=NULL, last_error_code=NULL,last_error_summary=NULL,
      last_succeeded_at=clock_timestamp(),updated_at=clock_timestamp()
  WHERE q.id=p_queue_id AND q.status='leased'
    AND q.lease_owner=session_user AND q.lease_generation=p_lease_generation
    AND q.lease_until>clock_timestamp();
  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION tsrfarm.cime_fail_weather_location(
  p_queue_id uuid,
  p_lease_generation bigint,
  p_error_code text,
  p_error_summary text,
  p_retryable boolean DEFAULT true
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE v_status text;
BEGIN
  IF p_error_code IS NULL OR p_error_code !~ '^[A-Z0-9_.-]{1,120}$'
     OR p_error_summary IS NULL OR length(p_error_summary)>1000
     OR p_retryable IS NULL THEN
    RAISE EXCEPTION 'Invalid weather failure metadata' USING ERRCODE='22023';
  END IF;
  UPDATE tsrfarm.weather_ingestion_queue q
  SET status=CASE WHEN p_retryable AND q.attempt<q.max_attempts THEN 'queued' ELSE 'dead_letter' END,
      available_at=CASE WHEN p_retryable AND q.attempt<q.max_attempts
        THEN clock_timestamp()+make_interval(secs=>LEAST(21600,(60*power(2,LEAST(q.attempt-1,8)))::integer))
        ELSE q.available_at END,
      lease_owner=NULL,lease_until=NULL,last_error_code=p_error_code,
      last_error_summary=p_error_summary,updated_at=clock_timestamp()
  WHERE q.id=p_queue_id AND q.status='leased'
    AND q.lease_owner=session_user AND q.lease_generation=p_lease_generation
    AND q.lease_until>clock_timestamp()
  RETURNING q.status INTO v_status;
  RETURN v_status;
END;
$function$;

ALTER FUNCTION tsrfarm.weather_enqueue_location(uuid,uuid,bigint,numeric,numeric,text,uuid) OWNER TO cime_control_owner;
ALTER FUNCTION tsrfarm.cime_claim_weather_locations(integer,integer) OWNER TO cime_control_owner;
ALTER FUNCTION tsrfarm.cime_ack_weather_location(uuid,bigint,integer) OWNER TO cime_control_owner;
ALTER FUNCTION tsrfarm.cime_fail_weather_location(uuid,bigint,text,text,boolean) OWNER TO cime_control_owner;

REVOKE ALL ON FUNCTION tsrfarm.weather_enqueue_location(uuid,uuid,bigint,numeric,numeric,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.cime_claim_weather_locations(integer,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.cime_ack_weather_location(uuid,bigint,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.cime_fail_weather_location(uuid,bigint,text,text,boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tsrfarm.weather_enqueue_location(uuid,uuid,bigint,numeric,numeric,text,uuid) TO app_runtime;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_claim_weather_locations(integer,integer) TO cime_monitor_worker;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_ack_weather_location(uuid,bigint,integer) TO cime_monitor_worker;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_fail_weather_location(uuid,bigint,text,text,boolean) TO cime_monitor_worker;

COMMENT ON TABLE tsrfarm.weather_ingestion_queue IS
  'Restricted platform queue for CIME-scheduled provider refresh. Payload is limited to tenant/location coordinates and a service membership; tenant evidence remains in RLS-protected weather tables.';

COMMIT;
