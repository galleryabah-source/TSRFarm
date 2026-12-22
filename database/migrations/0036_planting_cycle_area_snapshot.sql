-- Preserve the plot area basis used when each planting cycle begins.
-- Historical cycles are intentionally left NULL: their planting-time area cannot
-- be reconstructed safely from the plot's current mutable area.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE planting_cycles
  ADD COLUMN plot_area_value_snapshot numeric(14,4),
  ADD COLUMN plot_area_unit_snapshot text,
  ADD CONSTRAINT planting_cycles_area_snapshot_pair_check CHECK (
    (plot_area_value_snapshot IS NULL AND plot_area_unit_snapshot IS NULL)
    OR (
      plot_area_value_snapshot IS NOT NULL
      AND plot_area_value_snapshot > 0
      AND plot_area_unit_snapshot IS NOT NULL
      AND plot_area_unit_snapshot IN ('m2','ha','acre')
    )
  );

CREATE FUNCTION prevent_planting_cycle_area_snapshot_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm
AS $$
BEGIN
  IF OLD.plot_area_value_snapshot IS DISTINCT FROM NEW.plot_area_value_snapshot
    OR OLD.plot_area_unit_snapshot IS DISTINCT FROM NEW.plot_area_unit_snapshot THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'Planting-cycle plot area snapshot is immutable';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION prevent_planting_cycle_area_snapshot_change() FROM PUBLIC;

CREATE TRIGGER planting_cycles_area_snapshot_immutable
BEFORE UPDATE OF plot_area_value_snapshot, plot_area_unit_snapshot
ON planting_cycles
FOR EACH ROW
EXECUTE FUNCTION prevent_planting_cycle_area_snapshot_change();

COMMIT;
