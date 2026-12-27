import type {ActualRuntimeLockLease} from './actual-runtime-lock.mjs';
import type {ApprovedRestoreRootMoveResultProof} from './approved-restore-root-move.js';
import {assertApprovedRestoreRootMoveIntentJournal,assertApprovedRestoreSwitchProgress} from './approved-restore-journal.js';
import {executeApprovedRestoreRenameHelper,assertApprovedRestoreRenameResult,type ApprovedRestoreRenameResult} from './restore-rename-helper.mjs';
import {observeRestoreMoveAfter,type RestoreMoveObservation} from './restore-root-move-observation.js';
import {assertApprovedRestoreMovementResultArchiveScope} from './approved-restore-retained-stage.js';
import type {RestoreMoveResultEvidence,RestoreMoveIntentEvidence} from './approved-restore-journal-record.js';
import type {RestorePhysicalTree} from './restore-physical-roots.js';

const unavailable=()=>Error('Exact approved native restore result unavailable. Preserve all roots, copies and journal; do not retry.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export type ResultSwitchScope=[root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,stageProof:unknown,preservationProof:unknown];
interface Binding{readonly scope:ResultSwitchScope;readonly nativeHelper:unknown;readonly moveProof:unknown;readonly nativeResult:ApprovedRestoreRenameResult;
  readonly observation:RestoreMoveObservation;readonly intent:RestoreMoveIntentEvidence;readonly destination:RestorePhysicalTree;busy:boolean}
const results=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();
function writer(scope:ResultSwitchScope){const [root,lease,permit,journal,safety,stage,preservation]=scope;return [root,lease,journal,permit,safety,stage,preservation] as const;}
async function pending(scope:ResultSwitchScope,move:unknown,nativeHelper:unknown){
  const {assertApprovedRestorePendingMove}=await import('./approved-restore-root-move.js');
  const actual=await assertApprovedRestorePendingMove(...scope,move),intent=await assertApprovedRestoreRootMoveIntentJournal(...writer(scope),move),progress=await assertApprovedRestoreSwitchProgress(...writer(scope));
  if(actual.nativeHelper!==nativeHelper||!equal(actual.intent,intent)||progress.phase!=='install-moving'||!progress.progress||progress.progress.moves.at(-1)?.result!==null)throw unavailable();
  return {...actual,progress:progress.progress};
}
async function poison(scope:ResultSwitchScope,move:unknown):Promise<void>{
  const {poisonApprovedRestorePendingMove}=await import('./approved-restore-root-move.js');
  await poisonApprovedRestorePendingMove(...scope,move).catch(()=>undefined);
}
async function heldResult(binding:Binding):Promise<RestoreMoveResultEvidence>{
  const {scope,nativeHelper,moveProof,nativeResult}=binding,[root,lease,permit,journal]=scope;
  await assertApprovedRestoreRenameResult(root,lease,nativeHelper,permit,journal,moveProof,nativeResult);
  const current=await pending(scope,moveProof,nativeHelper);
  if(current.observation!==binding.observation||!equal(current.intent,binding.intent))throw unavailable();
  const checked=await assertApprovedRestoreMovementResultArchiveScope(...scope,moveProof);
  if(!equal(checked.destination,binding.destination)||!equal(checked.readback.progress,current.progress)||checked.readback.state!=='pending_after_unverified')throw unavailable();
  return {destination:structuredClone(binding.destination),sourceAbsent:true,parentsSynced:true};
}
/** Fixed actual native execution only. The durable pending intent and
 * genuine original held observation are resolved by the issuer, never a raw
 * path or result. No second move, retry, rollback or start is possible here. */
export async function executeApprovedRestoreRootMove(...args:[...ResultSwitchScope,nativeHelper:unknown,moveProof:unknown]):Promise<ApprovedRestoreRootMoveResultProof>{
  const scope=args.slice(0,7) as ResultSwitchScope,[root,lease,permit,journal]=scope,nativeHelper=args[7],move=args[8];
  if(!move||typeof move!=='object'||attempted.has(move))throw unavailable();
  const intent=await assertApprovedRestoreRootMoveIntentJournal(...writer(scope),move);
  if(attempted.has(move))throw unavailable();attempted.add(move);
  try{
    const nativeResult=await executeApprovedRestoreRenameHelper(root,lease,nativeHelper,permit,journal,move);
    await assertApprovedRestoreRenameResult(root,lease,nativeHelper,permit,journal,move,nativeResult);
    const current=await pending(scope,move,nativeHelper);
    if(!equal(intent,current.intent))throw unavailable();
    const destination=await observeRestoreMoveAfter(root,lease,current.observation,current.progress);
    const binding:Binding={scope:Object.freeze([...scope]) as ResultSwitchScope,nativeHelper,moveProof:move,nativeResult,observation:current.observation,intent:current.intent,destination:structuredClone(destination),busy:false};
    await heldResult(binding);
    const result=Object.freeze(Object.create(null)) as ApprovedRestoreRootMoveResultProof;
    results.set(result,binding);return result;
  }catch(error){await poison(scope,move);throw error;}
}
/** Exact same successful native result and original descendant evidence,
 * rechecked with both archive pairs held immediately before durable append. */
export async function assertApprovedRestoreRootMoveResult(...args:[...ResultSwitchScope,moveProof:unknown,resultProof:unknown]):Promise<RestoreMoveResultEvidence>{
  const scope=args.slice(0,7) as ResultSwitchScope,move=args[7],proof=args[8],binding=proof&&typeof proof==='object'?results.get(proof):undefined;
  if(!binding||binding.busy||binding.moveProof!==move||!binding.scope.every((value,index)=>value===scope[index]))throw unavailable();
  binding.busy=true;
  try{return await heldResult(binding);}
  catch(error){results.delete(proof as object);await poison(scope,move);throw error;}
  finally{binding.busy=false;}
}
