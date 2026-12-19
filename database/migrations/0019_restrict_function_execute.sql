-- TSRFARM
-- Migration: 0019_restrict_function_execute
-- Remove PostgreSQL's default PUBLIC EXECUTE grant from application functions.
-- Only the two issuer/subject-bound identity lock functions are callable by runtime.

BEGIN;

REVOKE ALL ON FUNCTION tsrfarm.enforce_knowledge_publication_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.refresh_crop_profile_search_document() FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.record_sync_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION tsrfarm.record_observation_metric_sync_change() FROM PUBLIC;

-- Apply the same rule to future functions created by this migration owner
-- inside tsrfarm. A new function must receive an explicit reviewed grant.
ALTER DEFAULT PRIVILEGES IN SCHEMA tsrfarm
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

COMMIT;
