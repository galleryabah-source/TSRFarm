import test from "node:test";
import assert from "node:assert/strict";
import { applyBoundaryAcknowledgement, createBoundaryResolution } from "../dist/boundary-conflicts.js";

const square=(x)=>({type:"MultiPolygon",coordinates:[[[[x,0],[x+1,0],[x+1,1],[x,1],[x,0]]]]});
const original={
  operationId:"10000000-0000-4000-8000-000000000001",
  type:"plot.boundary.update",
  farmId:"30000000-0000-4000-8000-000000000001",
  plotId:"20000000-0000-4000-8000-000000000001",
  expectedBoundaryRevision:4,
  boundary:square(2),
  baseGeometry:square(0),
  status:"inflight",
  attempts:0,
  nextAttemptAt:10,
  createdAt:1
};

test("stale server revision moves boundary mutation to conflict review and preserves local geometry",()=>{
  const conflicted=applyBoundaryAcknowledgement(original,{
    operationId:original.operationId,status:"conflict",
    code:"PLOT_BOUNDARY_VERSION_CONFLICT",currentBoundaryRevision:5,currentBoundary:square(10)
  });
  assert.equal(conflicted.status,"conflict_review");
  assert.deepEqual(conflicted.boundary,square(2));
  assert.deepEqual(conflicted.baseGeometry,square(0));
  assert.deepEqual(conflicted.serverGeometry,square(10));
  assert.equal(conflicted.serverRevision,5);
});

test("explicit resolution creates a new pending command against latest server revision",()=>{
  const conflicted=applyBoundaryAcknowledgement(original,{
    operationId:original.operationId,status:"conflict",
    code:"PLOT_BOUNDARY_VERSION_CONFLICT",currentBoundaryRevision:5,currentBoundary:square(10)
  });
  const resolved=createBoundaryResolution(conflicted,{revision:6,geometry:square(20)},square(21),
    "10000000-0000-4000-8000-000000000002",500);
  assert.equal(resolved.operationId,"10000000-0000-4000-8000-000000000002");
  assert.equal(resolved.expectedBoundaryRevision,6);
  assert.equal(resolved.status,"pending");
  assert.equal(resolved.attempts,0);
  assert.deepEqual(resolved.baseGeometry,square(20));
  assert.deepEqual(resolved.boundary,square(21));
  assert.equal(conflicted.status,"conflict_review");
});

test("conflict response with stale or equal revision is rejected",()=>{
  assert.throws(()=>applyBoundaryAcknowledgement(original,{
    operationId:original.operationId,status:"conflict",
    code:"PLOT_BOUNDARY_VERSION_CONFLICT",currentBoundaryRevision:4
  }),/newer boundary revision/);
});

test("resolution cannot reuse the original operation ID",()=>{
  const conflicted=applyBoundaryAcknowledgement(original,{
    operationId:original.operationId,status:"conflict",
    code:"PLOT_BOUNDARY_VERSION_CONFLICT",currentBoundaryRevision:5
  });
  assert.throws(()=>createBoundaryResolution(conflicted,{revision:5,geometry:square(10)},square(3),
    original.operationId,500),/new operation ID/);
});

test("accepted and non-retryable acknowledgements are terminal states",()=>{
  const accepted=applyBoundaryAcknowledgement(original,{operationId:original.operationId,status:"accepted",replayed:true});
  const rejected=applyBoundaryAcknowledgement(original,{operationId:original.operationId,status:"rejected",code:"INVALID_GEOMETRY"});
  assert.equal(accepted.status,"accepted");
  assert.equal(rejected.status,"rejected");
});
