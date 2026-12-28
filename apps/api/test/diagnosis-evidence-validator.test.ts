import test from "node:test";
import assert from "node:assert/strict";
import { validateDiagnosisEvidenceReferences } from "../src/plant-analysis/diagnosis-evidence-validator.js";

const validStage = {
  historicalStageId:"tillering",
  a2:{matchedClaims:[{claimId:"claim-1",revisionId:"revision-1"}]},
  result:{
    ruleEvaluations:[{
      ruleId:"rule-1",causeCode:"CAUSE-LEAF-SPOT",
      evidenceFor:["metric-1"],evidenceAgainst:[],sourceClaimIds:["claim-1"]
    }],
    candidates:[{
      causeCode:"CAUSE-LEAF-SPOT",ruleIds:["rule-1"],
      evidenceFor:["metric-1"],evidenceAgainst:[],
      sourceClaimIds:["claim-1"]
    }]
  }
};
function validate(stage:unknown=validStage,evidenceIds=["metric-1"]){
  return validateDiagnosisEvidenceReferences({
    canonicalEvidenceIds:evidenceIds,
    stageEvaluations:[stage]
  });
}

test("accepts candidate, rule and source references bound to canonical A1/A2 inputs",()=>{
  const result=validate();
  assert.equal(result.valid,true);
  assert.equal(result.canonicalEvidenceCount,1);
  assert.equal(result.checkedEvidenceReferences,2);
  assert.equal(result.checkedRuleReferences,1);
  assert.equal(result.checkedSourceReferences,2);
  assert.deepEqual(result.issues,[]);
});

test("rejects rule evidence IDs absent from the immutable A1 snapshot",()=>{
  const result=validate({
    ...validStage,
    result:{
      ...validStage.result,
      ruleEvaluations:[{...validStage.result.ruleEvaluations[0],evidenceFor:["invented-evidence"]}]
    }
  });
  assert.equal(result.valid,false);
  assert.ok(result.issues.some(item=>item.code==="RULE_EVIDENCE_NOT_IN_SNAPSHOT"));
});

test("rejects candidate evidence IDs absent from the immutable A1 snapshot",()=>{
  const result=validate({
    ...validStage,
    result:{
      ...validStage.result,
      candidates:[{...validStage.result.candidates[0],evidenceFor:["invented-evidence"]}]
    }
  });
  assert.equal(result.valid,false);
  assert.ok(result.issues.some(item=>item.code==="CANDIDATE_EVIDENCE_NOT_IN_SNAPSHOT"));
});

test("rejects candidate evidence not emitted by its referenced rule evaluation",()=>{
  const result=validate({
    ...validStage,
    result:{
      ...validStage.result,
      candidates:[{...validStage.result.candidates[0],evidenceFor:["metric-2"]}]
    }
  },["metric-1","metric-2"]);
  assert.equal(result.valid,false);
  assert.ok(result.issues.some(item=>item.code==="CANDIDATE_EVIDENCE_NOT_IN_RULE"));
});

test("rejects rule IDs that do not belong to the candidate cause",()=>{
  const result=validate({
    ...validStage,
    result:{
      ...validStage.result,
      candidates:[{...validStage.result.candidates[0],ruleIds:["rule-missing"]}]
    }
  });
  assert.equal(result.valid,false);
  assert.ok(result.issues.some(item=>item.code==="CANDIDATE_RULE_REFERENCE_INVALID"));
});

test("rejects source claims that were not matched by A2",()=>{
  const result=validate({
    ...validStage,
    result:{
      ...validStage.result,
      ruleEvaluations:[{...validStage.result.ruleEvaluations[0],sourceClaimIds:["claim-unmatched"]}]
    }
  });
  assert.equal(result.valid,false);
  assert.ok(result.issues.some(item=>item.code==="RULE_SOURCE_NOT_IN_A2"));
});

test("rejects candidate source claims not cited by its referenced rules",()=>{
  const result=validate({
    ...validStage,
    a2:{matchedClaims:[
      {claimId:"claim-1",revisionId:"revision-1"},
      {claimId:"claim-2",revisionId:"revision-2"}
    ]},
    result:{
      ...validStage.result,
      candidates:[{...validStage.result.candidates[0],sourceClaimIds:["claim-1","claim-2"]}]
    }
  });
  assert.equal(result.valid,false);
  assert.ok(result.issues.some(item=>item.code==="CANDIDATE_SOURCE_NOT_IN_RULE"));
});

test("rejects duplicate candidate cause codes within one historical stage",()=>{
  const result=validate({
    ...validStage,
    result:{
      ...validStage.result,
      candidates:[validStage.result.candidates[0],validStage.result.candidates[0]]
    }
  });
  assert.equal(result.valid,false);
  assert.ok(result.issues.some(item=>item.code==="CANDIDATE_DUPLICATE"));
});

test("rejects duplicate canonical evidence IDs before validating references",()=>{
  const result=validate(validStage,["metric-1","metric-1"]);
  assert.equal(result.valid,false);
  assert.equal(result.issues[0].reference,"canonicalEvidenceIds");
});

test("fails closed for malformed stage structures",()=>{
  const result=validate({historicalStageId:"tillering",result:{}});
  assert.equal(result.valid,false);
  assert.ok(result.issues.some(item=>item.code==="STAGE_RESULT_INVALID"));
});
