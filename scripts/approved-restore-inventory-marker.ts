import {createHash} from 'node:crypto';
import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {assertApprovedRestoreRunningTransition,assertApprovedRestoreRunningTransitionForInventory} from './approved-restore-running-transition.js';
import {assertApprovedRestoreInventoryProbe,readApprovedRestoreInventoryProbeGrantForMarker,reserveApprovedRestoreInventoryMarker,sealApprovedRestoreInventoryMarker,invalidateApprovedRestoreInventoryMarker,type RestoreInventoryProbeScope} from './approved-restore-inventory-probe.js';
import {decodeApprovedRestoreStartupRecord,encodeApprovedRestoreStartupRecord,nextApprovedRestoreStartupRecord,type ApprovedRestoreStartupRecord} from './approved-restore-startup-record.js';
import {closeRotationHandles,fdPath,metadata,openMaintenanceParents,openPrivateFile,readPrivateBytes,verifyRotationScope,writeExclusivePrivateFile} from './maintenance-rotation-files.js';
import {directoryIdentity} from './restore-physical-roots.js';
import type {PrivateCacheMarkerEvidence} from './approved-restore-cache-enrollment.js';
import type {BigIntStats} from 'node:fs';
export type InventoryMarkerScope=[...RestoreInventoryProbeScope,probeProof:unknown];
declare const markerBrand:unique symbol;
export interface ApprovedRestoreInventoryMarker{readonly [markerBrand]:true}
const unavailable=()=>Error('Exact restored inventory marker unavailable; preserve all copies and keep both gates fenced.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>(),writers=new WeakMap<object,{readonly scope:InventoryMarkerScope;readonly record:ApprovedRestoreStartupRecord}>();
interface Binding{readonly scope:InventoryMarkerScope;readonly record:ApprovedRestoreStartupRecord;readonly bytes:Buffer;readonly marker:PrivateCacheMarkerEvidence;ready:boolean}
function exact(a:InventoryMarkerScope,b:InventoryMarkerScope){return a.length===b.length&&a.every((v,i)=>v===b[i]);}
function evidence(name:string,info:BigIntStats,bytes:Buffer):PrivateCacheMarkerEvidence{return Object.freeze({name,identity:Object.freeze({...directoryIdentity(info),nlink:String(info.nlink),size:String(info.size),mtimeNs:String(info.mtimeNs),ctimeNs:String(info.ctimeNs)}),digest:digest(bytes)});}
function binding(scope:InventoryMarkerScope,proof:unknown){const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;if(!b||!exact(scope,b.scope))throw unavailable();return b;}
/** Internal synchronous proof of the actual in-flight, fixed writer. */
export function assertApprovedRestoreInventoryMarkerWriter(scope:InventoryMarkerScope,proof:unknown,hash:string,previous:'present'|'absent'):void{
  const w=proof&&typeof proof==='object'?writers.get(proof):undefined;if(!w||!exact(scope,w.scope)||w.record.inventoryHash!==hash||w.record.previousBudget!==previous)throw unavailable();
}
/** Fixed actual inventory marker. The specialized running authority may use
 * only this opaque same-scope record, never arbitrary filename evidence. */
export async function readApprovedRestoreInventoryMarkerScope(...args:[...InventoryMarkerScope,proof:unknown]){
  const scope=args.slice(0,-1) as InventoryMarkerScope,b=binding(scope,args.at(-1)),[root,lease]=scope;
  const handles:FileHandle[]=[];
  try{const parents=await openMaintenanceParents(root,lease,handles),file=await openPrivateFile(join(fdPath(parents.hardened.handle),b.marker.name),BigInt(b.bytes.length),handles),bytes=await readPrivateBytes(file);
    if(!bytes.equals(b.bytes)||!equal(evidence(b.marker.name,file.info,bytes),b.marker)||!equal(decodeApprovedRestoreStartupRecord(bytes.toString('utf8')),b.record))throw unavailable();
    await verifyRotationScope(root,lease,parents);return Object.freeze({record:b.record,marker:b.marker});
  }finally{await closeRotationHandles(handles);}
}
export async function prepareApprovedRestoreInventoryMarker(...scope:InventoryMarkerScope):Promise<ApprovedRestoreInventoryMarker>{
  const probe=scope.at(-1);if(!probe||typeof probe!=='object'||attempted.has(probe))throw unavailable();attempted.add(probe);
  const running=scope.slice(0,-1) as RestoreInventoryProbeScope,[root,lease]=scope;
  const handles:FileHandle[]=[];let proof:ApprovedRestoreInventoryMarker|undefined;
  try{
    const current=await assertApprovedRestoreRunningTransition(...running as Parameters<typeof assertApprovedRestoreRunningTransition>),observed=await assertApprovedRestoreInventoryProbe(...scope);
    const record=nextApprovedRestoreStartupRecord(current.record,{kind:'inventory-observed',...observed}),bytes=Buffer.from(encodeApprovedRestoreStartupRecord(record)),name='.full-restore-preserved-startup-'+record.operationId+'.inventory-observed.json';
    const parents=await openMaintenanceParents(root,lease,handles),path=join(fdPath(parents.hardened.handle),name);
    if(await metadata(path)||!equal(current,await assertApprovedRestoreRunningTransition(...running as Parameters<typeof assertApprovedRestoreRunningTransition>))||!equal(observed,await assertApprovedRestoreInventoryProbe(...scope)))throw unavailable();
    proof=Object.freeze(Object.create(null)) as ApprovedRestoreInventoryMarker;writers.set(proof,{scope:[...scope],record});reserveApprovedRestoreInventoryMarker(running,probe,proof);
    const marker=evidence(name,await writeExclusivePrivateFile(path,bytes),bytes);await parents.hardened.handle.sync();
    const binding:Binding={scope:[...scope],record,bytes,marker,ready:false};bindings.set(proof,binding);
    await assertApprovedRestoreRunningTransitionForInventory(...running,probe,proof);
    await readApprovedRestoreInventoryMarkerScope(...scope,proof);
    try{await closeRotationHandles(handles);}finally{handles.length=0;}
    sealApprovedRestoreInventoryMarker(running,probe,proof);binding.ready=true;return proof;
  }catch(error){if(proof)bindings.delete(proof);await invalidateApprovedRestoreInventoryMarker(running,probe).catch(()=>undefined);throw error;}
  finally{if(proof)writers.delete(proof);await closeRotationHandles(handles);}
}
export async function assertApprovedRestoreInventoryMarker(...args:[...InventoryMarkerScope,proof:unknown]){
  const scope=args.slice(0,-1) as InventoryMarkerScope,proof=args.at(-1),b=binding(scope,proof);if(!b.ready)throw unavailable();
  await assertApprovedRestoreRunningTransitionForInventory(...scope,proof);return structuredClone(b.record);
}
/** Historical normalized inventory remains memory-only; the durable marker holds
 * only a digest and prior-presence decision. Same actual running scope. */
export async function assertApprovedRestoreInventoryGrant(...args:[...InventoryMarkerScope,proof:unknown]){
  const scope=args.slice(0,-1) as InventoryMarkerScope,record=await assertApprovedRestoreInventoryMarker(...args),data=await readApprovedRestoreInventoryProbeGrantForMarker(...scope,args.at(-1));
  if(record.inventoryHash!==data.inventoryHash||record.previousBudget!==data.previousBudget)throw unavailable();await assertApprovedRestoreInventoryMarker(...args);return Object.freeze({...data,record});
}
