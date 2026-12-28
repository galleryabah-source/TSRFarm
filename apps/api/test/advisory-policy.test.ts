import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAdvisoryPolicy } from "../src/plant-analysis/advisory-policy.js";

const hash="a".repeat(64);
const run={
  id:"run-1",
  resultSha256:hash,
  result:{
    evidenceValidation:{contractVersion:"a5-evidence-validation-v1",valid:true},
    stageEvaluations:[{result:{candidates:[
      {causeCode:"LEAF-SPOT",status:"supported",evidenceFor:["obs-1"],evidenceAgainst:[]}
    ]}}]
  }
} satisfies Parameters<typeof evaluateAdvisoryPolicy>[0]["run"];
const review={
  id:"review-1",
  reviewedResultSha256:hash,
  reviewSha256:"b".repeat(64),
  decision:"differential_accepted" as const,
  candidateCodes:["LEAF-SPOT"],
  evidenceIds:["obs-1"]
};
const evaluate=(overrides:Partial<Parameters<typeof evaluateAdvisoryPolicy>[0]>={})=>
  evaluateAdvisoryPolicy({run,review,riskClass:"R0",action:"explain_evidence",...overrides});

test("allows R0 explanation only after valid A5 and hash-bound A4 acceptance",()=>{
  const result=evaluate();
  assert.equal(result.eligible,true);
  assert.deepEqual(result.issues,[]);
});

test("allows R1 observation after A4 differential acceptance",()=>{
  const result=evaluate({riskClass:"R1",action:"request_observation"});
  assert.equal(result.eligible,true);
});

test("fails closed when A5 validation is missing or invalid",()=>{
  const result=evaluate({run:{...run,result:{...run.result,evidenceValidation:{contractVersion:"a5-evidence-validation-v1",valid:false}}}});
  assert.equal(result.eligible,false);
  assert.ok(result.issues.includes("A5_VALIDATION_MISSING_OR_INVALID"));
});

test("requires A4 review and exact result hash binding",()=>{
  const missing=evaluate({review:null});
  assert.ok(missing.issues.includes("A4_REVIEW_MISSING"));
  const mismatch=evaluate({review:{...review,reviewedResultSha256:"c".repeat(64)}});
  assert.ok(mismatch.issues.includes("A4_REVIEW_HASH_MISMATCH"));
});

test("rejects malformed A4 review hash",()=>{
  const result=evaluate({review:{...review,reviewSha256:"bad"}});
  assert.ok(result.issues.includes("A4_REVIEW_HASH_INVALID"));
});

test("blocks R2, R3 and unknown risk classes",()=>{
  for(const riskClass of ["R2","R3","unknown",null]){
    const result=evaluate({riskClass});
    assert.equal(result.eligible,false);
    assert.ok(result.issues.includes(riskClass===null||riskClass==="unknown"?"RISK_CLASS_UNKNOWN":"RISK_CLASS_NOT_ENABLED"));
  }
});

test("permits R4 escalation only when A4 review escalated the case",()=>{
  const escalated={...review,decision:"escalated_for_expert" as const};
  const result=evaluate({review:escalated,riskClass:"R4",action:"escalate_to_competent_authority"});
  assert.equal(result.eligible,true);
  const blocked=evaluate({riskClass:"R4",action:"escalate_to_competent_authority"});
  assert.ok(blocked.issues.includes("ACTION_NOT_ALLOWED_FOR_REVIEW"));
});

test("R4 escalated review cannot be downgraded to an ordinary expert-request action",()=>{
  const result=evaluate({
    review:{...review,decision:"escalated_for_expert" as const},
    riskClass:"R1",
    action:"request_expert_or_lab_review"
  });
  assert.ok(result.issues.includes("ACTION_NOT_ALLOWED_FOR_REVIEW"));
});

test("blocks action and review-decision mismatches",()=>{
  const result=evaluate({action:"request_expert_or_lab_review"});
  assert.ok(result.issues.includes("ACTION_NOT_ALLOWED_FOR_RISK"));
  assert.ok(result.issues.includes("ACTION_NOT_ALLOWED_FOR_REVIEW"));
});

test("requires reviewed candidates and evidence to belong to the exact run",()=>{
  const missingCandidate=evaluate({review:{...review,candidateCodes:["NOT-IN-RUN"]}});
  assert.ok(missingCandidate.issues.includes("A4_CANDIDATE_NOT_IN_RUN"));
  const missingEvidence=evaluate({review:{...review,evidenceIds:["not-in-candidate"]}});
  assert.ok(missingEvidence.issues.includes("A4_EVIDENCE_NOT_IN_SELECTED_CANDIDATE"));
});

test("R4 authority escalation remains available when a differential candidate is contradicted",()=>{
  const contradictedRun={...run,result:{...run.result,stageEvaluations:[{result:{candidates:[
    {causeCode:"LEAF-SPOT",status:"contradicted" as const,evidenceFor:[],evidenceAgainst:["obs-2"]}
  ]}}]}};
  const result=evaluate({
    run:contradictedRun,
    review:{...review,decision:"escalated_for_expert" as const,evidenceIds:["obs-2"]},
    riskClass:"R4",
    action:"escalate_to_competent_authority"
  });
  assert.equal(result.eligible,true);
});

test("blocks contradicted candidates from advisory eligibility",()=>{
  const contradictedRun={...run,result:{...run.result,stageEvaluations:[{result:{candidates:[
    {causeCode:"LEAF-SPOT",status:"contradicted",evidenceFor:[],evidenceAgainst:["obs-2"]}
  ]}}]}};
  const result=evaluate({run:contradictedRun});
  assert.ok(result.issues.includes("A4_CANDIDATE_NOT_ADVISABLE"));
});

test("blocks ordinary advice for conflicted candidates but allows expert escalation",()=>{
  const conflictedRun={...run,result:{...run.result,stageEvaluations:[{result:{candidates:[
    {causeCode:"LEAF-SPOT",status:"conflicted",evidenceFor:["obs-1"],evidenceAgainst:["obs-2"]}
  ]}}]}};
  const blocked=evaluate({run:conflictedRun});
  assert.ok(blocked.issues.includes("ACTION_NOT_ALLOWED_FOR_REVIEW"));
  const escalation=evaluate({
    run:conflictedRun,
    review:{...review,decision:"escalated_for_expert" as const,evidenceIds:["obs-1","obs-2"]},
    riskClass:"R4",
    action:"escalate_to_competent_authority"
  });
  assert.equal(escalation.eligible,true);
});
