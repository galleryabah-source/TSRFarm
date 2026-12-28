import test from "node:test";
import assert from "node:assert/strict";
import { matchPlantHealthClaims, type ApplicabilityContext, type GovernedPlantHealthClaim } from "../src/plant-analysis/applicability-matcher.js";

const context: ApplicabilityContext = {
  cropId: "crop-rice",
  varietyId: "variety-ir64",
  historicalStageId: "stage-tillering",
  countryCode: "ID",
  regionCode: null,
  cultivationSystem: "open_field",
  soilContext: null,
  climateContext: null,
  asOfDate: "2026-12-28"
};

function claim(overrides: Partial<GovernedPlantHealthClaim> = {}): GovernedPlantHealthClaim {
  return {
    claimId: "claim-1", revisionId: "revision-1", cropId: "crop-rice",
    varietyId: null, growthStageId: null, countryCode: null, regionCode: null,
    cultivationSystem: null, soilContext: null, climateContext: null,
    claimValidFrom: null, claimValidUntil: null, effectiveFrom: null, effectiveUntil: null,
    citations: [{ relationship: "supports" }],
    ...overrides
  };
}

test("matches exact crop and labels unspecified dimensions as broader scope", () => {
  const result = matchPlantHealthClaims(context, [claim()]);
  assert.equal(result.coverage.status, "matched");
  assert.deepEqual(result.matchedClaims[0].matchedDimensions, ["crop"]);
  assert.ok(result.matchedClaims[0].broaderScopeDimensions.includes("historical_stage"));
  assert.equal(result.matchingContext.regionMatchingAvailable, false);
});

test("requires known exact historical stage and never substitutes current cycle stage", () => {
  const result = matchPlantHealthClaims({ ...context, historicalStageId: null }, [
    claim({ growthStageId: "stage-tillering" })
  ]);
  assert.equal(result.coverage.status, "no_eligible_knowledge");
  assert.equal(result.excludedClaims[0].reason, "stage_unknown");
});

test("rejects mismatched crop, variety, country and cultivation system", () => {
  const claims = [
    claim({ cropId: "crop-maize" }),
    claim({ varietyId: "variety-ciherang" }),
    claim({ countryCode: "MY" }),
    claim({ cultivationSystem: "greenhouse" })
  ];
  const result = matchPlantHealthClaims(context, claims);
  assert.deepEqual(result.excludedClaims.map(item => item.reason), [
    "crop_mismatch", "variety_mismatch", "country_mismatch", "cultivation_mismatch"
  ]);
});

test("does not infer a canonical region from free-text province or regency", () => {
  const result = matchPlantHealthClaims(context, [claim({ regionCode: "ID-JB" })]);
  assert.equal(result.excludedClaims[0].reason, "region_unknown");
});

test("uses explicit snapshot date for inclusive validity boundaries", () => {
  const result = matchPlantHealthClaims(context, [
    claim({ claimValidFrom: "2026-12-28", claimValidUntil: "2026-12-28", effectiveFrom: "2026-12-28", effectiveUntil: "2026-12-28" })
  ]);
  assert.equal(result.coverage.status, "matched");
});

test("excludes claims outside their validity interval", () => {
  const result = matchPlantHealthClaims(context, [
    claim({ claimValidFrom: "2026-12-29" }),
    claim({ effectiveUntil: "2026-12-27" })
  ]);
  assert.deepEqual(result.excludedClaims.map(item => item.reason), ["not_yet_effective", "expired"]);
});

test("preserves contradictory citations and marks conflict instead of ranking claims", () => {
  const result = matchPlantHealthClaims(context, [
    claim({ citations: [{ relationship: "supports" }, { relationship: "contradicts" }] })
  ]);
  assert.equal(result.coverage.status, "knowledge_conflict");
  assert.equal(result.matchedClaims[0].citations.length, 2);
});

test("rejects a candidate without a supporting citation", () => {
  const result = matchPlantHealthClaims(context, [
    claim({ citations: [{ relationship: "contextualizes" }] })
  ]);
  assert.equal(result.excludedClaims[0].reason, "no_supporting_citation");
});

test("rejects invalid snapshot dates", () => {
  assert.throws(() => matchPlantHealthClaims({ ...context, asOfDate: "2026-02-30" }, []), /asOfDate/);
});
