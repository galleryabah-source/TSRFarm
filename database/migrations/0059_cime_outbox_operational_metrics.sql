-- TSRFARM
-- Migration: 0059_cime_outbox_operational_metrics
-- Read-only aggregate observability through a restricted capability function.

BEGIN;

CREATE OR REPLACE FUNCTION tsrfarm.cime_get_outbox_operational_metrics()
RETURNS TABLE (
  queued_count bigint,
  leased_count bigint,
  delivered_count bigint,
  dead_letter_count bigint,
  oldest_queued_age_seconds bigint,
  expired_lease_count bigint,
  retry_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
  SELECT
    count(*) FILTER (WHERE e.status = 'queued')::bigint,
    count(*) FILTER (WHERE e.status = 'leased')::bigint,
    count(*) FILTER (WHERE e.status = 'delivered')::bigint,
    count(*) FILTER (WHERE e.status = 'dead_letter')::bigint,
    COALESCE(
      floor(extract(epoch FROM statement_timestamp() - min(e.created_at)
        FILTER (WHERE e.status = 'queued'))), 0
    )::bigint,
    count(*) FILTER (
      WHERE e.status = 'leased' AND e.lease_until <= statement_timestamp()
    )::bigint,
    COALESCE(sum(GREATEST(e.attempt - 1, 0)), 0)::bigint
  FROM tsrfarm.maintenance_outbox_events e;
$function$;

ALTER FUNCTION tsrfarm.cime_get_outbox_operational_metrics()
  OWNER TO cime_control_owner;
REVOKE ALL ON FUNCTION tsrfarm.cime_get_outbox_operational_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tsrfarm.cime_get_outbox_operational_metrics()
  TO cime_monitor_worker;

COMMIT;
