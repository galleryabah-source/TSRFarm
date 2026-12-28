-- Disposable bootstrap capacity benchmark. Uses TEMP tables only; no tenant or production data.
-- Payloads approximate the six entity families serialized by /sync/bootstrap.
\timing on

CREATE TEMP TABLE bootstrap_benchmark_source (
  source_id bigint PRIMARY KEY,
  entity_type text NOT NULL,
  payload jsonb NOT NULL
) ON COMMIT PRESERVE ROWS;

INSERT INTO bootstrap_benchmark_source(source_id,entity_type,payload)
SELECT n,
       (ARRAY['farm','plot','planting_cycle','planting_cycle_event','observation','observation_metric'])[((n-1)%6)+1],
       jsonb_build_object(
         'id', n::text,
         'tenant_id', '10000000-0000-4000-8000-000000000001',
         'name', 'TSRFARM capacity fixture ' || n,
         'status', 'active',
         'recorded_at', '2026-12-28T00:00:00Z',
         'attributes', jsonb_build_object(
           'description', repeat('x',768),
           'measurements', jsonb_build_array(12.34,56.78,90.12),
           'metadata', jsonb_build_object('source','capacity-benchmark','version',1)
         )
       )
FROM generate_series(1,50000) AS n;

CREATE TEMP TABLE bootstrap_benchmark_items (
  item_cursor bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id uuid NOT NULL,
  entity_type text NOT NULL,
  entity_id bigint NOT NULL,
  payload jsonb NOT NULL
) ON COMMIT PRESERVE ROWS;

CREATE INDEX bootstrap_benchmark_items_session_cursor
  ON bootstrap_benchmark_items(session_id,item_cursor);

DO $benchmark$
DECLARE
  v_size integer;
  v_started timestamptz;
  v_preflight_ms numeric;
  v_materialize_ms numeric;
  v_expected_count bigint;
  v_expected_bytes bigint;
  v_actual_count bigint;
  v_actual_bytes bigint;
  v_relation_bytes bigint;
  v_session uuid := '20000000-0000-4000-8000-000000000001';
BEGIN
  FOREACH v_size IN ARRAY ARRAY[1000,10000,50000] LOOP
    TRUNCATE bootstrap_benchmark_items RESTART IDENTITY;

    v_started := clock_timestamp();
    SELECT count(*),COALESCE(sum(octet_length(payload::text)::bigint),0)
      INTO v_expected_count,v_expected_bytes
    FROM bootstrap_benchmark_source
    WHERE source_id <= v_size;
    v_preflight_ms := extract(epoch FROM clock_timestamp()-v_started)*1000;

    v_started := clock_timestamp();
    INSERT INTO bootstrap_benchmark_items(session_id,entity_type,entity_id,payload)
    SELECT v_session,entity_type,source_id,payload
    FROM bootstrap_benchmark_source
    WHERE source_id <= v_size
    ORDER BY source_id;
    v_materialize_ms := extract(epoch FROM clock_timestamp()-v_started)*1000;

    ANALYZE bootstrap_benchmark_items;

    SELECT count(*),COALESCE(sum(octet_length(payload::text)::bigint),0)
      INTO v_actual_count,v_actual_bytes
    FROM bootstrap_benchmark_items;

    SELECT pg_total_relation_size('pg_temp.bootstrap_benchmark_items'::regclass)
      INTO v_relation_bytes;

    IF v_actual_count <> v_expected_count OR v_actual_bytes <> v_expected_bytes THEN
      RAISE EXCEPTION 'bootstrap benchmark accounting mismatch at size %',v_size;
    END IF;

    RAISE NOTICE
      'BOOTSTRAP_CAPACITY size=% preflight_ms=% materialize_ms=% logical_payload_bytes=% temp_relation_bytes=% bytes_per_item=%',
      v_size,
      round(v_preflight_ms,2),
      round(v_materialize_ms,2),
      v_actual_bytes,
      v_relation_bytes,
      CASE WHEN v_actual_count=0 THEN 0 ELSE round(v_actual_bytes::numeric/v_actual_count,2) END;
  END LOOP;
END;
$benchmark$;

DROP TABLE bootstrap_benchmark_items;
DROP TABLE bootstrap_benchmark_source;
