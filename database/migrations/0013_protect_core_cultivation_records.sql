-- TSRFarm
-- Migration: 0013_protect_core_cultivation_records
-- Core farm and cultivation records are lifecycle-managed. Runtime APIs use
-- status transitions/archive semantics; hard deletion is reserved for a
-- separately controlled maintenance/migration identity.

BEGIN;

SET LOCAL search_path TO tsrfarm;

REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON farms, plots, planting_cycles FROM app_runtime;

COMMIT;
