-- TSRFARM
-- Migration: 0055_revoke_runtime_hard_delete
-- Tenant records use lifecycle transitions, archival and append-only evidence.
-- Ordinary API runtime has no hard-delete use case; destructive maintenance
-- remains available only to a separately controlled migration/maintenance role.

BEGIN;

SET LOCAL search_path TO tsrfarm;

-- Revoke any earlier broad grants, including the initial foundation grant on
-- tenants and tenant_memberships. This applies to current tables and views;
-- later migrations must grant only the exact operations they require.
REVOKE DELETE ON ALL TABLES IN SCHEMA tsrfarm FROM app_runtime;

COMMIT;
