export type SyncOperationStatus = "pending" | "inflight" | "accepted" | "rejected";
export type OfflineSyncOperation = {
  operationId: string;
  type: "observation.create";
  payload: {
    cycleId: string;
    observedAt: string;
    summary?: string;
    notes?: string;
    sourceCareTaskId?: string;
    metrics?: Array<{cropMetricId:string;numericValue?:number;textValue?:string;booleanValue?:boolean;unit?:string}>;
  };
  status: SyncOperationStatus;
  attempts: number;
  nextAttemptAt: number;
  lastError?: string;
  createdAt: number;
  claimToken?: string;
};
export type SyncAcknowledgement = {
  operationId: string;
  status: "accepted" | "rejected" | "conflict";
  code?: string;
  message?: string;
  resourceId?: string;
  replayed?: boolean;
};
export interface OfflineOutbox {
  enqueue(operation: OfflineSyncOperation): Promise<void>;
  pending(now: number, limit: number): Promise<OfflineSyncOperation[]>;
  claimPending?(now: number, limit: number, leaseMs: number, claimOwner: string): Promise<OfflineSyncOperation[]>;
  acknowledge(operationId: string, acknowledgement: SyncAcknowledgement, claimToken?: string): Promise<boolean>;
  defer(operationId: string, nextAttemptAt: number, error: string, claimToken?: string): Promise<boolean>;
}
export type SyncTransport = (operations: OfflineSyncOperation[]) => Promise<SyncAcknowledgement[]>;
export type SyncCheckpoint = () => Promise<void>;

const DB_NAME = "tsrfarm-offline-sync";
const DB_VERSION = 4;
const STORE = "outboxV3";
const LEGACY_STORE = "outbox";
export const META_STORE = "meta";
const SNAPSHOT_STORE = "snapshotItems";
export const BOUNDARY_CONFLICT_STORE = "boundaryConflicts";

export function openSyncDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB_NAME,DB_VERSION);
    request.onupgradeneeded=()=>{
      const db=request.result;
      const transaction=request.transaction;
      if(!transaction) throw new Error("IndexedDB upgrade transaction is unavailable");
      if(!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE,{keyPath:["tenantId","deviceId","operationId"]});
      }
      if(!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
      if(!db.objectStoreNames.contains(BOUNDARY_CONFLICT_STORE)) {
        db.createObjectStore(BOUNDARY_CONFLICT_STORE,{keyPath:["tenantId","deviceId","operationId"]});
      }
      if(!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        db.createObjectStore(SNAPSHOT_STORE,{keyPath:["tenantId","entityType","entityId"]});
      }

      // Migrate v2 records into a compound-key store. The old store is retained
      // read-only for one compatibility window; unscoped legacy rows are not copied.
      if(db.objectStoreNames.contains(LEGACY_STORE)) {
        const cursorRequest=transaction.objectStore(LEGACY_STORE).openCursor();
        cursorRequest.onsuccess=()=>{
          const cursor=cursorRequest.result;
          if(!cursor) return;
          const record=cursor.value as {tenantId?:unknown;deviceId?:unknown};
          if(typeof record.tenantId==="string" && record.tenantId.length>0
            && typeof record.deviceId==="string" && record.deviceId.length>0) {
            transaction.objectStore(STORE).put(cursor.value);
          }
          cursor.continue();
        };
      }
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error??new Error("IndexedDB open failed"));
    request.onblocked=()=>reject(new Error("IndexedDB upgrade blocked by another open tab"));
  });
}

