export type SoilMeasurement = {
  id: string;
  parameter_code: string;
  numeric_value: number | string;
  unit: string;
  result_quality: string;
};

export type ApprovedSoilClaim = {
  id: string;
  claim_type: string;
  statement: string;
  range_min: number | string | null;
  range_max: number | string | null;
  unit_code: string | null;
  risk_class: string;
  applicability: Record<string, unknown>;
  crop_variety_id: string | null;
  growth_stage_id: string | null;
};

export type SoilClaimEvaluation = {
  measurementId: string;
  claimId: string;
  parameterCode: string;
  status: "below_claimed_range" | "within_claimed_range" | "above_claimed_range";
  observedValue: number;
  unit: string;
  claimedMinimum: number | null;
  claimedMaximum: number | null;
  claimStatement: string;
  riskClass: string;
  comparisonBasis: "exact_parameter_and_unit_match";
};

const finite = (value: number | string | null): number | null => {
  if (value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Compares only explicitly linked, approved numeric range claims.
 * Knowledge editors must set applicability.soil_parameter_code to the exact
 * soil_test_results.parameter_code. Units must match byte-for-byte; no
 * conversion or inferred nutrient diagnosis is performed.
 */
export function evaluateSoilClaims(
  measurements: SoilMeasurement[],
  claims: ApprovedSoilClaim[]
): SoilClaimEvaluation[] {
  const evaluations: SoilClaimEvaluation[] = [];
  for (const measurement of measurements) {
    if (measurement.result_quality !== "reported") continue;
    const observed = finite(measurement.numeric_value);
    if (observed === null) continue;

    for (const claim of claims) {
      if (claim.claim_type !== "range") continue;
      if (claim.applicability?.soil_parameter_code !== measurement.parameter_code) continue;
      if (!claim.unit_code || claim.unit_code !== measurement.unit) continue;

      const minimum = finite(claim.range_min);
      const maximum = finite(claim.range_max);
      if (minimum === null && maximum === null) continue;
      if (minimum !== null && maximum !== null && minimum > maximum) continue;

      const status = minimum !== null && observed < minimum
        ? "below_claimed_range"
        : maximum !== null && observed > maximum
          ? "above_claimed_range"
          : "within_claimed_range";

      evaluations.push({
        measurementId: measurement.id,
        claimId: claim.id,
        parameterCode: measurement.parameter_code,
        status,
        observedValue: observed,
        unit: measurement.unit,
        claimedMinimum: minimum,
        claimedMaximum: maximum,
        claimStatement: claim.statement,
        riskClass: claim.risk_class,
        comparisonBasis: "exact_parameter_and_unit_match"
      });
    }
  }
  return evaluations;
}
