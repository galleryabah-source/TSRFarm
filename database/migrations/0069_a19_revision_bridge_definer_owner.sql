-- TSRFARM migration 0069: isolate the A19 SECURITY DEFINER trigger owner.
-- The owner is a non-login capability with only the reads and append required
-- to create a tenant-scoped immutable revision bridge after an audit insert.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_plant_analysis_bridge_writer') THEN
    CREATE ROLE app_plant_analysis_bridge_writer
      NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END;
$role$;

ALTER ROLE app_plant_analysis_bridge_writer
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

GRANT USAGE ON SCHEMA tsrfarm TO app_plant_analysis_bridge_writer;

GRANT SELECT ON TABLE
  tsrfarm.plant_analysis_advisory_followup_evaluations,
  tsrfarm.plant_analysis_verification_audits
TO app_plant_analysis_bridge_writer;

GRANT SELECT, INSERT ON TABLE
  tsrfarm.plant_analysis_verification_revision_bridges
TO app_plant_analysis_bridge_writer;

GRANT EXECUTE ON FUNCTION
  tsrfarm.plant_analysis_verification_audit_sha256(jsonb)
TO app_plant_analysis_bridge_writer;

ALTER FUNCTION tsrfarm.link_plant_analysis_verification_revision_bridge_after_audit()
  OWNER TO app_plant_analysis_bridge_writer;

REVOKE ALL ON FUNCTION
  tsrfarm.link_plant_analysis_verification_revision_bridge_after_audit()
FROM PUBLIC;

COMMIT;
