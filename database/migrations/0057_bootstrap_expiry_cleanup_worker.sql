-- TSRFARM bounded cleanup for expired offline bootstrap snapshots.
-- This capability may only remove sessions after their persisted expires_at.
-- It does not enforce or choose tenant quota limits or alter the 24-hour TTL.

BEGIN;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='bootstrap_cleanup_owner') THEN
    CREATE ROLE bootstrap_cleanup_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='bootstrap_cleanup_worker') THEN
    CREATE ROLE bootstrap_cleanup_worker NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END
$roles$;

ALTER ROLE bootstrap_cleanup_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
ALTER ROLE bootstrap_cleanup_worker NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

GRANT USAGE ON SCHEMA tsrfarm TO bootstrap_cleanup_owner, bootstrap_cleanup_worker;
GRANT CREATE ON SCHEMA tsrfarm TO bootstrap_cleanup_owner;
GRANT DELETE ON TABLE tsrfarm.sync_bootstrap_sessions TO bootstrap_cleanup_owner;
-- Read only the four columns required for candidate ordering, accounting and
-- expiry checks; identity and tenant metadata remain inaccessible to the owner.
GRANT SELECT (id,item_count,payload_bytes,expires_at)
  ON TABLE tsrfarm.sync_bootstrap_sessions TO bootstrap_cleanup_owner;
-- PostgreSQL requires UPDATE privilege for SELECT ... FOR UPDATE; grant it only
-- on the immutable primary-key column used by the bounded candidate lock.
GRANT UPDATE(id) ON TABLE tsrfarm.sync_bootstrap_sessions TO bootstrap_cleanup_owner;

-- The function owner can see sessions solely to select expired rows. It cannot
-- read or mutate any other tenant-owned table directly.
DROP POLICY IF EXISTS sync_bootstrap_cleanup_owner_select ON tsrfarm.sync_bootstrap_sessions;
CREATE POLICY sync_bootstrap_cleanup_owner_select
  ON tsrfarm.sync_bootstrap_sessions
  FOR SELECT TO bootstrap_cleanup_owner
  USING (expires_at <= clock_timestamp());

DROP POLICY IF EXISTS sync_bootstrap_cleanup_owner_delete ON tsrfarm.sync_bootstrap_sessions;
CREATE POLICY sync_bootstrap_cleanup_owner_delete
  ON tsrfarm.sync_bootstrap_sessions
  FOR DELETE TO bootstrap_cleanup_owner
  USING (expires_at <= clock_timestamp());

-- SELECT ... FOR UPDATE is subject to UPDATE row-security policy as well.
-- Keep the lock capability restricted to already-expired rows.
DROP POLICY IF EXISTS sync_bootstrap_cleanup_owner_lock ON tsrfarm.sync_bootstrap_sessions;
CREATE POLICY sync_bootstrap_cleanup_owner_lock
  ON tsrfarm.sync_bootstrap_sessions
  FOR UPDATE TO bootstrap_cleanup_owner
  USING (expires_at <= clock_timestamp())
  WITH CHECK (expires_at <= clock_timestamp());

CREATE OR REPLACE FUNCTION tsrfarm.cleanup_expired_bootstrap_sessions(
  p_batch_size integer DEFAULT 100,
  p_dry_run boolean DEFAULT true
)
RETURNS TABLE (
  dry_run boolean,
  sessions_affected integer,
  items_affected bigint,
  payload_bytes_affected bigint,
  oldest_expired_age_seconds bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
BEGIN
  IF p_batch_size IS NULL OR p_batch_size NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'batch_size must be between 1 and 500'
      USING ERRCODE = '22023';
  END IF;
  IF p_dry_run IS NULL THEN
    RAISE EXCEPTION 'dry_run must be explicitly true or false'
      USING ERRCODE = '22023';
  END IF;

  IF p_dry_run THEN
    RETURN QUERY
    WITH candidates AS (
      SELECT s.id, s.item_count, s.payload_bytes, s.expires_at
      FROM tsrfarm.sync_bootstrap_sessions s
      WHERE s.expires_at <= clock_timestamp()
      ORDER BY s.expires_at, s.id
      LIMIT p_batch_size
      FOR UPDATE SKIP LOCKED
    )
    SELECT
      true,
      count(*)::integer,
      COALESCE(sum(c.item_count), 0)::bigint,
      COALESCE(sum(c.payload_bytes), 0)::bigint,
      COALESCE(floor(extract(epoch FROM (clock_timestamp() - min(c.expires_at))))::bigint, 0)::bigint
    FROM candidates c;
  ELSE
    RETURN QUERY
    WITH candidates AS (
      SELECT s.id
      FROM tsrfarm.sync_bootstrap_sessions s
      WHERE s.expires_at <= clock_timestamp()
      ORDER BY s.expires_at, s.id
      LIMIT p_batch_size
      FOR UPDATE SKIP LOCKED
    ),
    deleted AS (
      DELETE FROM tsrfarm.sync_bootstrap_sessions s
      USING candidates c
      WHERE s.id = c.id
        AND s.expires_at <= clock_timestamp()
      RETURNING s.item_count, s.payload_bytes, s.expires_at
    )
    SELECT
      false,
      count(*)::integer,
      COALESCE(sum(d.item_count), 0)::bigint,
      COALESCE(sum(d.payload_bytes), 0)::bigint,
      COALESCE(floor(extract(epoch FROM (clock_timestamp() - min(d.expires_at))))::bigint, 0)::bigint
    FROM deleted d;
  END IF;
END;
$function$;

ALTER FUNCTION tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean)
  OWNER TO bootstrap_cleanup_owner;

-- CREATE was required only to transfer function ownership; the NOLOGIN owner
-- must not retain schema DDL capability after the migration completes.
REVOKE CREATE ON SCHEMA tsrfarm FROM bootstrap_cleanup_owner;

REVOKE ALL ON FUNCTION tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean) FROM app_runtime;
REVOKE ALL ON FUNCTION tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean) FROM app_runtime_ci;
GRANT EXECUTE ON FUNCTION tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean)
  TO bootstrap_cleanup_worker;

COMMIT;
