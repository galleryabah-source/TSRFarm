-- TSRFARM
-- Migration: 0022_isolate_published_encyclopedia_view_owner
-- Give the curated public read model a dedicated non-login, read-only owner.
-- The API runtime can query the published view without direct access to curation tables.

BEGIN;

DO $create_reader_role$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'app_encyclopedia_reader'
  ) THEN
    CREATE ROLE app_encyclopedia_reader NOLOGIN;
  END IF;
END;
$create_reader_role$;

ALTER ROLE app_encyclopedia_reader
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

-- This identity is deliberately isolated: it is not a general platform or API
-- principal and receives no inherited role memberships.
REVOKE ALL ON SCHEMA tsrfarm FROM app_encyclopedia_reader;
GRANT USAGE ON SCHEMA tsrfarm TO app_encyclopedia_reader;

REVOKE ALL PRIVILEGES ON TABLE
  tsrfarm.crops,
  tsrfarm.crop_profiles,
  tsrfarm.crop_profile_sources,
  tsrfarm.knowledge_sources
FROM app_encyclopedia_reader;

GRANT SELECT ON TABLE
  tsrfarm.crops,
  tsrfarm.crop_profiles,
  tsrfarm.crop_profile_sources,
  tsrfarm.knowledge_sources
TO app_encyclopedia_reader;

-- PostgreSQL views normally evaluate underlying relation permissions as their
-- owner. Make that boundary explicit, prevent runtime predicate pushdown from
-- bypassing the published-row filter, and remove the schema CREATE grant after
-- transferring ownership. The role can read source rows but cannot curate them.
GRANT CREATE ON SCHEMA tsrfarm TO app_encyclopedia_reader;
ALTER VIEW tsrfarm.published_crop_encyclopedia
  SET (security_barrier = true, security_invoker = false);
ALTER VIEW tsrfarm.published_crop_encyclopedia
  OWNER TO app_encyclopedia_reader;
REVOKE CREATE ON SCHEMA tsrfarm FROM app_encyclopedia_reader;

GRANT SELECT ON TABLE tsrfarm.published_crop_encyclopedia TO app_runtime;

COMMIT;
