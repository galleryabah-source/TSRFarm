-- TSRFARM migration 0070: isolate A3 rule-governance SECURITY DEFINER triggers.
-- The capability role is non-login and receives only the reads, row-lock
-- capability, and lifecycle append rights used by the five trigger functions.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $role$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'app_plant_analysis_rule_guard'
  ) THEN
    CREATE ROLE app_plant_analysis_rule_guard
      NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
END;
$role$;

ALTER ROLE app_plant_analysis_rule_guard
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;

GRANT USAGE ON SCHEMA tsrfarm TO app_plant_analysis_rule_guard;

GRANT SELECT ON TABLE
  tsrfarm.plant_analysis_rule_sets,
  tsrfarm.plant_analysis_rule_set_revisions,
  tsrfarm.plant_analysis_rule_revision_sources,
  tsrfarm.plant_analysis_rule_reviews,
  tsrfarm.plant_analysis_rule_fixtures,
  tsrfarm.approved_plant_health_evidence
TO app_plant_analysis_rule_guard;

-- The publication transition uses SELECT ... FOR UPDATE on the parent rule set.
-- PostgreSQL requires UPDATE privilege for that row lock; column scope is limited
-- to the immutable identity key and the function never changes the row.
GRANT UPDATE (id) ON TABLE tsrfarm.plant_analysis_rule_sets
TO app_plant_analysis_rule_guard;

GRANT INSERT ON TABLE
  tsrfarm.plant_analysis_rule_lifecycle_events,
  tsrfarm.maintenance_audit_events
TO app_plant_analysis_rule_guard;

DO $sequence_grant$
DECLARE
  sequence_name text;
BEGIN
  sequence_name := pg_get_serial_sequence('tsrfarm.maintenance_audit_events', 'id');
  IF sequence_name IS NULL THEN
    RAISE EXCEPTION 'Could not resolve maintenance audit identity sequence for A3 lifecycle trigger';
  END IF;
  EXECUTE format(
    'GRANT USAGE, SELECT ON SEQUENCE %s TO app_plant_analysis_rule_guard',
    sequence_name
  );
END
$sequence_grant$;

GRANT CREATE ON SCHEMA tsrfarm TO app_plant_analysis_rule_guard;

ALTER FUNCTION tsrfarm.guard_plant_analysis_rule_set_identity()
  OWNER TO app_plant_analysis_rule_guard;
ALTER FUNCTION tsrfarm.guard_plant_analysis_rule_revision()
  OWNER TO app_plant_analysis_rule_guard;
ALTER FUNCTION tsrfarm.guard_plant_analysis_rule_review()
  OWNER TO app_plant_analysis_rule_guard;
ALTER FUNCTION tsrfarm.guard_plant_analysis_rule_child_mutation()
  OWNER TO app_plant_analysis_rule_guard;
ALTER FUNCTION tsrfarm.record_plant_analysis_rule_lifecycle_event()
  OWNER TO app_plant_analysis_rule_guard;

REVOKE CREATE ON SCHEMA tsrfarm FROM app_plant_analysis_rule_guard;

REVOKE ALL ON FUNCTION tsrfarm.guard_plant_analysis_rule_set_identity() FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.guard_plant_analysis_rule_revision() FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.guard_plant_analysis_rule_review() FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.guard_plant_analysis_rule_child_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.record_plant_analysis_rule_lifecycle_event() FROM PUBLIC;

COMMIT;