export class IndexedDbOutbox implements OfflineOutbox {
  private database?: Promise<IDBDatabase>;
  constructor(
    private readonly deviceId: string,
    private readonly tenantId: string,
    private readonly openDatabase: () => Promise<IDBDatabase> = () => this.open()
  ) {
    if (!deviceId.trim()) throw new Error("deviceId is required");
    if (!tenantId.trim()) throw new Error("tenantId is required");
  }
  private open(): Promise<IDBDatabase> {
    if (this.database) return this.database;
    this.database = openSyncDatabase();
    return this.database;
  }
  async enqueue(operation: OfflineSyncOperation): Promise<void> {
    const db=await this.openDatabase();
    await this.transaction(db,"readwrite",store=>store.add({...operation,deviceId:this.deviceId,tenantId:this.tenantId}));
  }
  async pending(now: number, limit: number): Promise<OfflineSyncOperation[]> {
    const db=await this.openDatabase();
    const all=await this.transaction<Array<OfflineSyncOperation & {tenantId?:string;deviceId?:string}>>(db,"readonly",store=>store.getAll());
    return all.filter(item=>(item as OfflineSyncOperation & {tenantId?:string;deviceId?:string}).tenantId===this.tenantId
        && (item as OfflineSyncOperation & {deviceId?:string}).deviceId===this.deviceId
        && (item.status==="pending"||item.status==="inflight")&&item.nextAttemptAt<=now)
      .map(({tenantId: _tenantId, deviceId: _deviceId, ...operation}) => operation as OfflineSyncOperation)
      .sort((a,b)=>a.createdAt-b.createdAt).slice(0,Math.min(Math.max(limit,1),50));
  }
  async claimPending(now: number, limit: number, leaseMs: number, claimOwner: string): Promise<OfflineSyncOperation[]> {
    if(!Number.isFinite(now)||!Number.isFinite(leaseMs)||leaseMs<=0||!claimOwner.trim()) {
      throw new Error("A valid claim time, lease duration and owner are required");
    }
    const db=await this.openDatabase();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,"readwrite");
      const store=tx.objectStore(STORE);
      const request=store.getAll();
      const claimed:OfflineSyncOperation[]=[];
      request.onsuccess=()=>{
        const records=request.result as Array<OfflineSyncOperation & {
          tenantId?:string;deviceId?:string;claimOwner?:string;claimExpiresAt?:number
        }>;
        const eligible=records.filter(item=>item.tenantId===this.tenantId
          && item.deviceId===this.deviceId
          && (item.status==="pending" || item.status==="inflight")
          && item.nextAttemptAt<=now
          && (item.status!=="inflight" || (item.claimExpiresAt??0)<=now))
          .sort((a,b)=>a.createdAt-b.createdAt)
          .slice(0,Math.min(Math.max(limit,1),50));
        for(const item of eligible) {
          const updated={...item,status:"inflight" as const,claimOwner,claimExpiresAt:now+leaseMs,claimToken:claimOwner};
          store.put(updated);
          const {tenantId:_tenantId,deviceId:_deviceId,claimOwner:_owner,claimExpiresAt:_expiry,...operation}=updated;
          claimed.push(operation as OfflineSyncOperation);
        }
      };
      tx.oncomplete=()=>resolve(claimed);
      tx.onerror=()=>reject(tx.error??new Error("Outbox claim failed"));
      tx.onabort=()=>reject(tx.error??new Error("Outbox claim aborted"));
    });
  }
  async acknowledge(operationId: string, acknowledgement: SyncAcknowledgement, claimToken?: string): Promise<boolean> {
    const db=await this.openDatabase();
    return this.update(db,operationId,item=>{
      if(claimToken && item.claimToken!==claimToken) return item;
      const updated={...item,status:acknowledgement.status==="accepted"?"accepted" as const:"rejected" as const};
      if(acknowledgement.message!==undefined) updated.lastError=acknowledgement.message;
      else delete updated.lastError;
      return updated;
    });
  }
  async defer(operationId: string, nextAttemptAt: number, error: string, claimToken?: string): Promise<boolean> {
    const db=await this.openDatabase();
    return this.update(db,operationId,item=>claimToken && item.claimToken!==claimToken ? item : (()=>{const {claimToken:_claimToken,...unclaimed}=item;return {...unclaimed,status:"pending" as const,attempts:item.attempts+1,nextAttemptAt,lastError:error};})());
  }
  private async update(db: IDBDatabase,id:string,change:(item:OfflineSyncOperation)=>OfflineSyncOperation):Promise<boolean>{
    return new Promise<boolean>((resolve,reject)=>{
      const tx=db.transaction(STORE,"readwrite"); const store=tx.objectStore(STORE); const get=store.get([this.tenantId,this.deviceId,id]);
      let applied=false;
      get.onsuccess=()=>{
        const stored=get.result as (OfflineSyncOperation & {tenantId?:string;deviceId?:string})|undefined;
        if(stored?.tenantId===this.tenantId && stored.deviceId===this.deviceId) {
          const updated=change(stored);
          applied=updated!==stored;
          if(applied) store.put({...updated,tenantId:this.tenantId,deviceId:this.deviceId});
        }
      };
      tx.oncomplete=()=>resolve(applied); tx.onerror=()=>reject(tx.error); tx.onabort=()=>reject(tx.error);
    });
  }
  private async transaction<T=void>(db:IDBDatabase,mode:IDBTransactionMode,action:(store:IDBObjectStore)=>IDBRequest):Promise<T>{
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,mode); const request=action(tx.objectStore(STORE)); let result:unknown;
      request.onsuccess=()=>{result=request.result;}; request.onerror=()=>reject(request.error);
      tx.oncomplete=()=>resolve(result as T); tx.onerror=()=>reject(tx.error); tx.onabort=()=>reject(tx.error);
    });
  }
}

