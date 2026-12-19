export type BootstrapEntityType = "farm" | "plot" | "planting_cycle" | "planting_cycle_event" | "observation" | "observation_metric";
export type BootstrapItem = { cursor:string; entityType:BootstrapEntityType; entityId:string; payload:Record<string,unknown> };
export type BootstrapSession = { sessionId:string; cursorWatermark:string; itemCount:number; expiresAt:string; pageSize:number };
export type BootstrapPage = { data:BootstrapItem[]; page:{nextCursor:string;hasMore:boolean;cursorWatermark:string;itemCount:number;expiresAt:string} };
export type BootstrapState = {tenantId:string;sessionId:string;cursorWatermark:string;itemCount:number;nextCursor:string;appliedCount:number;status:"applying"|"complete";expiresAt:string};
export interface BootstrapTransport { createSession(tenantId:string):Promise<BootstrapSession>; fetchPage(tenantId:string,sessionId:string,after:string,limit:number):Promise<BootstrapPage>; completeSession(tenantId:string,sessionId:string,appliedItemCount:number,lastItemCursor:string):Promise<void> }
export interface BootstrapStore { getState(tenantId:string):Promise<BootstrapState|undefined>; begin(state:BootstrapState):Promise<void>; applyPage(tenantId:string,sessionId:string,page:BootstrapPage):Promise<BootstrapState>; reset(tenantId:string):Promise<void> }
export class BootstrapHttpError extends Error { constructor(message:string,readonly status:number){super(message);this.name="BootstrapHttpError";} }
const DB="tsrfarm-offline-sync", VERSION=2, META="meta", ITEMS="snapshotItems";
const valid=(v:string)=>/^(0|[1-9][0-9]*)$/.test(v)&&BigInt(v)<=9223372036854775807n;
function validate(page:BootstrapPage,state:BootstrapState){
 if(!valid(page.page.nextCursor)||!valid(page.page.cursorWatermark)||page.page.cursorWatermark!==state.cursorWatermark||page.page.itemCount!==state.itemCount) throw new Error("Invalid or changed bootstrap page metadata");
 let previous=BigInt(state.nextCursor);
 for(const item of page.data){if(!valid(item.cursor)||BigInt(item.cursor)<=previous||!item.entityId||!item.payload||typeof item.payload!=="object") throw new Error("Invalid bootstrap snapshot item");previous=BigInt(item.cursor);}
 if(page.data.length&&page.page.nextCursor!==page.data[page.data.length-1]?.cursor) throw new Error("Bootstrap cursor does not match final item");
 if(!page.data.length&&page.page.hasMore) throw new Error("Empty bootstrap page cannot have more items");
}
export async function runBootstrap(tenantId:string,transport:BootstrapTransport,store:BootstrapStore,options:{pageSize?:number;maxPagesPerRun?:number;checkpoint?:()=>Promise<void>}={}):Promise<{status:"complete"|"paused";pagesApplied:number;appliedCount:number;cursorWatermark:string}>{
 if(!tenantId) throw new Error("tenantId is required");
 const limit=Math.min(Math.max(options.pageSize??200,1),200),maxPages=Math.max(options.maxPagesPerRun??50,1);
 let state=await store.getState(tenantId);
 if(state?.status==="complete"){await transport.completeSession(tenantId,state.sessionId,state.appliedCount,state.nextCursor);return {status:"complete",pagesApplied:0,appliedCount:state.appliedCount,cursorWatermark:state.cursorWatermark};}
 const createState=async()=>{await options.checkpoint?.();const s=await transport.createSession(tenantId);if(!s.sessionId||!valid(s.cursorWatermark)||!Number.isSafeInteger(s.itemCount)||s.itemCount<0)throw new Error("Invalid bootstrap session response");const next:BootstrapState={tenantId,sessionId:s.sessionId,cursorWatermark:s.cursorWatermark,itemCount:s.itemCount,nextCursor:"0",appliedCount:0,status:"applying",expiresAt:s.expiresAt};await options.checkpoint?.();await store.begin(next);return next;};
 if(!state)state=await createState();
 let pagesApplied=0;
 while(pagesApplied<maxPages){let page:BootstrapPage;await options.checkpoint?.();try{page=await transport.fetchPage(tenantId,state.sessionId,state.nextCursor,limit);}catch(error){if(error instanceof BootstrapHttpError&&(error.status===404||error.status===410)){await options.checkpoint?.();await store.reset(tenantId);state=await createState();continue;}throw error;}await options.checkpoint?.();validate(page,state);
 if(page.page.expiresAt!==state.expiresAt)throw new Error("Bootstrap session expiry changed");
 await options.checkpoint?.();state=await store.applyPage(tenantId,state.sessionId,page);pagesApplied++;
 if(state.status==="complete"){await transport.completeSession(tenantId,state.sessionId,state.appliedCount,state.nextCursor);return {status:"complete",pagesApplied,appliedCount:state.appliedCount,cursorWatermark:state.cursorWatermark};}}
 return {status:"paused",pagesApplied,appliedCount:state.appliedCount,cursorWatermark:state.cursorWatermark};
}

