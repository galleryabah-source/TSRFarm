-- TSRFARM harvest quantity reconciliation.
-- Net output and rejected output are disjoint parts of gross harvest.

BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE harvest_records
  ADD CONSTRAINT harvest_quantity_breakdown_within_gross
  CHECK (
    quantity_net IS NULL
    OR rejected_quantity IS NULL
    OR quantity_net + rejected_quantity <= quantity_gross
  );

COMMIT;
