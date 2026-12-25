-- Add per-plot boundary revision for optimistic concurrency.
-- Metadata-only plot updates do not change this revision.
BEGIN;
SET LOCAL search_path TO tsrfarm, public;
ALTER TABLE plots
  ADD COLUMN boundary_revision BIGINT NOT NULL DEFAULT 0;
ALTER TABLE plots
  ADD CONSTRAINT plots_boundary_revision_nonnegative
  CHECK (boundary_revision >= 0);
COMMENT ON COLUMN plots.boundary_revision IS
  'Monotonic revision for the authoritative plot boundary only; increments once per committed geometry change.';
COMMIT;