export async function flushOutbox(
  outbox: OfflineOutbox,
  send: SyncTransport,
  now = Date.now(),
  batchSize = 25,
  checkpoint?: SyncCheckpoint
): Promise<{sent:number;deferred:number;rejected:number}> {
  await checkpoint?.();
  const claimToken=globalThis.crypto?.randomUUID?.() ?? `claim-${now}-${Math.random().toString(36).slice(2)}`;
  const batch=outbox.claimPending ? await outbox.claimPending(now,batchSize,30_000,claimToken) : await outbox.pending(now,batchSize);
  if(!batch.length) return {sent:0,deferred:0,rejected:0};

  await checkpoint?.();
  let acknowledgements: SyncAcknowledgement[];
  try {
    acknowledgements=await send(batch);
  } catch(error) {
    for(const operation of batch) {
      await checkpoint?.();
      await outbox.defer(operation.operationId,now+retryDelay(operation.attempts),error instanceof Error?error.message:"Network unavailable",outbox.claimPending?claimToken:undefined);
    }
    return {sent:0,deferred:batch.length,rejected:0};
  }

  // Treat malformed acknowledgements as a batch-level transient failure. The server
  // may already have committed operations, so defer locally and rely on operationId
  // idempotency when the batch is retried; never apply an ambiguous partial receipt.
  const expectedIds=new Set(batch.map(operation=>operation.operationId));
  const receivedIds=new Set<string>();
  const malformedAcknowledgements=!Array.isArray(acknowledgements)
    || acknowledgements.length!==batch.length
    || acknowledgements.some(item=>{
      if(!item || typeof item!=="object" || typeof item.operationId!=="string"
        || !expectedIds.has(item.operationId) || receivedIds.has(item.operationId)) return true;
      receivedIds.add(item.operationId);
      return !["accepted","rejected","conflict"].includes(item.status);
    })
    || receivedIds.size!==expectedIds.size;
  if(malformedAcknowledgements){
    for(const operation of batch){
      await checkpoint?.();
      await outbox.defer(operation.operationId,now+retryDelay(operation.attempts),"Invalid or incomplete server acknowledgement",outbox.claimPending?claimToken:undefined);
    }
    return {sent:0,deferred:batch.length,rejected:0};
  }
  const byId=new Map(acknowledgements.map(item=>[item.operationId,item]));
  let sent=0,rejected=0,deferred=0;
  for(const operation of batch){
    await checkpoint?.();
    const ack=byId.get(operation.operationId);
    if(!ack){
      await outbox.defer(operation.operationId,now+retryDelay(operation.attempts),"Missing server acknowledgement",outbox.claimPending?claimToken:undefined);
      deferred++;
      continue;
    }
    const applied=await outbox.acknowledge(operation.operationId,ack,outbox.claimPending?claimToken:undefined);
    if(!applied){ deferred++; continue; }
    if(ack.status==="accepted") sent++; else rejected++;
  }
  return {sent,deferred,rejected};
}
export function retryDelay(attempts:number):number {
  const exponent=Math.min(Math.max(attempts,0),8);
  return Math.min(5_000*2**exponent,15*60_000);
}

export class IndexedDbSyncCursor {
  constructor(private readonly openDatabase: () => Promise<IDBDatabase> = openSyncDatabase,
    private readonly tenantId?: string) {}
  private get key(): string { return this.tenantId ? "lastChangeCursor:" + this.tenantId : "lastChangeCursor"; }
  async get(): Promise<string> {
    const db=await this.openDatabase();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(META_STORE,"readonly");
      const request=tx.objectStore(META_STORE).get(this.key);
      request.onsuccess=()=>resolve(typeof request.result==="string"?request.result:"0");
      request.onerror=()=>reject(request.error??new Error("Unable to read sync cursor"));
    });
  }
  async commit(cursor:string):Promise<void>{
    if(!/^(0|[1-9][0-9]*)$/.test(cursor)) throw new Error("Invalid sync cursor");
    const db=await this.openDatabase();
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(META_STORE,"readwrite");
      tx.objectStore(META_STORE).put(cursor,this.key);
      tx.oncomplete=()=>resolve(); tx.onerror=()=>reject(tx.error); tx.onabort=()=>reject(tx.error);
    });
  }
}
