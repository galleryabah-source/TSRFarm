-- TSRFARM
-- Migration: 0026_cime_outbox_lease_heartbeat
-- Extend active outbox delivery leases without weakening fencing.
BEGIN;

ALTER TABLE tsrfarm.maintenance_outbox_events
  ADD COLUMN lease_heartbeat_at timestamptz;

ALTER TABLE tsrfarm.maintenance_outbox_events
  ADD CONSTRAINT maintenance_outbox_lease_heartbeat_consistent
  CHECK (
    (status = 'leased' AND lease_heartbeat_at IS NOT NULL)
    OR (status <> 'leased' AND lease_heartbeat_at IS NULL)
  );

CREATE OR REPLACE FUNCTION tsrfarm.heartbeat_cime_outbox_event(
  p_event_id uuid,
  p_worker_id text,
  p_lease_token uuid,
  p_lease_seconds integer DEFAULT 60
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
BEGIN
  IF p_worker_id IS NULL OR length(trim(p_worker_id)) NOT BETWEEN 1 AND 160
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 15 AND 600 THEN
    RAISE EXCEPTION 'Invalid outbox worker identity or lease duration'
      USING ERRCODE = '22023';
  END IF;

  UPDATE tsrfarm.maintenance_outbox_events e
     SET lease_heartbeat_at = clock_timestamp(),
         lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds),
         updated_at = clock_timestamp()
   WHERE e.id = p_event_id
     AND e.status = 'leased'
     AND e.lease_owner = p_worker_id
     AND e.lease_token = p_lease_token
     AND e.lease_until > clock_timestamp();

  RETURN FOUND;
END;
$function$;

ALTER FUNCTION tsrfarm.heartbeat_cime_outbox_event(uuid, text, uuid, integer)
  OWNER TO app_cime_outbox_executor;

REVOKE ALL ON FUNCTION tsrfarm.heartbeat_cime_outbox_event(uuid, text, uuid, integer)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tsrfarm.heartbeat_cime_outbox_event(uuid, text, uuid, integer)
  TO app_cime_outbox_dispatcher;

UPDATE tsrfarm.maintenance_outbox_events
   SET lease_heartbeat_at = updated_at
 WHERE status = 'leased' AND lease_heartbeat_at IS NULL;

COMMIT;
