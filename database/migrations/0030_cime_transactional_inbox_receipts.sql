-- TSRFARM
-- Migration: 0030_cime_transactional_inbox_receipts
-- Consumer receipt and local database effects must share one caller transaction.
-- External side effects remain at-least-once and require provider idempotency.
BEGIN;

CREATE TABLE tsrfarm.maintenance_inbox_receipts (
  consumer_name text NOT NULL
    CHECK (consumer_name ~ '^[a-z][a-z0-9_.-]{1,99}$'),
  event_id uuid NOT NULL
    REFERENCES tsrfarm.maintenance_outbox_events(id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version BETWEEN 1 AND 1000),
  aggregate_type text NOT NULL
    CHECK (aggregate_type IN ('maintenance_job','maintenance_finding','maintenance_approval')),
  aggregate_id uuid NOT NULL,
  payload jsonb NOT NULL
    CHECK (jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 65536),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);

CREATE INDEX idx_maintenance_inbox_event_time
  ON tsrfarm.maintenance_inbox_receipts(event_id, received_at DESC);

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_cime_inbox_executor') THEN
    CREATE ROLE app_cime_inbox_executor NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_cime_inbox_consumer') THEN
    CREATE ROLE app_cime_inbox_consumer NOLOGIN NOSUPERUSER NOBYPASSRLS
      NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END;
$roles$;

ALTER ROLE app_cime_inbox_executor
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
ALTER ROLE app_cime_inbox_consumer
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

GRANT USAGE, CREATE ON SCHEMA tsrfarm TO app_cime_inbox_executor;
GRANT USAGE ON SCHEMA tsrfarm TO app_cime_inbox_consumer;
GRANT SELECT ON TABLE tsrfarm.maintenance_outbox_events TO app_cime_inbox_executor;
GRANT SELECT, INSERT ON TABLE tsrfarm.maintenance_inbox_receipts TO app_cime_inbox_executor;
GRANT INSERT ON TABLE tsrfarm.maintenance_audit_events TO app_cime_inbox_executor;

CREATE OR REPLACE FUNCTION tsrfarm.consume_cime_inbox_event(
  p_consumer_name text,
  p_event_id uuid
)
RETURNS TABLE (
  accepted boolean,
  event_type text,
  schema_version integer,
  aggregate_type text,
  aggregate_id uuid,
  payload jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  v_event tsrfarm.maintenance_outbox_events%ROWTYPE;
  v_inserted integer;
BEGIN
  IF p_consumer_name IS NULL
     OR p_consumer_name !~ '^[a-z][a-z0-9_.-]{1,99}$'
     OR p_event_id IS NULL THEN
    RAISE EXCEPTION 'Invalid CIME inbox receipt request'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_event
    FROM tsrfarm.maintenance_outbox_events e
   WHERE e.id = p_event_id
     AND e.status IN ('leased', 'delivered');

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::text, NULL::integer, NULL::text,
                        NULL::uuid, NULL::jsonb;
    RETURN;
  END IF;

  INSERT INTO tsrfarm.maintenance_inbox_receipts(
    consumer_name, event_id, event_type, schema_version,
    aggregate_type, aggregate_id, payload
  ) VALUES (
    p_consumer_name, v_event.id, v_event.event_type, v_event.schema_version,
    v_event.aggregate_type, v_event.aggregate_id, v_event.payload
  )
  ON CONFLICT (consumer_name, event_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted = 1 THEN
    INSERT INTO tsrfarm.maintenance_audit_events(
      actor_type, actor_id, action, target_type, target_id,
      after_state
    ) VALUES (
      'service', p_consumer_name, 'maintenance_inbox.received',
      'maintenance_outbox_event', v_event.id::text,
      jsonb_build_object('eventType', v_event.event_type,
                         'schemaVersion', v_event.schema_version,
                         'aggregateType', v_event.aggregate_type,
                         'aggregateId', v_event.aggregate_id)
    );

    RETURN QUERY SELECT true, v_event.event_type, v_event.schema_version,
                        v_event.aggregate_type, v_event.aggregate_id, v_event.payload;
    RETURN;
  END IF;

  -- A duplicate event is safe only when the immutable event envelope matches.
  IF NOT EXISTS (
    SELECT 1
      FROM tsrfarm.maintenance_inbox_receipts r
     WHERE r.consumer_name = p_consumer_name
       AND r.event_id = v_event.id
       AND r.event_type = v_event.event_type
       AND r.schema_version = v_event.schema_version
       AND r.aggregate_type = v_event.aggregate_type
       AND r.aggregate_id = v_event.aggregate_id
       AND r.payload = v_event.payload
  ) THEN
    RAISE EXCEPTION 'CIME inbox event identity was replayed with a different envelope'
      USING ERRCODE = '23514';
  END IF;

  RETURN QUERY SELECT false, v_event.event_type, v_event.schema_version,
                      v_event.aggregate_type, v_event.aggregate_id, v_event.payload;
END;
$function$;

ALTER FUNCTION tsrfarm.consume_cime_inbox_event(text, uuid)
  OWNER TO app_cime_inbox_executor;

REVOKE ALL ON FUNCTION tsrfarm.consume_cime_inbox_event(text, uuid) FROM PUBLIC;
REVOKE ALL ON TABLE tsrfarm.maintenance_inbox_receipts FROM PUBLIC, app_runtime;

GRANT EXECUTE ON FUNCTION tsrfarm.consume_cime_inbox_event(text, uuid)
  TO app_cime_inbox_consumer;

REVOKE CREATE ON SCHEMA tsrfarm FROM app_cime_inbox_executor;

COMMIT;
