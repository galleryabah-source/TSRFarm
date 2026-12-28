export type ApplicabilityContext = {
  cropId: string;
  varietyId: string | null;
  historicalStageId: string | null;
  countryCode: string | null;
  regionCode: string | null;
  cultivationSystem: string | null;
  soilContext: string | null;
  climateContext: string | null;
  asOfDate: string;
};

export type GovernedPlantHealthClaim = {
  claimId: string;
  revisionId: string;
  cropId: string;
  varietyId: string | null;
  growthStageId: string | null;
  countryCode: string | null;
  regionCode: string | null;
  cultivationSystem: string | null;
  soilContext: string | null;
  climateContext: string | null;
  claimValidFrom: string | null;
  claimValidUntil: string | null;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
  citations: Array<{ relationship: "supports" | "contradicts" | "contextualizes" | string }>;
};

export type ClaimMatch = {
  claimId: string;
  revisionId: string;
  specificity: "crop" | "variety" | "stage" | "geography" | "cultivation" | "soil_climate";
  matchedDimensions: string[];
  broaderScopeDimensions: string[];
  citations: GovernedPlantHealthClaim["citations"];
};

export type ClaimExclusion = {
  claimId: string;
  reason: "crop_mismatch" | "variety_unknown" | "variety_mismatch" |
    "stage_unknown" | "stage_mismatch" | "country_unknown" | "country_mismatch" |
    "region_unknown" | "region_mismatch" | "cultivation_unknown" |
    "cultivation_mismatch" | "soil_context_unknown" | "soil_context_mismatch" |
    "climate_context_unknown" | "climate_context_mismatch" |
    "not_yet_effective" | "expired" | "no_supporting_citation";
  dimension: string;
};

