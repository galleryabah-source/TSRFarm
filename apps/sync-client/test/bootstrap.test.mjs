import test from "node:test";
import assert from "node:assert/strict";
import { runBootstrap, BootstrapHttpError, createHttpBootstrapTransport } from "../dist/bootstrap.js";

function store(initial) {
 let state=initial;
 const items=[];
 return {
  items,
  getState:async()=>state,
  begin:async s=>{state=s;},
  reset:async()=>{state=undefined;items.splice(0);},
  applyPage:async(t,id,p)=>{
   assert.equal(state.sessionId,id);
   for(const x of p.data)items.push({...x,tenantId:t});
   const n=state.appliedCount+p.data.length;
   if(!p.page.hasMore&&n!==state.itemCount)throw new Error("Bootstrap ended before all declared snapshot items were applied");
   state={...state,nextCursor:p.page.nextCursor,appliedCount:n,status:p.page.hasMore?"applying":"complete"};
   return state;
  }
 };
}
const session={sessionId:"s1",cursorWatermark:"40",itemCount:3,expiresAt:"2026-12-10T00:00:00Z",pageSize:2};
const item=(cursor,id)=>({cursor,entityType:"farm",entityId:id,payload:{id}});
const page=(data,nextCursor,hasMore)=>({data,page:{nextCursor,hasMore,cursorWatermark:"40",itemCount:3,expiresAt:session.expiresAt}});

test("resumes after network interruption and acknowledges final snapshot",async()=>{
 const s=store();let created=0,calls=0,completed=[];
 const transport={
  createSession:async()=>{created++;return session;},
  fetchPage:async(_t,_s,after)=>{calls++;if(after==="0")return page([item("1","a"),item("2","b")],"2",true);if(calls===2)throw Error("network interrupted");return page([item("3","c")],"3",false);},
  completeSession:async(...args)=>{completed.push(args);}
 };
 await assert.rejects(runBootstrap("t1",transport,s),/network interrupted/);
 assert.equal((await s.getState("t1")).appliedCount,2);
 assert.equal(created,1);
 const done=await runBootstrap("t1",transport,s);
 assert.equal(done.status,"complete");
 assert.equal(done.appliedCount,3);
 assert.equal(created,1);
 assert.deepEqual(s.items.map(x=>x.entityId),["a","b","c"]);
 assert.deepEqual(completed,[["t1","s1",3,"3"]]);
});

test("retries server completion when local snapshot is already complete",async()=>{
 const initial={tenantId:"t1",sessionId:"s1",cursorWatermark:"40",itemCount:3,nextCursor:"3",appliedCount:3,status:"complete",expiresAt:session.expiresAt};
 const s=store(initial);let attempts=0;
 const tr={createSession:async()=>{throw Error("must not create");},fetchPage:async()=>{throw Error("must not fetch");},completeSession:async()=>{attempts++;if(attempts===1)throw Error("completion network failure");}};
 await assert.rejects(runBootstrap("t1",tr,s),/completion network failure/);
 const result=await runBootstrap("t1",tr,s);
 assert.equal(result.status,"complete");
 assert.equal(attempts,2);
});

test("pauses after bounded pages and resumes",async()=>{
 const s=store();const tr={
  createSession:async()=>session,
  fetchPage:async(_t,_s,after)=>after==="0"?page([item("1","a")],"1",true):page([item("2","b"),item("3","c")],"3",false),
  completeSession:async()=>{}
 };
 assert.equal((await runBootstrap("t1",tr,s,{maxPagesPerRun:1})).status,"paused");
 assert.equal((await runBootstrap("t1",tr,s)).status,"complete");
});

test("rejects incomplete final snapshot",async()=>{
 const s=store();const tr={createSession:async()=>session,fetchPage:async()=>page([item("1","a")],"1",false),completeSession:async()=>{}};
 await assert.rejects(runBootstrap("t1",tr,s),/all declared snapshot items/);
 assert.equal((await s.getState("t1")).status,"applying");
});

test("expired server snapshot is discarded and a fresh session is created",async()=>{
 const s=store();let created=0;
 const tr={
  createSession:async()=>{created++;return{...session,sessionId:"s"+created,cursorWatermark:created===1?"40":"41"};},
  fetchPage:async(_t,id)=>{if(id==="s1")throw new BootstrapHttpError("expired",404);return{data:[item("1","fresh"),item("2","fresh-2"),item("3","fresh-3")],page:{nextCursor:"3",hasMore:false,cursorWatermark:"41",itemCount:3,expiresAt:session.expiresAt}};},
  completeSession:async()=>{}
 };
 const original=await tr.createSession();
 await s.begin({tenantId:"t1",sessionId:original.sessionId,cursorWatermark:"40",itemCount:3,nextCursor:"0",appliedCount:1,status:"applying",expiresAt:session.expiresAt});
 const result=await runBootstrap("t1",tr,s);
 assert.equal(result.status,"complete");assert.equal(created,2);assert.equal(result.cursorWatermark,"41");
});

test("lease checkpoint loss after page fetch prevents snapshot page application",async()=>{
 const s=store();let checks=0;
 const tr={createSession:async()=>session,fetchPage:async()=>page([item("1","a"),item("2","b")],"2",true),completeSession:async()=>{}};
 await assert.rejects(runBootstrap("t1",tr,s,{checkpoint:async()=>{checks++;if(checks===4)throw Error("lease lost");}}),/lease lost/);
 assert.equal((await s.getState("t1")).appliedCount,0);assert.equal(checks,4);
});

test("HTTP bootstrap transport sends bearer and enrolled device credentials for completion",async()=>{
 const calls=[];
 const transport=createHttpBootstrapTransport({
  baseUrl:"https://api.example.test/",
  getAccessToken:async()=>"test-token",
  getDeviceCredential:async()=>"credential-id.high-entropy-secret",
  fetchImpl:async(url,init)=>{
   calls.push({url:String(url),method:init?.method,headers:new Headers(init?.headers),body:init?.body});
   return new Response(JSON.stringify({data:{status:"complete"}}),{status:200,headers:{"content-type":"application/json"}});
  }
 });
 await transport.completeSession("tenant-1","session-1",3,"99");
 assert.equal(calls[0].url,"https://api.example.test/api/v1/tenants/tenant-1/sync/bootstrap/session-1/complete");
 assert.equal(calls[0].method,"POST");
 assert.equal(calls[0].headers.get("authorization"),"Bearer test-token");
 assert.equal(calls[0].headers.get("x-device-credential"),"credential-id.high-entropy-secret");
 assert.deepEqual(JSON.parse(calls[0].body),{appliedItemCount:3,lastItemCursor:"99"});
});
