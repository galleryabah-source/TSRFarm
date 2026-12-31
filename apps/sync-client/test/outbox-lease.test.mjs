import test from "node:test";
import assert from "node:assert/strict";
import { flushOutbox } from "../dist/outbox.js";

const operation = { operationId: "op-1", type: "observation.create", payload: { cycleId: "cycle-1", observedAt: "2026-12-10T00:00:00Z" }, status: "pending", attempts: 0, nextAttemptAt: 0, createdAt: 1 };

test("outbox checkpoints before request and before local acknowledgement", async () => {
  const events = [];
  const outbox = {
    pending: async () => { events.push("pending"); return [operation]; },
    acknowledge: async () => { events.push("acknowledge"); return true; },
    defer: async () => { events.push("defer"); return true; },
    enqueue: async () => {}
  };
  const result = await flushOutbox(outbox, async () => { events.push("send"); return [{ operationId: "op-1", status: "accepted" }]; }, 10, 25, async () => { events.push("checkpoint"); });
  assert.deepEqual(events, ["checkpoint", "pending", "checkpoint", "send", "checkpoint", "acknowledge"]);
  assert.deepEqual(result, { sent: 1, deferred: 0, rejected: 0 });
});

test("lease loss after server response prevents local acknowledgement", async () => {
  let checks = 0;
  let acknowledged = false;
  const outbox = {
    pending: async () => [operation],
    acknowledge: async () => { acknowledged = true; return true; },
    defer: async () => true,
    enqueue: async () => {}
  };
  await assert.rejects(flushOutbox(outbox, async () => [{ operationId: "op-1", status: "accepted" }], 10, 25, async () => {
    checks++;
    if (checks === 3) throw new Error("lease lost");
  }), /lease lost/);
  assert.equal(acknowledged, false);
});


test("stale claim acknowledgement is counted as deferred, not sent", async () => {
  let acknowledgeCalls = 0;
  const outbox = {
    async claimPending(){ return [{operationId:"stale",status:"inflight",attempts:0,nextAttemptAt:0,createdAt:1}]; },
    async acknowledge(){ acknowledgeCalls++; return false; },
    async defer(){ return false; },
    async enqueue(){}
  };
  const result=await flushOutbox(outbox,async()=>[
    {operationId:"stale",status:"accepted"}
  ],100,25);
  assert.deepEqual(result,{sent:0,deferred:1,rejected:0});
  assert.equal(acknowledgeCalls,1);
});