export type ApplicabilityResult = {
  asOfDate: string;
  matchedClaims: ClaimMatch[];
  excludedClaims: ClaimExclusion[];
  matchingContext: {
    knownDimensions: string[];
    missingDimensions: string[];
    regionMatchingAvailable: boolean;
  };
  coverage: {
    candidateCount: number;
    matchedCount: number;
    excludedCount: number;
    hasKnowledgeConflict: boolean;
    status: "matched" | "no_eligible_knowledge" | "knowledge_conflict";
  };
};

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
function validDate(value: string): boolean {
  if (!datePattern.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}
function compareDate(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function exclusion(claim: GovernedPlantHealthClaim, reason: ClaimExclusion["reason"], dimension: string): ClaimExclusion {
  return { claimId: claim.claimId, reason, dimension };
}

/**
 * Exact, deterministic applicability evaluation. Null claim dimensions are broad
 * scope; null context dimensions cannot satisfy a claim that requires that dimension.
 * The function does not infer geographic codes from free-text address labels.
 */
export function matchPlantHealthClaims(
  context: ApplicabilityContext,
  claims: GovernedPlantHealthClaim[]
): ApplicabilityResult {
  if (!validDate(context.asOfDate)) throw new Error("asOfDate must be a valid ISO calendar date");

  const knownDimensions = ["crop"];
  const missingDimensions: string[] = [];
  if (context.varietyId) knownDimensions.push("variety"); else missingDimensions.push("variety");
  if (context.historicalStageId) knownDimensions.push("historical_stage"); else missingDimensions.push("historical_stage");
  if (context.countryCode) knownDimensions.push("country"); else missingDimensions.push("country");
  if (context.regionCode) knownDimensions.push("region"); else missingDimensions.push("region");
  if (context.cultivationSystem) knownDimensions.push("cultivation_system"); else missingDimensions.push("cultivation_system");
  if (context.soilContext) knownDimensions.push("soil_context"); else missingDimensions.push("soil_context");
  if (context.climateContext) knownDimensions.push("climate_context"); else missingDimensions.push("climate_context");

  const matchedClaims: ClaimMatch[] = [];
  const excludedClaims: ClaimExclusion[] = [];

  for (const claim of claims) {
    if (claim.cropId !== context.cropId) {
      excludedClaims.push(exclusion(claim, "crop_mismatch", "crop"));
      continue;
    }
    if (claim.varietyId && !context.varietyId) {
      excludedClaims.push(exclusion(claim, "variety_unknown", "variety"));
      continue;
    }
    if (claim.varietyId && claim.varietyId !== context.varietyId) {
      excludedClaims.push(exclusion(claim, "variety_mismatch", "variety"));
      continue;
    }
    if (claim.growthStageId && !context.historicalStageId) {
      excludedClaims.push(exclusion(claim, "stage_unknown", "historical_stage"));
      continue;
    }
    if (claim.growthStageId && claim.growthStageId !== context.historicalStageId) {
      excludedClaims.push(exclusion(claim, "stage_mismatch", "historical_stage"));
      continue;
    }
    if (claim.countryCode && !context.countryCode) {
      excludedClaims.push(exclusion(claim, "country_unknown", "country"));
      continue;
    }
    if (claim.countryCode && claim.countryCode !== context.countryCode) {
      excludedClaims.push(exclusion(claim, "country_mismatch", "country"));
      continue;
    }
    if (claim.regionCode && !context.regionCode) {
      excludedClaims.push(exclusion(claim, "region_unknown", "region"));
      continue;
    }
    if (claim.regionCode && claim.regionCode !== context.regionCode) {
      excludedClaims.push(exclusion(claim, "region_mismatch", "region"));
      continue;
    }
    if (claim.cultivationSystem && !context.cultivationSystem) {
      excludedClaims.push(exclusion(claim, "cultivation_unknown", "cultivation_system"));
      continue;
    }
    if (claim.cultivationSystem && claim.cultivationSystem !== context.cultivationSystem) {
      excludedClaims.push(exclusion(claim, "cultivation_mismatch", "cultivation_system"));
      continue;
    }
    if (claim.soilContext && !context.soilContext) {
      excludedClaims.push(exclusion(claim, "soil_context_unknown", "soil_context"));
      continue;
    }
    if (claim.soilContext && claim.soilContext !== context.soilContext) {
      excludedClaims.push(exclusion(claim, "soil_context_mismatch", "soil_context"));
      continue;
    }
    if (claim.climateContext && !context.climateContext) {
      excludedClaims.push(exclusion(claim, "climate_context_unknown", "climate_context"));
      continue;
    }
    if (claim.climateContext && claim.climateContext !== context.climateContext) {
      excludedClaims.push(exclusion(claim, "climate_context_mismatch", "climate_context"));
      continue;
    }

    const starts = [claim.claimValidFrom, claim.effectiveFrom].filter((value): value is string => value !== null);
    const ends = [claim.claimValidUntil, claim.effectiveUntil].filter((value): value is string => value !== null);
    if (starts.some(start => compareDate(context.asOfDate, start) < 0)) {
      excludedClaims.push(exclusion(claim, "not_yet_effective", "effective_date"));
      continue;
    }
    if (ends.some(end => compareDate(context.asOfDate, end) > 0)) {
      excludedClaims.push(exclusion(claim, "expired", "effective_date"));
      continue;
    }
    if (!claim.citations.some(citation => citation.relationship === "supports")) {
      excludedClaims.push(exclusion(claim, "no_supporting_citation", "source_lineage"));
      continue;
    }

    const matchedDimensions = ["crop"];
    const broaderScopeDimensions: string[] = [];
    if (claim.varietyId) matchedDimensions.push("variety"); else broaderScopeDimensions.push("variety");
    if (claim.growthStageId) matchedDimensions.push("historical_stage"); else broaderScopeDimensions.push("historical_stage");
    if (claim.countryCode) matchedDimensions.push("country"); else broaderScopeDimensions.push("country");
    if (claim.regionCode) matchedDimensions.push("region"); else broaderScopeDimensions.push("region");
    if (claim.cultivationSystem) matchedDimensions.push("cultivation_system"); else broaderScopeDimensions.push("cultivation_system");
    if (claim.soilContext) matchedDimensions.push("soil_context"); else broaderScopeDimensions.push("soil_context");
    if (claim.climateContext) matchedDimensions.push("climate_context"); else broaderScopeDimensions.push("climate_context");

    const specificity = claim.regionCode ? "geography"
      : claim.countryCode ? "geography"
      : claim.growthStageId ? "stage"
      : claim.varietyId ? "variety"
      : claim.cultivationSystem ? "cultivation"
      : claim.soilContext || claim.climateContext ? "soil_climate" : "crop";

    matchedClaims.push({
      claimId: claim.claimId,
      revisionId: claim.revisionId,
      specificity,
      matchedDimensions,
      broaderScopeDimensions,
      citations: claim.citations
    });
  }

  const hasKnowledgeConflict = matchedClaims.some(match =>
    match.citations.some(citation => citation.relationship === "contradicts")
  );
  const status = hasKnowledgeConflict ? "knowledge_conflict"
    : matchedClaims.length ? "matched" : "no_eligible_knowledge";

  return {
    asOfDate: context.asOfDate,
    matchedClaims,
    excludedClaims,
    matchingContext: {
      knownDimensions,
      missingDimensions,
      regionMatchingAvailable: context.regionCode !== null
    },
    coverage: {
      candidateCount: claims.length,
      matchedCount: matchedClaims.length,
      excludedCount: excludedClaims.length,
      hasKnowledgeConflict,
      status
    }
  };
}
