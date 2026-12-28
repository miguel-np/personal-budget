import type {HistoryRetirementScope} from './approved-restore-history-retirement.js';
import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from './approved-restore-api-prebind.js';
import {setTimeout as delay} from 'node:timers/promises';
import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {assertApprovedRestoreRestartAdmission,readApprovedRestoreStartupMarkerAfterStart,readApprovedRestoreStartupMarkerAfterBind} from './approved-restore-startup-marker.js';
import {assertApprovedRestoreMountedActual,assertApprovedRestoreMountedActualAfterBind,assertApprovedRestoreMountExpectationBeforeStart,prepareApprovedRestoreMountExpectation,releaseApprovedRestoreMountExpectation,verifyApprovedRestoreMountedActual,type RunningExecutionScope,type ApprovedRestoreMountedActual,type ApprovedRestoreMountExpectation} from './approved-restore-mounted-actual.js';
import {assertApprovedRestoreCacheEnrollmentForRunning,type PrivateCacheMarkerEvidence} from './approved-restore-cache-enrollment.js';
import {encodeApprovedRestoreStartupRecord,nextApprovedRestoreStartupRecord,type ApprovedRestoreStartupRecord} from './approved-restore-startup-record.js';
import {cacheMarkerEvidence,type RunningCacheTopology,type StartupMarkerTopology} from './restore-cache-enrollment-topology.js';
import {existingActualContainer,inspectApprovedContainerHealth,readApprovedLocalConfig,runApprovedDocker} from './actual-runtime-preflight.js';
import {closeRotationHandles,fdPath,metadata,openMaintenanceParents,openPrivateFile,readPrivateBytes,verifyRotationScope,writeExclusivePrivateFile} from './maintenance-rotation-files.js';
export type {RunningExecutionScope} from './approved-restore-mounted-actual.js';
declare const brand:unique symbol;
export interface ApprovedRestoreRunningProof{readonly [brand]:true}
const unavailable=()=>Error('Exact restored Actual running transition unavailable. Preserve all roots, keep gates fenced and do not retry.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
interface Binding{readonly scope:RunningExecutionScope;readonly expectation:ApprovedRestoreMountExpectation;readonly mounted:ApprovedRestoreMountedActual;readonly record:ApprovedRestoreStartupRecord;marker:PrivateCacheMarkerEvidence|null;ready:boolean;failed:boolean;busy:boolean;inventory?:{readonly probeProof:unknown;readonly markerProof:unknown}}
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function exact(scope:RunningExecutionScope,proof:unknown){const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;if(!b||b.failed||!b.scope.every((x,i)=>scope[i]===x))throw unavailable();return b;}
async function readResultMarker(b:Binding){
  const [root,lease]=b.scope,handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),name='.full-restore-preserved-startup-'+b.record.operationId+'.actual-started.json',path=join(fdPath(parents.hardened.handle),name);
    if(b.marker){const bytes=Buffer.from(encodeApprovedRestoreStartupRecord(b.record)),file=await openPrivateFile(path,BigInt(bytes.length),handles),actual=await readPrivateBytes(file);
      if(!actual.equals(bytes)||!equal(cacheMarkerEvidence(name,file.info,actual),b.marker))throw unavailable();}
    else if(await metadata(path))throw unavailable();
    await verifyRotationScope(root,lease,parents);
  }finally{await closeRotationHandles(handles);}
}
/** Active exact mount/readback binding for the held-pair scope. No generic
 * marker basename, raw mount result or restart fallback. */
