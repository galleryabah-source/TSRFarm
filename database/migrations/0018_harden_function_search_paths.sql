-- TSRFARM
-- Migration: 0018_harden_function_search_paths
-- Explicitly place pg_temp last for trigger and SECURITY DEFINER functions.
-- An omitted pg_temp entry is implicitly searched first by PostgreSQL.

BEGIN;

ALTER FUNCTION tsrfarm.enforce_knowledge_publication_guard()
  SET search_path = pg_catalog, tsrfarm, pg_temp;

ALTER FUNCTION tsrfarm.refresh_crop_profile_search_document()
  SET search_path = pg_catalog, tsrfarm, pg_temp;

ALTER FUNCTION tsrfarm.record_sync_change()
  SET search_path = pg_catalog, tsrfarm, pg_temp;

ALTER FUNCTION tsrfarm.record_observation_metric_sync_change()
  SET search_path = pg_catalog, tsrfarm, pg_temp;

ALTER FUNCTION tsrfarm.lock_active_tenant_membership(uuid, uuid)
  SET search_path = pg_catalog, tsrfarm, pg_temp;

ALTER FUNCTION tsrfarm.lock_active_app_user(text, text)
  SET search_path = pg_catalog, tsrfarm, pg_temp;

COMMIT;
