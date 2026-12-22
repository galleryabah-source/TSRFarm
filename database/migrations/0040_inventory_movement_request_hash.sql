-- Preserve semantic idempotency for manual inventory corrections.
-- Existing receipt and sale movements receive a neutral legacy fingerprint;
-- new adjustment/waste writes supply their canonical request hash.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE inventory_movements
  ADD COLUMN request_hash char(64) NOT NULL DEFAULT repeat('0',64)
  CHECK (request_hash ~ '^[0-9a-f]{64}$');

COMMIT;