export async function readApprovedRestoreRunningScope(...args:[...RunningExecutionScope,runningProof:unknown]):Promise<{startup:StartupMarkerTopology;running:RunningCacheTopology}>{
  const scope=args.slice(0,12) as RunningExecutionScope,b=exact(scope,args[12]);
  if(!b.busy)throw unavailable();const startup=await readApprovedRestoreStartupMarkerAfterStart(...scope);
  const mounted=await assertApprovedRestoreMountedActual(...scope,b.expectation,b.mounted);
  if(!equal(mounted.mountIdentity,b.record.mountIdentity))throw unavailable();await readResultMarker(b);
  const inventory=b.inventory?await exactInventory(scope,args[12],b):undefined;
  return {startup,running:{scope:[...scope],expectation:b.expectation,mountedProof:b.mounted,record:structuredClone(b.record),marker:b.marker?structuredClone(b.marker):null,...(inventory?{inventory}:{})}};
}
async function waitHealthy(scope:RunningExecutionScope,id:string){
  const [root]=scope,config=await readApprovedLocalConfig(root),deadline=Date.now()+60_000;
  for(;;){if(await existingActualContainer(root)!==id)throw unavailable();if(await inspectApprovedContainerHealth(root,config.runtime,config.dataDirectory))return;if(Date.now()>=deadline)throw unavailable();await delay(250);}
}
async function persistResult(b:Binding){
  const [root,lease]=b.scope,handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),name='.full-restore-preserved-startup-'+b.record.operationId+'.actual-started.json',bytes=Buffer.from(encodeApprovedRestoreStartupRecord(b.record));
    await verifyRotationScope(root,lease,parents);
    b.marker=cacheMarkerEvidence(name,await writeExclusivePrivateFile(join(fdPath(parents.hardened.handle),name),bytes),bytes);await parents.hardened.handle.sync();
  }finally{await closeRotationHandles(handles);}
}
/** One fixed start of the already approved stopped container. No replacement,
 * automatic repeat, rollback or API/frontend admission. */
export async function executeApprovedRestoreContainerStart(...scope:RunningExecutionScope):Promise<ApprovedRestoreRunningProof>{
  const admission=scope[11];if(!admission||typeof admission!=='object'||attempted.has(admission))throw unavailable();
  const record=await assertApprovedRestoreRestartAdmission(...scope);if(attempted.has(admission))throw unavailable();attempted.add(admission);
  const expectation=await prepareApprovedRestoreMountExpectation(...scope);let b:Binding|undefined;
  try{
    await assertApprovedRestoreMountExpectationBeforeStart(...scope,expectation);
    const result=await runApprovedDocker(scope[0],['container','start',record.containerId]);if(result.stdout.trim()!==record.containerId)throw unavailable();
    await waitHealthy(scope,record.containerId);
    const mounted=await verifyApprovedRestoreMountedActual(...scope,expectation),observed=await assertApprovedRestoreMountedActual(...scope,expectation,mounted);
    const next=nextApprovedRestoreStartupRecord(record,{kind:'actual-started',mountIdentity:observed.mountIdentity}),proof=Object.freeze(Object.create(null)) as ApprovedRestoreRunningProof;
    b={scope:[...scope],expectation,mounted,record:next,marker:null,ready:false,failed:false,busy:true};bindings.set(proof,b);
    await assertApprovedRestoreCacheEnrollmentForRunning(...scope,proof);await persistResult(b);
    await assertApprovedRestoreCacheEnrollmentForRunning(...scope,proof);b.ready=true;b.busy=false;return proof;
  }catch(error){if(b)b.failed=true;await releaseApprovedRestoreMountExpectation(...scope,expectation).catch(()=>undefined);throw error;}
}
export async function assertApprovedRestoreRunningTransition(...args:[...RunningExecutionScope,runningProof:unknown]){
  const scope=args.slice(0,12) as RunningExecutionScope,proof=args[12],b=exact(scope,proof);if(!b.ready||b.busy||!b.marker)throw unavailable();b.busy=true;
  try{const mounted=await assertApprovedRestoreMountedActual(...scope,b.expectation,b.mounted);await assertApprovedRestoreCacheEnrollmentForRunning(...scope,proof);return Object.freeze({record:structuredClone(b.record),...mounted});}
  catch(error){b.failed=true;await releaseApprovedRestoreMountExpectation(...scope,b.expectation).catch(()=>undefined);throw error;}finally{b.busy=false;}
}

async function exactInventory(scope:RunningExecutionScope,runningProof:unknown,b:Binding):Promise<StartupMarkerTopology>{
  if(!b.inventory)throw unavailable();const {probeProof,markerProof}=b.inventory;
  const {readApprovedRestoreInventoryMarkerScope}=await import('./approved-restore-inventory-marker.js');
  const {readApprovedRestoreInventorySummaryForMarker}=await import('./approved-restore-inventory-probe.js');
  const grant=await readApprovedRestoreInventorySummaryForMarker(...scope,runningProof,probeProof,markerProof);
  const current=await readApprovedRestoreInventoryMarkerScope(...scope,runningProof,probeProof,markerProof);
  const expected=nextApprovedRestoreStartupRecord(b.record,{kind:'inventory-observed',inventoryHash:grant.inventoryHash,previousBudget:grant.previousBudget});
  if(!equal(current.record,expected))throw unavailable();return current;
}
/** Only the exact private ready/actively-written inventory marker and its
 * actual probe receipt may coexist with the original running transition. */
