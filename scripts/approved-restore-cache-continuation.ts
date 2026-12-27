import type {ApprovedRestoreApiPrebind,RestoreApiPrebindScope} from './approved-restore-api-prebind.js';
import type {RunningExecutionScope} from "./approved-restore-mounted-actual.js";
import type {StartupMarkerScope} from './approved-restore-startup-transition.js';
import type {FileHandle} from 'node:fs/promises';
import {assertApprovedRestoreCompletedSwitch} from './approved-restore-root-move.js';
import {readApprovedInstalledRestoreTranscript} from './approved-restore-journal.js';
import {captureFixedRestoreRoots,openFixedRestoreRoots} from './restore-physical-roots.js';
import {closeRotationHandles,openMaintenanceParents,verifyRotationScope} from './maintenance-rotation-files.js';
import type {CacheEnrollmentScope,CacheEnrollmentObservation} from './approved-restore-cache-enrollment.js';
import type {RestoreCacheTopologyRequest} from './restore-cache-enrollment-topology.js';
declare const brand:unique symbol;
export interface ApprovedRestoreCacheContinuation{readonly [brand]:true}
const unavailable=()=>Error('Approved restore cache continuation unavailable; preserve all roots and copies.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
interface Binding{readonly scope:CacheEnrollmentScope;readonly base:Omit<RestoreCacheTopologyRequest,'observation'>;latest?:CacheEnrollmentObservation;active?:RestoreCacheTopologyRequest;failed:boolean}
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function exact(scope:CacheEnrollmentScope,proof:unknown){const b=proof&&typeof proof==='object'?bindings.get(proof):undefined;if(!b||b.failed||!b.scope.every((x,i)=>scope[i]===x))throw unavailable();return b;}
export async function prepareApprovedRestoreCacheContinuation(...scope:CacheEnrollmentScope):Promise<ApprovedRestoreCacheContinuation>{
  const completion=scope[7];if(!completion||typeof completion!=='object'||attempted.has(completion))throw unavailable();attempted.add(completion);
  const [root,lease,permit,journal,safety,stage,preserved]=scope,handles:FileHandle[]=[];
  try{
    const complete=await assertApprovedRestoreCompletedSwitch(root,lease,permit,journal,safety,stage,preserved,completion);
    const transcript=await readApprovedInstalledRestoreTranscript(...scope);
    const parents=await openMaintenanceParents(root,lease,handles),anchors=await openFixedRestoreRoots(parents.hardened,handles);
    const before=await captureFixedRestoreRoots(anchors,parents.hardened.info.dev);
    if(!equal(before.witness,complete.live)||before.trees.legacy.has('sdk-cache-v1'))throw unavailable();
    await verifyRotationScope(root,lease,parents,Object.values(anchors));
    if(!equal(complete,await assertApprovedRestoreCompletedSwitch(root,lease,permit,journal,safety,stage,preserved,completion)))throw unavailable();
    const proof=Object.freeze(Object.create(null)) as ApprovedRestoreCacheContinuation;
    bindings.set(proof,{scope:[...scope],base:{record:transcript.record,installedRecordHash:transcript.installedRecordHash,beforeLegacy:before.trees.legacy},failed:false});return proof;
  }finally{await closeRotationHandles(handles);}
}
function level(o:CacheEnrollmentObservation){return o.created?2:o.cache?1:0;}
function next(previous:CacheEnrollmentObservation|undefined,o:CacheEnrollmentObservation){
  if(!previous)return level(o)===0;
  if(level(o)===level(previous))return equal(o,previous);
  return level(o)===level(previous)+1&&equal(o.intent,previous.intent)&&(!previous.cache||equal(o.cache,previous.cache)&&equal(o.legacyAfter,previous.legacyAfter));
}
/** Only active original genuine enrollment check may resolve a topology
 * request. This is not a raw marker exemption or a restart authority. */
export function readApprovedRestoreCacheContinuationScope(...args:[...CacheEnrollmentScope,proof:unknown]):RestoreCacheTopologyRequest{
  const scope=args.slice(0,8) as CacheEnrollmentScope,b=exact(scope,args[8]);if(!b.active)throw unavailable();return b.active;
}
export async function assertApprovedRestoreCacheContinuation(...args:[...CacheEnrollmentScope,proof:ApprovedRestoreCacheContinuation,observation:CacheEnrollmentObservation]):Promise<void>{
  const scope=args.slice(0,8) as CacheEnrollmentScope,proof=args[8],o=args[9],b=exact(scope,proof);
  if(b.active||!next(b.latest,o))throw unavailable();
  b.active={...b.base,observation:structuredClone(o)};
  try{
    const {assertApprovedRestoreCacheArchiveScope}=await import('./approved-restore-retained-stage.js');
    await assertApprovedRestoreCacheArchiveScope(...scope,proof);
    b.latest=structuredClone(o);
  }catch(error){b.failed=true;throw error;}finally{delete b.active;}
}

/** Distinct exact marker continuation. Original verified enrollment and
 * opaque same-scope startup marker are both mandatory. */
export async function assertApprovedRestoreCacheContinuationForStartup(scope:CacheEnrollmentScope,proof:ApprovedRestoreCacheContinuation,observation:CacheEnrollmentObservation,startupScope:StartupMarkerScope,markerProof:unknown):Promise<void>{
  const b=exact(scope,proof);
  if(b.active||!b.latest?.created||!b.latest.cache||!equal(b.latest,observation)||!scope.every((value,index)=>value===startupScope[index]))throw unavailable();
  const {readApprovedRestoreStartupMarkerScope}=await import('./approved-restore-startup-marker.js');
  const startup=await readApprovedRestoreStartupMarkerScope(...startupScope,markerProof);
  b.active={...b.base,observation:structuredClone(observation),startup};
  try{const {assertApprovedRestoreCacheArchiveScope}=await import('./approved-restore-retained-stage.js');await assertApprovedRestoreCacheArchiveScope(...scope,proof);}
  catch(error){b.failed=true;throw error;}finally{delete b.active;}
}

/** Actual mounted running continuation only. Both original archive descriptor
 * sets remain held through the same stage/preserved anchors and the only
 * permitted live raw Actual content changes. */
export async function assertApprovedRestoreCacheContinuationForRunning(scope:CacheEnrollmentScope,proof:ApprovedRestoreCacheContinuation,observation:CacheEnrollmentObservation,runningScope:RunningExecutionScope,runningProof:unknown):Promise<void>{
  const b=exact(scope,proof);
  if(b.active||!b.latest?.created||!b.latest.cache||!equal(b.latest,observation)||!scope.every((value,index)=>value===runningScope[index]))throw unavailable();
  const {readApprovedRestoreRunningScope}=await import('./approved-restore-running-transition.js');
  const {startup,running}=await readApprovedRestoreRunningScope(...runningScope,runningProof);
  b.active={...b.base,observation:structuredClone(observation),startup,running};
  try{const {assertApprovedRestoreCacheArchiveScope}=await import('./approved-restore-retained-stage.js');await assertApprovedRestoreCacheArchiveScope(...scope,proof);}
  catch(error){b.failed=true;throw error;}finally{delete b.active;}
}

/** Exact genuine fresh parent-held topology only, still the original
 * enrollment binding and held selected/safety archive descriptors. */
export async function assertApprovedRestoreCacheContinuationForPostbind(scope:CacheEnrollmentScope,proof:ApprovedRestoreCacheContinuation,observation:CacheEnrollmentObservation,postbindScope:RestoreApiPrebindScope,prebind:ApprovedRestoreApiPrebind,controller:unknown,topologyProof:unknown):Promise<void>{
  const b=exact(scope,proof);
  if(b.active||!b.latest?.created||!b.latest.cache||!equal(b.latest,observation)||!scope.every((value,index)=>value===postbindScope[index]))throw unavailable();
  const {readApprovedRestorePostbindArchiveRequest}=await import('./approved-restore-postbind-topology.js');
  const postbind=readApprovedRestorePostbindArchiveRequest(postbindScope,prebind,controller,topologyProof);
  const {readApprovedRestoreRunningScopeAfterBind,readApprovedRestoreRunningScopeAfterRetirement}=await import('./approved-restore-running-transition.js');
  if(postbind.historyScope){const running=await readApprovedRestoreRunningScopeAfterRetirement(postbind.historyScope);b.active={...b.base,observation:structuredClone(observation),running,postbind};}
  else{const {startup,running}=await readApprovedRestoreRunningScopeAfterBind(postbindScope,prebind,controller,postbind.baseline.grant.record);b.active={...b.base,observation:structuredClone(observation),startup,running,postbind};}
  try{const {assertApprovedRestoreCacheArchiveScope}=await import('./approved-restore-retained-stage.js');await assertApprovedRestoreCacheArchiveScope(...scope,proof);}
  catch(error){b.failed=true;throw error;}finally{delete b.active;}
}
