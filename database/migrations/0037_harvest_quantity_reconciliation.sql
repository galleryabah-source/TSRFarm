-- TSRFARM harvest quantity reconciliation invariant.
-- Net produce and rejected produce are disjoint portions of gross harvest.

BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE harvest_records
  ADD CONSTRAINT harvest_net_plus_rejected_within_gross
  CHECK (
    quantity_net IS NULL
    OR rejected_quantity IS NULL
    OR quantity_net + rejected_quantity <= quantity_gross
  );

COMMIT;
