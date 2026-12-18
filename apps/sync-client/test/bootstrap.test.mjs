import test from "node:test";
import assert from "node:assert/strict";
import { runBootstrap, BootstrapHttpError, createHttpBootstrapTransport } from "../dist/bootstrap.js";
function store(){let state;const items=[];return{items,getState:async()=>state,begin:async s=>{state=s;},reset:async()=>{state=undefined;items.splice(0);},applyPage:async(t,id,p)=>{assert.equal(state.sessionId,id);for(const x of p.data)items.push({...x,tenantId:t});const n=state.appliedCount+p.data.length;if(!p.page.hasMore&&n!==state.itemCount)throw new Error("Bootstrap ended before all declared snapshot items were applied");state={...state,nextCursor:p.page.nextCursor,appliedCount:n,status:p.page.hasMore?"applying":"complete"};return state;}};}
const session={sessionId:"s1",cursorWatermark:"40",itemCount:3,expiresAt:"2026-12-10T00:00:00Z",pageSize:2};
const item=(cursor,id)=>({cursor,entityType:"farm",entityId:id,payload:{id}});
test("resumes after network interruption without advancing live cursor early",async()=>{const s=store();let created=0,calls=0;const transport={createSession:async()=>{created++;return session;},fetchPage:async(_t,_s,after)=>{calls++;if(after==="0")return{data:[item("1","a"),item("2","b")],page:{nextCursor:"2",hasMore:true,cursorWatermark:"40",itemCount:3,expiresAt:session.expiresAt}};if(calls===2)throw Error("network interrupted");return{data:[item("3","c")],page:{nextCursor:"3",hasMore:false,cursorWatermark:"40",itemCount:3,expiresAt:session.expiresAt}};}};await assert.rejects(runBootstrap("t1",transport,s),/network interrupted/);assert.equal((await s.getState("t1")).appliedCount,2);assert.equal(created,1);const done=await runBootstrap("t1",transport,s);assert.equal(done.status,"complete");assert.equal(done.appliedCount,3);assert.equal(created,1);assert.deepEqual(s.items.map(x=>x.entityId),["a","b","c"]);});
test("pauses after bounded pages and resumes",async()=>{const s=store();const tr={createSession:async()=>session,fetchPage:async(_t,_s,after)=>after==="0"?{data:[item("1","a")],page:{nextCursor:"1",hasMore:true,cursorWatermark:"40",itemCount:3,expiresAt:session.expiresAt}}:{data:[item("2","b"),item("3","c")],page:{nextCursor:"3",hasMore:false,cursorWatermark:"40",itemCount:3,expiresAt:session.expiresAt}}};assert.equal((await runBootstrap("t1",tr,s,{maxPagesPerRun:1})).status,"paused");assert.equal((await runBootstrap("t1",tr,s)).status,"complete");});
test("rejects incomplete final snapshot",async()=>{const s=store();const tr={createSession:async()=>session,fetchPage:async()=>({data:[item("1","a")],page:{nextCursor:"1",hasMore:false,cursorWatermark:"40",itemCount:3,expiresAt:session.expiresAt}})};await assert.rejects(runBootstrap("t1",tr,s),/all declared snapshot items/);assert.equal((await s.getState("t1")).status,"applying");});

test("expired server snapshot is discarded and a fresh session is created",async()=>{const s=store();let created=0;const tr={createSession:async()=>{created++;return{...session,sessionId:"s"+created,cursorWatermark:created===1?"40":"41"};},fetchPage:async(_t,id)=>{if(id==="s1"){throw new BootstrapHttpError("expired",404);}return{data:[item("1","fresh"),item("2","fresh-2"),item("3","fresh-3")],page:{nextCursor:"3",hasMore:false,cursorWatermark:"41",itemCount:3,expiresAt:session.expiresAt}};}};const original=await tr.createSession();await s.begin({tenantId:"t1",sessionId:original.sessionId,cursorWatermark:"40",itemCount:3,nextCursor:"0",appliedCount:1,status:"applying",expiresAt:session.expiresAt});const result=await runBootstrap("t1",tr,s);assert.equal(result.status,"complete");assert.equal(created,2);assert.equal(result.cursorWatermark,"41");});

test("lease checkpoint loss after page fetch prevents snapshot page application",async()=>{
 const s=store();let checks=0;
 const tr={createSession:async()=>session,fetchPage:async()=>({data:[item("1","a"),item("2","b")],page:{nextCursor:"2",hasMore:true,cursorWatermark:"40",itemCount:3,expiresAt:session.expiresAt}})};
 await assert.rejects(runBootstrap("t1",tr,s,{checkpoint:async()=>{checks++;if(checks===4)throw new Error("lease lost");}}),/lease lost/);
 assert.equal((await s.getState("t1")).appliedCount,0);
 assert.equal(checks,4);
});

test("HTTP bootstrap transport sends bearer and enrolled device credentials", async () => {
 let captured;
 const transport = createHttpBootstrapTransport({
  baseUrl: "https://api.example.test/",
  getAccessToken: async () => "test-token",
  getDeviceCredential: async () => "credential-id.high-entropy-secret",
  fetchImpl: async (url, init) => {
   captured = { url: String(url), headers: new Headers(init?.headers) };
   return new Response(JSON.stringify({ data: session }), { status: 201, headers: { "content-type": "application/json" } });
  }
 });
 const created = await transport.createSession("tenant-1");
 assert.equal(created.sessionId, "s1");
 assert.equal(captured.url, "https://api.example.test/api/v1/tenants/tenant-1/sync/bootstrap");
 assert.equal(captured.headers.get("authorization"), "Bearer test-token");
 assert.equal(captured.headers.get("x-device-credential"), "credential-id.high-entropy-secret");
});
