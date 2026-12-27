import {observeRestoreProofStep as trace} from './restore-proof-diagnostics.mjs';
import type { ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import type { OwnerKernelGuard } from './maintenance-owner-kernel-lease.mjs';
import { prepareApprovedRestorePrebindDispatch, type RestorePrebindPhase } from './approved-restore-prebind-dispatch.js';
import { launchApprovedRestoredApiChild, assertApprovedRestoredApiFenced, readApprovedRestoredApiTopologyProof, admitApprovedRestoredApi, fenceAdmittedRestoredApi,
  type OwnedRestoredApiController, type OwnedApiController } from './maintenance-owned-children.mjs';
import { prepareApprovedRestoreFencedReadyMarkers } from './approved-restore-fenced-ready-markers.js';
import { prepareApprovedRestoreHistoryRetirement, relocateApprovedRestorePreservation, retireApprovedRestoreHistory, prepareApprovedRestoreRetiredAdmission,
  type HistoryRetirementScope, type ApprovedRestoreRetiredAdmission } from './approved-restore-history-retirement.js';
import { releaseApprovedRestoreRetiredMount } from './approved-restore-running-transition.js';
import { releaseApprovedRestoreInventoryProbe } from './approved-restore-inventory-probe.js';
import { releaseApprovedRestoreRenameHelper } from './restore-rename-helper.mjs';

declare const handoffBrand:unique symbol;
export interface ApprovedRestoreRetirementHandoff {readonly [handoffBrand]:true}
type RuntimeSelection='available'|'selection_required';
interface Binding {
  readonly root:string;readonly oldLease:ActualRuntimeLockLease;readonly controller:OwnedRestoredApiController;
  readonly args:HistoryRetirementScope;readonly retiredProof:ApprovedRestoreRetiredAdmission;readonly runtime:RuntimeSelection;
}
const handoffs=new WeakMap<object,Binding>();
const unavailable=()=>Error('Unconfirmed approved restore retirement. Preserve all existing data and archives.');

async function retire(scope:Awaited<ReturnType<typeof prepareApprovedRestorePrebindDispatch>>,controller:OwnedRestoredApiController) {
  const {scope:references,prebindProof,nativeHelper}=scope;
  const topology=readApprovedRestoredApiTopologyProof(references,prebindProof,controller);
  const ready=await trace('retire-ready',()=>assertApprovedRestoredApiFenced(references,prebindProof,controller));
  const markers=await trace('retire-markers',()=>prepareApprovedRestoreFencedReadyMarkers(references,prebindProof,controller,topology));
  const history=await trace('retire-history',()=>prepareApprovedRestoreHistoryRetirement(references,prebindProof,controller,topology,markers,nativeHelper));
  const args:HistoryRetirementScope=[references,prebindProof,controller,topology,markers,history];
  await trace('retire-relocate',()=>relocateApprovedRestorePreservation(...args));
  await trace('retire-record',()=>retireApprovedRestoreHistory(...args));
  const retiredProof=await trace('retire-admission-proof',()=>prepareApprovedRestoreRetiredAdmission(...args));
  // Only release our own now-empty scratch and verified helper with the old lease live.
  // Keep the original retained mount handles for actual fresh-lease readback.
  const [root,lease,permit,journal,safety,stage,preserved,completed,enrollment,transition,startup,admission,running,probe]=references;
  await trace('retire-probe-release',()=>releaseApprovedRestoreInventoryProbe(root,lease,permit,journal,safety,stage,preserved,completed,enrollment,transition,startup,admission,running,probe));
  await trace('retire-helper-release',()=>releaseApprovedRestoreRenameHelper(root,lease,nativeHelper));
  const runtime:RuntimeSelection=ready.status==='budget_selection_required'?'selection_required':'available';
  return {args,retiredProof,runtime};
}

/** The caller must retain the actual old live runtime-owner lease until this
 * returns. The new child stays fenced; no public success or retry here. */
export async function finishApprovedRestoreUnderOriginalLease(root:string,lease:ActualRuntimeLockLease,permit:unknown,guard:OwnerKernelGuard,
  report:(phase:RestorePrebindPhase)=>Promise<void>):Promise<ApprovedRestoreRetirementHandoff>{
  const prepared=await prepareApprovedRestorePrebindDispatch(root,lease,permit,report);
  const controller=await trace('retire-launch-child',()=>launchApprovedRestoredApiChild(prepared.scope,prepared.prebindProof,guard));
  try{
    const result=await retire(prepared,controller);
    const handoff=Object.freeze(Object.create(null)) as ApprovedRestoreRetirementHandoff;
    handoffs.set(handoff,{root,oldLease:lease,controller,...result});return handoff;
  }catch(error){await controller.fence().catch(()=>undefined);throw error;}
}

/** Consume a retained handoff on a failed old-lease release or unavailable
 * fresh lease. The exact not-yet-admitted child is fenced/disconnected, never
 * replayed; durable archives, roots and journal evidence remain untouched. */
export async function discardFinishedApprovedRestore(root:string,handoff:unknown):Promise<void>{
  const binding=handoff&&typeof handoff==='object'?handoffs.get(handoff):undefined;
  if(!binding||binding.root!==root)throw unavailable();
  handoffs.delete(handoff as object);await binding.controller.fence();
}

/** Caller must obtain a genuine fresh lease from same exact owner. The
 * opaque handoff is one-use and no caller-provided controller or grant wins. */
export async function admitFinishedApprovedRestore(root:string,freshLease:ActualRuntimeLockLease,handoff:unknown):Promise<{
 readonly api:OwnedApiController;readonly controller:OwnedRestoredApiController;readonly runtime:RuntimeSelection
}>{
  const binding=handoff&&typeof handoff==='object'?handoffs.get(handoff):undefined;
  if(!binding||binding.root!==root||binding.oldLease===freshLease)throw unavailable();
  handoffs.delete(handoff as object);
  let api:OwnedApiController|undefined;
  try{
    api=await trace('admit-fresh-child',()=>admitApprovedRestoredApi(root,freshLease,binding.retiredProof,binding.controller));
    await trace('admit-release-mount',()=>releaseApprovedRestoreRetiredMount(binding.args));
    return Object.freeze({api,controller:binding.controller,runtime:binding.runtime});
  }catch(error){
    if(api)await fenceAdmittedRestoredApi(binding.controller,api).catch(()=>undefined);
    else await binding.controller.fence().catch(()=>undefined);
    throw error;
  }
}
