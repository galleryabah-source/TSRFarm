-- Migration 0046: bind each costing allocation method to its canonical denominator source.
-- Existing invalid combinations fail the preflight; no historical rule is silently rewritten.

BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM production_costing_policy_rules
    WHERE NOT (
      (allocation_method='direct_source'
        AND denominator_source='none' AND denominator_unit IS NULL)
      OR (allocation_method='cultivated_area'
        AND denominator_source='plot_area_snapshot' AND denominator_unit IS NOT NULL)
      OR (allocation_method='labor_time'
        AND denominator_source='recorded_labor_entries' AND denominator_unit IS NOT NULL)
      OR (allocation_method='machine_time'
        AND denominator_source='recorded_machine_usage' AND denominator_unit IS NOT NULL)
      OR (allocation_method='accepted_output_quantity'
        AND denominator_source='accepted_harvest_quantity' AND denominator_unit IS NOT NULL)
      OR (allocation_method='joint_output'
        AND denominator_source='accepted_harvest_quantity' AND denominator_unit IS NOT NULL)
    )
  ) THEN
    RAISE EXCEPTION
      'Existing production costing rules contain method/denominator mismatches; review them before applying migration 0046';
  END IF;
END;
$$;

ALTER TABLE production_costing_policy_rules
  DROP CONSTRAINT production_costing_policy_rules_check;

ALTER TABLE production_costing_policy_rules
  ADD CONSTRAINT production_costing_policy_rules_method_denominator_check
  CHECK (
    (allocation_method='direct_source'
      AND denominator_source='none' AND denominator_unit IS NULL)
    OR (allocation_method='cultivated_area'
      AND denominator_source='plot_area_snapshot' AND denominator_unit IS NOT NULL)
    OR (allocation_method='labor_time'
      AND denominator_source='recorded_labor_entries' AND denominator_unit IS NOT NULL)
    OR (allocation_method='machine_time'
      AND denominator_source='recorded_machine_usage' AND denominator_unit IS NOT NULL)
    OR (allocation_method='accepted_output_quantity'
      AND denominator_source='accepted_harvest_quantity' AND denominator_unit IS NOT NULL)
    OR (allocation_method='joint_output'
      AND denominator_source='accepted_harvest_quantity' AND denominator_unit IS NOT NULL)
  );

COMMIT;
