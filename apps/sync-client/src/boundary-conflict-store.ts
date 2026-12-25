import { BOUNDARY_CONFLICT_STORE, openSyncDatabase } from "./outbox.js";
import type { BoundaryMutation } from "./boundary-conflicts.js";

export interface BoundaryConflictStore {
  save(mutation: BoundaryMutation): Promise<void>;
  get(operationId: string): Promise<BoundaryMutation | undefined>;
  list(status?: BoundaryMutation["status"]): Promise<BoundaryMutation[]>;
}

/**
 * Device-local durable storage for pending and conflicted plot boundaries.
 * Tenant/device scope is injected by the authenticated host, never read from
 * the mutation payload. Credentials and access tokens are not stored here.
 */
export class IndexedDbBoundaryConflictStore implements BoundaryConflictStore {
  constructor(
    private readonly tenantId: string,
    private readonly deviceId: string,
    private readonly openDb: () => Promise<IDBDatabase> = openSyncDatabase
  ) {
    if (!tenantId.trim() || !deviceId.trim()) throw new Error("tenantId and deviceId are required");
  }

  async save(mutation: BoundaryMutation): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(BOUNDARY_CONFLICT_STORE,"readwrite");
      tx.objectStore(BOUNDARY_CONFLICT_STORE).put({
        ...mutation,
        tenantId:this.tenantId,
        deviceId:this.deviceId
      });
      tx.oncomplete=()=>resolve();
      tx.onerror=()=>reject(tx.error??new Error("Unable to persist boundary mutation"));
      tx.onabort=()=>reject(tx.error??new Error("Boundary mutation persistence aborted"));
    });
  }

  async get(operationId:string):Promise<BoundaryMutation|undefined>{
    const db=await this.openDb();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(BOUNDARY_CONFLICT_STORE,"readonly");
      const request=tx.objectStore(BOUNDARY_CONFLICT_STORE).get([this.tenantId,this.deviceId,operationId]);
      request.onsuccess=()=>{
        const row=request.result as (BoundaryMutation & {tenantId?:string;deviceId?:string})|undefined;
        resolve(row?.tenantId===this.tenantId && row.deviceId===this.deviceId
          ? stripScope(row) : undefined);
      };
      request.onerror=()=>reject(request.error??new Error("Unable to read boundary mutation"));
    });
  }

  async list(status?:BoundaryMutation["status"]):Promise<BoundaryMutation[]>{
    const db=await this.openDb();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(BOUNDARY_CONFLICT_STORE,"readonly");
      const request=tx.objectStore(BOUNDARY_CONFLICT_STORE).getAll();
      request.onsuccess=()=>{
        const rows=(request.result as Array<BoundaryMutation & {tenantId?:string;deviceId?:string}>)
          .filter(row=>row.tenantId===this.tenantId && row.deviceId===this.deviceId)
          .filter(row=>status===undefined || row.status===status)
          .map(stripScope)
          .sort((a,b)=>a.createdAt-b.createdAt);
        resolve(rows);
      };
      request.onerror=()=>reject(request.error??new Error("Unable to list boundary mutations"));
    });
  }
}

function stripScope(row:BoundaryMutation & {tenantId?:string;deviceId?:string}):BoundaryMutation {
  const {tenantId:_tenantId,deviceId:_deviceId,...mutation}=row;
  return mutation;
}
