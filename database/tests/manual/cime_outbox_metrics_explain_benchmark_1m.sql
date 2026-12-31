\set ON_ERROR_STOP on
-- MANUAL / OPT-IN disposable benchmark only. Run only on a disposable database with adequate resources.
-- All synthetic outbox rows are rolled back.
-- EXPLAIN ANALYZE reports measured plans; this is not a production capacity claim.
BEGIN;

INSERT INTO tsrfarm.maintenance_outbox_events (
  id,event_type,aggregate_type,aggregate_id,schema_version,idempotency_key,
  payload,status,attempt,max_attempts,available_at,lease_owner,lease_generation,
  lease_until,delivered_at,created_at
)
SELECT
  gen_random_uuid(),
  'bench.outbox.metrics',
  'benchmark',
  gs::text,
  1,
  'bench-outbox-' || gs::text || '-' || gen_random_uuid()::text,
  jsonb_build_object('benchmark',true,'sequence',gs),
  CASE
    WHEN gs % 4 = 0 THEN 'queued'
    WHEN gs % 4 = 1 THEN 'leased'
    WHEN gs % 4 = 2 THEN 'delivered'
    ELSE 'dead_letter'
  END,
  CASE WHEN gs % 4 = 0 THEN 0 ELSE 2 END,
  8,
  statement_timestamp() - make_interval(secs => (gs % 900)::integer),
  CASE WHEN gs % 4 = 1 THEN 'cime_benchmark_worker' ELSE NULL END,
  CASE WHEN gs % 4 = 1 THEN 1 ELSE 0 END,
  CASE WHEN gs % 4 = 1 THEN statement_timestamp() + interval '60 seconds' ELSE NULL END,
  CASE WHEN gs % 4 = 2 THEN statement_timestamp() ELSE NULL END,
  statement_timestamp() - make_interval(secs => (gs % 86400)::integer)
FROM generate_series(1,1000000) AS gs;

ANALYZE tsrfarm.maintenance_outbox_events;

\echo 'CIME benchmark: aggregate operational metrics (1m synthetic rows)'
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, SETTINGS)
SELECT
  count(*) FILTER (WHERE status = 'queued'),
  count(*) FILTER (WHERE status = 'leased'),
  count(*) FILTER (WHERE status = 'delivered'),
  count(*) FILTER (WHERE status = 'dead_letter'),
  COALESCE(floor(extract(epoch FROM statement_timestamp() -
    min(created_at) FILTER (WHERE status = 'queued'))),0)::bigint,
  count(*) FILTER (WHERE status = 'leased' AND lease_until <= statement_timestamp()),
  COALESCE(sum(GREATEST(attempt - 1,0)),0)
FROM tsrfarm.maintenance_outbox_events;

\echo 'CIME benchmark: dispatcher candidate selection'
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, SETTINGS)
SELECT id
FROM tsrfarm.maintenance_outbox_events e
WHERE e.attempt < e.max_attempts
  AND (
    (e.status = 'queued' AND e.available_at <= statement_timestamp())
    OR (e.status = 'leased' AND e.lease_until <= statement_timestamp())
  )
ORDER BY CASE WHEN e.status = 'queued' THEN 0 ELSE 1 END,
  e.available_at,e.created_at,e.id
LIMIT 10;

ROLLBACK;