export async function assertApprovedRestoreRunningTransitionForInventory(...args:[...RunningExecutionScope,runningProof:unknown,probeProof:unknown,inventoryMarkerProof:unknown]){
  const scope=args.slice(0,12) as RunningExecutionScope,proof=args[12],b=exact(scope,proof);
  if(!b.ready||b.busy||!b.marker||!args[13]||!args[14])throw unavailable();
  b.busy=true;b.inventory={probeProof:args[13],markerProof:args[14]};
  try{const mounted=await assertApprovedRestoreMountedActual(...scope,b.expectation,b.mounted);const inventory=await exactInventory(scope,proof,b);
    await assertApprovedRestoreCacheEnrollmentForRunning(...scope,proof);return Object.freeze({record:inventory.record,...mounted});
  }catch(error){b.failed=true;await releaseApprovedRestoreMountExpectation(...scope,b.expectation).catch(()=>undefined);throw error;}finally{delete b.inventory;b.busy=false;}
}

/** Same exact retained mount expectation and marker receipts after genuine
 * fresh API bind; no dependence on the old API port refusing connections. */
export async function readApprovedRestoreRunningScopeAfterBind(scope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,expectedInventory:ApprovedRestoreStartupRecord):Promise<{startup:StartupMarkerTopology;running:RunningCacheTopology}>{
  const original=scope.slice(0,12) as RunningExecutionScope,b=exact(original,scope[12]);
  if(!b.ready||!b.marker||b.busy)throw unavailable();b.busy=true;
  try{
    const startup=await readApprovedRestoreStartupMarkerAfterBind(scope,prebind,controller),mounted=await assertApprovedRestoreMountedActualAfterBind(scope,prebind,controller,b.expectation,b.mounted);
    if(!equal(mounted.mountIdentity,b.record.mountIdentity))throw unavailable();await readResultMarker(b);
    const {readApprovedRestoreInventoryMarkerScope}=await import('./approved-restore-inventory-marker.js');
    const inventory=await readApprovedRestoreInventoryMarkerScope(...scope);
    if(!equal(inventory.record,expectedInventory))throw unavailable();
    return {startup,running:{scope:original,expectation:b.expectation,mountedProof:b.mounted,record:structuredClone(b.record),marker:structuredClone(b.marker),inventory}};
  }catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}

export async function readApprovedRestoreRunningScopeAfterRetirement(args:HistoryRetirementScope):Promise<RunningCacheTopology>{
  const [scope]=args,original=scope.slice(0,12) as RunningExecutionScope,b=exact(original,scope[12]);
  if(!b.ready||!b.marker||b.busy)throw unavailable();b.busy=true;
  try{const {assertApprovedRestoreMountedActualAfterRetirement}=await import('./approved-restore-mounted-actual.js');
    const mounted=await assertApprovedRestoreMountedActualAfterRetirement(args,b.expectation,b.mounted);if(!equal(mounted.mountIdentity,b.record.mountIdentity))throw unavailable();
    return {scope:original,expectation:b.expectation,mountedProof:b.mounted,record:structuredClone(b.record),marker:null};
  }catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}

export async function assertApprovedRestoreRunningAfterFreshLease(root:string,lease:unknown,args:HistoryRetirementScope){
  const [scope]=args,original=scope.slice(0,12) as RunningExecutionScope,b=exact(original,scope[12]);
  if(!b.ready||b.busy)throw unavailable();b.busy=true;
  try{const {assertApprovedRestoreMountedAfterFreshLease}=await import('./approved-restore-mounted-actual.js');return await assertApprovedRestoreMountedAfterFreshLease(root,lease,args,b.expectation,b.mounted);}
  catch(error){b.failed=true;throw error;}finally{b.busy=false;}
}
export async function releaseApprovedRestoreRetiredMount(args:HistoryRetirementScope):Promise<void>{
  const [scope]=args,original=scope.slice(0,12) as RunningExecutionScope,b=exact(original,scope[12]);if(b.busy)throw unavailable();b.failed=true;await releaseApprovedRestoreMountExpectation(...original,b.expectation);
}
