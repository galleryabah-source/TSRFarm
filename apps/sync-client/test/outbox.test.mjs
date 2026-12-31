import test from "node:test";
import assert from "node:assert/strict";
import { flushOutbox, retryDelay } from "../dist/outbox.js";

test("retry delay is exponential and bounded", () => {
  assert.equal(retryDelay(0), 5000);
  assert.equal(retryDelay(1), 10000);
  assert.equal(retryDelay(99), 15 * 60 * 1000);
});

test("flush acknowledges accepted and rejected operations", async () => {
  const records = new Map([
    ["a", { operationId:"a",status:"pending",attempts:0,nextAttemptAt:0,createdAt:1 }],
    ["b", { operationId:"b",status:"pending",attempts:0,nextAttemptAt:0,createdAt:2 }]
  ]);
  const outbox = {
    async pending(){ return [...records.values()]; },
    async acknowledge(id,ack){ records.set(id,{...records.get(id),status:ack.status==="accepted"?"accepted":"rejected"}); return true; },
    async defer(id,nextAttemptAt,lastError){ records.set(id,{...records.get(id),status:"pending",attempts:records.get(id).attempts+1,nextAttemptAt,lastError}); return true; },
    async enqueue(item){ records.set(item.operationId,item); }
  };
  const result=await flushOutbox(outbox,async()=>[
    {operationId:"a",status:"accepted",resourceId:"resource-a"},
    {operationId:"b",status:"rejected",code:"INVALID"}
  ],100,25);
  assert.deepEqual(result,{sent:1,deferred:0,rejected:1});
  assert.equal(records.get("a").status,"accepted");
  assert.equal(records.get("b").status,"rejected");
});

test("transport failure defers all pending operations for retry", async () => {
  const records = new Map([["a",{operationId:"a",status:"pending",attempts:0,nextAttemptAt:0,createdAt:1}]]);
  const outbox = {
    async pending(){ return [...records.values()]; },
    async acknowledge(){ return true; },
    async defer(id,nextAttemptAt,lastError){ records.set(id,{...records.get(id),attempts:1,nextAttemptAt,lastError}); return true; },
    async enqueue(item){ records.set(item.operationId,item); }
  };
  const result=await flushOutbox(outbox,async()=>{throw new Error("offline");},100,25);
  assert.deepEqual(result,{sent:0,deferred:1,rejected:0});
  assert.equal(records.get("a").nextAttemptAt,5100);
  assert.equal(records.get("a").attempts,1);
});


test("malformed duplicate acknowledgement defers the whole batch without partial local commit", async () => {
  const records = new Map([
    ["a",{operationId:"a",status:"pending",attempts:0,nextAttemptAt:0,createdAt:1}],
    ["b",{operationId:"b",status:"pending",attempts:0,nextAttemptAt:0,createdAt:2}]
  ]);
  const outbox = {
    async pending(){ return [...records.values()]; },
    async acknowledge(id,ack){ records.set(id,{...records.get(id),status:ack.status}); return true; },
    async defer(id,nextAttemptAt,lastError){ records.set(id,{...records.get(id),status:"pending",attempts:records.get(id).attempts+1,nextAttemptAt,lastError}); return true; },
    async enqueue(item){ records.set(item.operationId,item); }
  };
  const result=await flushOutbox(outbox,async()=>[
    {operationId:"a",status:"accepted"},
    {operationId:"a",status:"accepted"},
    {operationId:"b",status:"accepted"}
  ],100,25);
  assert.deepEqual(result,{sent:0,deferred:2,rejected:0});
  assert.equal(records.get("a").status,"pending");
  assert.equal(records.get("b").status,"pending");
  assert.equal(records.get("a").attempts,1);
  assert.equal(records.get("b").attempts,1);
});

test("unknown acknowledgement defers the whole batch without accepting known operations", async () => {
  const records = new Map([
    ["a",{operationId:"a",status:"pending",attempts:0,nextAttemptAt:0,createdAt:1}]
  ]);
  const outbox = {
    async pending(){ return [...records.values()]; },
    async acknowledge(id,ack){ records.set(id,{...records.get(id),status:ack.status}); return true; },
    async defer(id,nextAttemptAt,lastError){ records.set(id,{...records.get(id),status:"pending",attempts:records.get(id).attempts+1,nextAttemptAt,lastError}); return true; },
    async enqueue(item){ records.set(item.operationId,item); }
  };
  const result=await flushOutbox(outbox,async()=>[
    {operationId:"a",status:"accepted"},
    {operationId:"foreign",status:"accepted"}
  ],100,25);
  assert.deepEqual(result,{sent:0,deferred:1,rejected:0});
  assert.equal(records.get("a").status,"pending");
});


test("null acknowledgement is treated as malformed and deferred", async () => {
  const records = new Map([
    ["a",{operationId:"a",status:"pending",attempts:0,nextAttemptAt:0,createdAt:1}]
  ]);
  const outbox = {
    async pending(){ return [...records.values()]; },
    async acknowledge(id,ack){ records.set(id,{...records.get(id),status:ack.status}); },
    async defer(id,nextAttemptAt,lastError){ records.set(id,{...records.get(id),status:"pending",attempts:records.get(id).attempts+1,nextAttemptAt,lastError}); },
    async enqueue(item){ records.set(item.operationId,item); }
  };
  const result=await flushOutbox(outbox,async()=>[null],100,25);
  assert.deepEqual(result,{sent:0,deferred:1,rejected:0});
  assert.equal(records.get("a").status,"pending");
});
