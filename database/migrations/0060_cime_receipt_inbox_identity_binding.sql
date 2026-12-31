-- TSRFARM
-- Migration: 0058_cime_receipt_inbox_identity_binding
-- Bind every completion receipt to the exact inbox event identity.

BEGIN;

ALTER TABLE tsrfarm.cime_consumer_inbox
  ADD CONSTRAINT cime_consumer_inbox_identity_triplet_unique
  UNIQUE (id, event_id, idempotency_key);

ALTER TABLE tsrfarm.cime_care_task_completion_receipts
  ADD CONSTRAINT cime_care_task_receipt_inbox_identity_fk
  FOREIGN KEY (inbox_id, event_id, idempotency_key)
  REFERENCES tsrfarm.cime_consumer_inbox (id, event_id, idempotency_key)
  ON DELETE RESTRICT;

COMMENT ON CONSTRAINT cime_care_task_receipt_inbox_identity_fk
  ON tsrfarm.cime_care_task_completion_receipts IS
  'Ensures a completion receipt references the same event ID and idempotency key persisted by its inbox row.';

COMMIT;