export function createHttpBootstrapTransport(options:{baseUrl:string;getAccessToken:()=>Promise<string>;getDeviceCredential:()=>Promise<string>;fetchImpl?:typeof fetch}):BootstrapTransport{
 const base=options.baseUrl.replace(/\/+$/,"");
 const fetcher=options.fetchImpl??fetch;
 async function request<T>(url:string,init:RequestInit):Promise<T>{
  const token=await options.getAccessToken();
  if(!token)throw new Error("Access token is unavailable");
  const deviceCredential=await options.getDeviceCredential();
  if(!deviceCredential)throw new Error("Enrolled device credential is unavailable");
  const headers=new Headers(init.headers);headers.set("authorization","Bearer "+token);headers.set("x-device-credential",deviceCredential);headers.set("content-type","application/json");
  const response=await fetcher(url,{...init,headers});
  const body=await response.json() as {data?:unknown;page?:unknown;error?:{message?:string}};
  if(!response.ok)throw new BootstrapHttpError(body.error?.message??("Bootstrap request failed with HTTP "+response.status),response.status);
  return body as T;
 }
 return {
  async createSession(tenantId){const body=await request<{data:BootstrapSession}>(base+"/api/v1/tenants/"+encodeURIComponent(tenantId)+"/sync/bootstrap",{method:"POST"});if(!body.data)throw new Error("Bootstrap session response is missing data");return body.data as BootstrapSession;},
  async fetchPage(tenantId,sessionId,after,limit){const url=base+"/api/v1/tenants/"+encodeURIComponent(tenantId)+"/sync/bootstrap/"+encodeURIComponent(sessionId)+"/items?after="+encodeURIComponent(after)+"&limit="+limit;const body=await request<BootstrapPage>(url,{method:"GET"});if(!Array.isArray(body.data)||!body.page)throw new Error("Invalid bootstrap page response");return body as BootstrapPage;},
  async completeSession(tenantId,sessionId,appliedItemCount,lastItemCursor){const url=base+"/api/v1/tenants/"+encodeURIComponent(tenantId)+"/sync/bootstrap/"+encodeURIComponent(sessionId)+"/complete";await request(url,{method:"POST",body:JSON.stringify({appliedItemCount,lastItemCursor})});}
 };
}

export class IndexedDbBootstrapStore implements BootstrapStore{
 constructor(private readonly openDb:()=>Promise<IDBDatabase>=()=>new Promise((resolve,reject)=>{const r=indexedDB.open(DB,VERSION);r.onupgradeneeded=()=>{const d=r.result;if(!d.objectStoreNames.contains("outbox"))d.createObjectStore("outbox",{keyPath:"operationId"});if(!d.objectStoreNames.contains(META))d.createObjectStore(META);if(!d.objectStoreNames.contains(ITEMS))d.createObjectStore(ITEMS,{keyPath:["tenantId","entityType","entityId"]});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error??new Error("IndexedDB open failed"));})){}
 private key(t:string){return "bootstrapState:"+t;}
 async getState(t:string){const db=await this.openDb();return new Promise<BootstrapState|undefined>((resolve,reject)=>{const tx=db.transaction(META,"readonly"),r=tx.objectStore(META).get(this.key(t));r.onsuccess=()=>resolve(r.result as BootstrapState|undefined);r.onerror=()=>reject(r.error);tx.onabort=()=>reject(tx.error);});}
 async readSnapshot(t:string):Promise<BootstrapItem[]>{const db=await this.openDb();return new Promise((resolve,reject)=>{const tx=db.transaction(ITEMS,"readonly"),r=tx.objectStore(ITEMS).getAll();r.onsuccess=()=>resolve((r.result as Array<BootstrapItem&{tenantId:string}>).filter(x=>x.tenantId===t).map(({cursor,entityType,entityId,payload})=>({cursor,entityType,entityId,payload})));r.onerror=()=>reject(r.error);tx.onabort=()=>reject(tx.error);});}
 async reset(t:string){const db=await this.openDb();await new Promise<void>((resolve,reject)=>{const tx=db.transaction([META,ITEMS],"readwrite"),meta=tx.objectStore(META),items=tx.objectStore(ITEMS),r=items.getAll();r.onsuccess=()=>{for(const item of r.result as Array<{tenantId:string;entityType:string;entityId:string}>){if(item.tenantId===t)items.delete([t,item.entityType,item.entityId]);}meta.delete(this.key(t));};r.onerror=()=>{tx.abort();reject(r.error);};tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}
 async begin(s:BootstrapState){const db=await this.openDb();await new Promise<void>((resolve,reject)=>{const tx=db.transaction(META,"readwrite");tx.objectStore(META).put(s,this.key(s.tenantId));tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}
 async applyPage(t:string,id:string,page:BootstrapPage){const db=await this.openDb();return new Promise<BootstrapState>((resolve,reject)=>{const tx=db.transaction([META,ITEMS],"readwrite"),meta=tx.objectStore(META),items=tx.objectStore(ITEMS),r=meta.get(this.key(t));let updated:BootstrapState|undefined,error:Error|undefined;
 r.onsuccess=()=>{try{const current=r.result as BootstrapState|undefined;if(!current||current.sessionId!==id||current.status!=="applying")throw new Error("Bootstrap session state missing or changed");validate(page,current);
 for(const item of page.data)items.put({tenantId:t,sessionId:id,...item});
 const count=current.appliedCount+page.data.length;if(count>current.itemCount)throw new Error("Bootstrap applied more items than declared");
 const complete=!page.page.hasMore;if(complete&&count!==current.itemCount)throw new Error("Bootstrap ended before all declared snapshot items were applied");
 updated={...current,nextCursor:page.page.nextCursor,appliedCount:count,status:complete?"complete":"applying"};meta.put(updated,this.key(t));if(complete)meta.put(updated.cursorWatermark,"lastChangeCursor:"+t);
 }catch(e){error=e instanceof Error?e:new Error("Bootstrap page failed");tx.abort();}};
 r.onerror=()=>{error=r.error??new Error("Unable to read bootstrap state");tx.abort();};
 tx.oncomplete=()=>updated?resolve(updated):reject(error??new Error("Bootstrap transaction did not commit"));tx.onerror=()=>reject(error??tx.error);tx.onabort=()=>reject(error??tx.error??new Error("Bootstrap transaction aborted"));});}
}
