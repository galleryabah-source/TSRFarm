-- TSRFARM
-- Migration: 0019_restrict_function_execute
-- Remove PostgreSQL's default PUBLIC EXECUTE grant from application functions.
-- Only the two issuer/subject-bound identity lock functions are callable by runtime.

BEGIN;

REVOKE ALL ON FUNCTION tsrfarm.enforce_knowledge_publication_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.refresh_crop_profile_search_document() FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.record_sync_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.record_observation_metric_sync_change() FROM PUBLIC;

-- PostgreSQL's built-in global default EXECUTE grant is not safely
-- revocable per schema. Keep this migration scoped to the four existing
-- trigger functions; CI rejects every future function until its ACL is reviewed
-- and an explicit REVOKE/GRANT is included in its migration.

COMMIT;
