import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from './approved-restore-api-prebind.js';
import {assertApprovedRestorePostbindArchiveScope,readApprovedRestorePostbindTopologyBaseline} from './approved-restore-postbind-topology.js';
import {assertApprovedRestoreOperationAfterBind} from './approved-restore-review.js';
import {encodeApprovedRestoreStartupRecord,nextApprovedRestoreStartupRecord,type ApprovedRestoreStartupRecord} from './approved-restore-startup-record.js';
import {cacheMarkerEvidence,type StartupMarkerTopology} from './restore-cache-enrollment-topology.js';
import {closeRotationHandles,fdPath,metadata,openMaintenanceParents,openPrivateFile,readPrivateBytes,verifyRotationScope,writeExclusivePrivateFile} from './maintenance-rotation-files.js';
declare const brand:unique symbol;
export interface ApprovedRestoreFencedReadyMarkers{readonly [brand]:true}
const unavailable=()=>Error('Exact restored fresh fenced API readiness markers unavailable. Keep both gates fenced.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
interface Binding{readonly scope:RestoreApiPrebindScope;readonly prebind:ApprovedRestoreApiPrebind;readonly controller:unknown;readonly topologyProof:unknown;readonly apiStarted:StartupMarkerTopology;fencedReady:StartupMarkerTopology|null;ready:boolean;failed:boolean}
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function exact(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown,proof:unknown){
  const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;if(!b||b.failed||b.prebind!==prebind||b.controller!==controller||b.topologyProof!==topologyProof||!b.scope.every((x,i)=>scope[i]===x))throw unavailable();return b;
}
async function recordPair(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown){
  const baseline=readApprovedRestorePostbindTopologyBaseline(scope,prebind,topologyProof),authority=await assertApprovedRestoreOperationAfterBind(scope,prebind,controller),ready=authority.readiness;
  if(authority.freshApiBootId!==baseline.view.freshApiBootId||ready.inventoryDigest!==baseline.view.inventoryDigest)throw unavailable();
  const api=nextApprovedRestoreStartupRecord(baseline.grant.record,{kind:'api-started',freshApiBootId:authority.freshApiBootId});
  const fenced=nextApprovedRestoreStartupRecord(api,{kind:'fenced-ready',status:ready.status,contextKey:ready.contextKey,movementContext:ready.movementContext});
  return {api,fenced};
}
async function write(scope:RestoreApiPrebindScope,record:ApprovedRestoreStartupRecord,suffix:'api-started'|'fenced-ready',verify:()=>Promise<void>):Promise<StartupMarkerTopology>{
  const [root,lease]=scope,handles:FileHandle[]=[];
  try{const parents=await openMaintenanceParents(root,lease,handles),name='.full-restore-preserved-startup-'+record.operationId+'.'+suffix+'.json',bytes=Buffer.from(encodeApprovedRestoreStartupRecord(record)),path=join(fdPath(parents.hardened.handle),name);
    if(await metadata(path))throw unavailable();await verifyRotationScope(root,lease,parents);await verify();
    const marker=cacheMarkerEvidence(name,await writeExclusivePrivateFile(path,bytes),bytes);await parents.hardened.handle.sync();return {record,marker};
  }finally{await closeRotationHandles(handles);}
}
async function read(scope:RestoreApiPrebindScope,expected:StartupMarkerTopology){
  const [root,lease]=scope,handles:FileHandle[]=[];
  try{const parents=await openMaintenanceParents(root,lease,handles),bytes=Buffer.from(encodeApprovedRestoreStartupRecord(expected.record)),file=await openPrivateFile(join(fdPath(parents.hardened.handle),expected.marker.name),BigInt(bytes.length),handles),actual=await readPrivateBytes(file);
    if(!actual.equals(bytes)||!equal(cacheMarkerEvidence(expected.marker.name,file.info,actual),expected.marker))throw unavailable();await verifyRotationScope(root,lease,parents);
  }finally{await closeRotationHandles(handles);}
}
/** Only exact private actual marker tokens, including writer's API-only
 * intermediate phase. No raw basename, callback or structural authority. */
export async function readApprovedRestoreApiReadyMarkerScope(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown,markerProof:unknown){
  const b=exact(scope,prebind,controller,topologyProof,markerProof),current=await recordPair(scope,prebind,controller,topologyProof);
  if(!equal(current.api,b.apiStarted.record)||b.fencedReady&&!equal(current.fenced,b.fencedReady.record))throw unavailable();
  await read(scope,b.apiStarted);if(b.fencedReady)await read(scope,b.fencedReady);return {apiStarted:structuredClone(b.apiStarted),fencedReady:b.fencedReady?structuredClone(b.fencedReady):null};
}
/** Immutable, fsynced API-started and fenced-ready records only after actual
 * new child and original held archive/topology are independently verified. */
export async function prepareApprovedRestoreFencedReadyMarkers(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown):Promise<ApprovedRestoreFencedReadyMarkers>{
  if(!topologyProof||typeof topologyProof!=='object'||attempted.has(topologyProof))throw unavailable();attempted.add(topologyProof);
  const current=await recordPair(scope,prebind,controller,topologyProof);let b:Binding|undefined;
  try{
    const apiStarted=await write(scope,current.api,'api-started',()=>assertApprovedRestorePostbindArchiveScope(scope,prebind,controller,topologyProof));
    const proof=Object.freeze(Object.create(null)) as ApprovedRestoreFencedReadyMarkers;
    b={scope:[...scope],prebind,controller,topologyProof,apiStarted,fencedReady:null,ready:false,failed:false};bindings.set(proof,b);
    await assertApprovedRestorePostbindArchiveScope(scope,prebind,controller,topologyProof,proof);
    b.fencedReady=await write(scope,current.fenced,'fenced-ready',()=>assertApprovedRestorePostbindArchiveScope(scope,prebind,controller,topologyProof,proof));
    await assertApprovedRestorePostbindArchiveScope(scope,prebind,controller,topologyProof,proof);b.ready=true;return proof;
  }catch(error){if(b)b.failed=true;throw error;}
}
export async function assertApprovedRestoreFencedReadyMarkers(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown,markerProof:unknown):Promise<ApprovedRestoreStartupRecord>{
  const b=exact(scope,prebind,controller,topologyProof,markerProof);if(!b.ready||!b.fencedReady)throw unavailable();
  await assertApprovedRestorePostbindArchiveScope(scope,prebind,controller,topologyProof,markerProof);return structuredClone(b.fencedReady.record);
}
