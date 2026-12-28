import {observeRestoreProofStep as trace} from './restore-proof-diagnostics.mjs';
import {assertApprovedRestoreSwitchProgress,recordApprovedRestorePreservationOpen,beginApprovedRestoreRootMove,recordApprovedRestoreRootMove,recordApprovedRestoreInstalled} from './approved-restore-journal.js';
import {assertApprovedRestoreMovementArchiveScope} from './approved-restore-retained-stage.js';
import {assertApprovedRestoreOriginalStoppedContainer,assertApprovedRestorePreservationNativeHelper,prepareApprovedRestorePreservation,prepareApprovedRestoreRootMove,releaseApprovedRestoreRecordedMove,type InitialRestoreMoveScope,type RestoreMoveScope} from './approved-restore-move-intent.js';
import {executeApprovedRestoreRootMove,type ApprovedRestoreCompletedSwitchProof} from './approved-restore-root-move.js';
import {restoreKinds,type RestorePreservedRoots} from './restore-physical-roots.js';
import {restoreMoveOrder,type RestoreSwitchCompletionEvidence,type RestoreSwitchProgress} from './approved-restore-journal-record.js';

const unavailable=()=>Error('Exact completed physical restore unavailable. Preserve the journal and all old roots; do not retry.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
interface Binding{readonly scope:RestoreMoveScope;readonly nativeHelper:unknown;readonly progress:RestoreSwitchProgress;readonly evidence:RestoreSwitchCompletionEvidence;readonly containerId:string;busy:boolean}
const bindings=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function completion(progress:RestoreSwitchProgress):RestoreSwitchCompletionEvidence{
  if(progress.moves.length!==restoreMoveOrder.length||progress.moves.some((move,index)=>!move.result||move.action!==restoreMoveOrder[index]?.action||move.root!==restoreMoveOrder[index]?.root))throw unavailable();
  const live={} as Record<string,RestorePreservedRoots[keyof RestorePreservedRoots]>,preserved={} as typeof live;
  for(const move of progress.moves){
    if(!move.result?.sourceAbsent||!move.result.parentsSynced)throw unavailable();
    (move.action==='preserve'?preserved:live)[move.root]=move.result.destination;
  }
  if(restoreKinds.some(kind=>!live[kind]||!preserved[kind]))throw unavailable();
  return {live:live as unknown as RestorePreservedRoots,preserved:preserved as unknown as RestorePreservedRoots,stageEmpty:true,parentsSynced:true,sdkCache:'pristine-confirmed'};
}
async function current(scope:RestoreMoveScope,nativeHelper:unknown){
  const [root,lease,permit,journal,safety,stage,preserved]=scope;
  await assertApprovedRestorePreservationNativeHelper(...scope,nativeHelper);
  const containerId=await assertApprovedRestoreOriginalStoppedContainer(...scope);
  const recorded=await assertApprovedRestoreSwitchProgress(root,lease,journal,permit,safety,stage,preserved),progress=recorded.progress;
  if(!progress||!['install-moving','install-verified'].includes(recorded.phase))throw unavailable();
  const evidence=completion(progress);
  if(progress.completion&&!equal(progress.completion,evidence))throw unavailable();
  if((recorded.phase==='install-verified')!==Boolean(progress.completion))throw unavailable();
  const pair=await assertApprovedRestoreMovementArchiveScope(...scope);
  if(pair.state!=='exact_recorded'||pair.next!==null||!equal(pair.progress,progress))throw unavailable();
  // Held pair's final physical topology rechecks all six exact roots,
  // preserved old data, empty stage and pristine distinct replacement cache.
  return {progress,evidence,containerId};
}
export async function prepareApprovedRestoreCompletedSwitch(...args:[...RestoreMoveScope,nativeHelper:unknown]):Promise<ApprovedRestoreCompletedSwitchProof>{
  const scope=args.slice(0,7) as RestoreMoveScope,nativeHelper=args[7],preserved=scope[6];
  if(!preserved||typeof preserved!=='object'||attempted.has(preserved))throw unavailable();
  const before=await current(scope,nativeHelper);
  if(before.progress.completion||attempted.has(preserved))throw unavailable();attempted.add(preserved);
  if(!equal(before,await current(scope,nativeHelper)))throw unavailable();
  const proof=Object.freeze(Object.create(null)) as ApprovedRestoreCompletedSwitchProof;
  bindings.set(proof,{scope:Object.freeze([...scope]) as RestoreMoveScope,nativeHelper,...before,busy:false});return proof;
}
/** Aggregate actual proof only, neither raw journal nor physical observation
 * authorizes an install record or a restart. Repeat same original stopped
 * runtime and held pair immediately before the final durable record. */
export async function assertApprovedRestoreCompletedSwitch(...args:[...RestoreMoveScope,proof:unknown]):Promise<RestoreSwitchCompletionEvidence>{
  const scope=args.slice(0,7) as RestoreMoveScope,proof=args[7],b=proof&&typeof proof==='object'?bindings.get(proof):undefined;
  if(!b||b.busy||!b.scope.every((value,index)=>value===scope[index]))throw unavailable();b.busy=true;
  try{
    const observed=await current(scope,b.nativeHelper);
    const original={...observed.progress,completion:null};
    if(!equal(original,b.progress)||observed.containerId!==b.containerId||!equal(observed.evidence,b.evidence))throw unavailable();
    return structuredClone(b.evidence);
  }catch(error){bindings.delete(proof as object);throw error;}
  finally{b.busy=false;}
}
/** Fixed single-pass actual switch after durable switching intent. All old
 * roots preserved first, all distinct restored roots installed next. The
 * native function accepts only opaque exact pending journal intent, not
 * caller names, commands, paths or an ordinary rename fallback. */
export async function runApprovedRestorePhysicalSwitch(...args:[...InitialRestoreMoveScope,nativeHelper:unknown]){
  const initial=args.slice(0,6) as InitialRestoreMoveScope,nativeHelper=args[6],[root,lease,permit,journal,safety,stage]=initial;
  const preservationProof=await trace('switch-preservation',()=>prepareApprovedRestorePreservation(...initial,nativeHelper));
  const scope:RestoreMoveScope=[...initial,preservationProof],writer=[root,lease,journal,permit,safety,stage,preservationProof] as const;
  await trace('switch-preservation-record',()=>recordApprovedRestorePreservationOpen(...writer));
  let ordinal=0;
  for(const _step of restoreMoveOrder){
    ordinal++;
    const move=await trace('switch-move-prepare',()=>prepareApprovedRestoreRootMove(...scope,nativeHelper),ordinal);
    await trace('switch-move-intent',()=>beginApprovedRestoreRootMove(...writer,move),ordinal);
    const result=await trace('switch-move-execute',()=>executeApprovedRestoreRootMove(...scope,nativeHelper,move),ordinal);
    await trace('switch-move-result',()=>recordApprovedRestoreRootMove(...writer,move,result),ordinal);
    await trace('switch-move-release',()=>releaseApprovedRestoreRecordedMove(...scope),ordinal);
    void _step;
  }
  const completionProof=await trace('switch-completion-prepare',()=>prepareApprovedRestoreCompletedSwitch(...scope,nativeHelper));
  await trace('switch-completion-record',()=>recordApprovedRestoreInstalled(...writer,completionProof));
  await trace('switch-completion-readback',()=>assertApprovedRestoreCompletedSwitch(...scope,completionProof));
  return Object.freeze({preservationProof,completionProof});
}
