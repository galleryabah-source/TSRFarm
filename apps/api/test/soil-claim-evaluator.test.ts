import assert from "node:assert/strict";
import test from "node:test";
import {evaluateSoilClaims} from "../src/agronomy/soil-claim-evaluator.js";

const measurement=(overrides:Record<string,unknown>={})=>({
 id:"measurement-1",parameter_code:"ph_water",numeric_value:5.2,unit:"pH",
 result_quality:"reported",...overrides
});
const claim=(overrides:Record<string,unknown>={})=>({
 id:"claim-1",claim_type:"range",statement:"Rentang pH tanah yang telah ditinjau secara agronomi.",
 range_min:5.5,range_max:6.5,unit_code:"pH",risk_class:"low",
 applicability:{soil_parameter_code:"ph_water"},crop_variety_id:null,growth_stage_id:null,...overrides
});

test("evaluates below, within and above only for explicit parameter/unit matches",()=>{
 assert.equal(evaluateSoilClaims([measurement()], [claim()])[0]?.status,"below_claimed_range");
 assert.equal(evaluateSoilClaims([measurement({numeric_value:6})],[claim()])[0]?.status,"within_claimed_range");
 assert.equal(evaluateSoilClaims([measurement({numeric_value:7})],[claim()])[0]?.status,"above_claimed_range");
});

test("does not infer a parameter mapping or convert incompatible units",()=>{
 assert.deepEqual(evaluateSoilClaims([measurement()],[claim({applicability:{}})]),[]);
 assert.deepEqual(evaluateSoilClaims([measurement()],[claim({unit_code:"mg/kg"})]),[]);
});

test("ignores unreported, estimated and non-numeric measurements",()=>{
 assert.deepEqual(evaluateSoilClaims([measurement({result_quality:"estimated"})],[claim()]),[]);
 assert.deepEqual(evaluateSoilClaims([measurement({numeric_value:"not-a-number"})],[claim()]),[]);
});

test("ignores non-range claims and invalid or empty numeric ranges",()=>{
 assert.deepEqual(evaluateSoilClaims([measurement()],[claim({claim_type:"recommendation"})]),[]);
 assert.deepEqual(evaluateSoilClaims([measurement()],[claim({range_min:null,range_max:null})]),[]);
 assert.deepEqual(evaluateSoilClaims([measurement()],[claim({range_min:8,range_max:4})]),[]);
});

test("reports comparison only and never creates a fertilizer dose or treatment",()=>{
 const result=evaluateSoilClaims([measurement()],[claim()]);
 assert.equal(result.length,1);
 assert.equal(result[0]?.comparisonBasis,"exact_parameter_and_unit_match");
 assert.equal("fertilizerDose" in (result[0]??{}),false);
 assert.equal("treatment" in (result[0]??{}),false);
});
