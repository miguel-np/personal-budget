import {observeRestoreProofStep as trace,trackRestoreOperation,withRestoreProofDiagnostics,recordRestoreProofStatus} from './restore-proof-diagnostics.mjs';
import type {ChildProcess} from 'node:child_process';
import {assertApprovedRuntimeOwnerLease,withApprovedOwnedRuntimeLockLease,type ActualRuntimeLockLease,type ApprovedRuntimeOwner} from './actual-runtime-lock.mjs';
import type {OwnerKernelGuard} from './maintenance-owner-kernel-lease.mjs';
import {attachOwnedApiRestoreIpc,readAdmittedRestoredApiChild,prepareOwnedRestoredPolicyStartup,fenceAdmittedRestoredApi,assertOwnedApiRestoreReviewIdentity,type OwnedApiController,type OwnedRestoredApiController,type OwnedFrontendController} from './maintenance-owned-children.mjs';
import {createApprovedRestoreReviewLedger} from './approved-restore-review.js';
import {finishApprovedRestoreUnderOriginalLease,admitFinishedApprovedRestore,discardFinishedApprovedRestore,type ApprovedRestoreRetirementHandoff} from './approved-restore-retirement-dispatch.js';
import {assertHardenedAcceptanceFixture,assertPublishedAcceptanceRoot} from './hardened-candidate-fixture.js';
import {parseBackupRestorationReservation,type BackupRestorationReservation} from '../services/api/src/backup-restoration.js';
import type {OwnedRestoreParentCallbacks,RestoreIpcReview} from './maintenance-restore-ipc.js';
import {assertApprovedMaintenanceOperationGate,type ApprovedMaintenanceClaim,type ApprovedMaintenanceOperationGate} from './approved-maintenance-operation-gate.js';
import type {RestorePrebindPhase} from './approved-restore-prebind-dispatch.js';

declare const fixtureBrand:unique symbol;
export interface ApprovedRestoreAcceptanceAuthority {readonly [fixtureBrand]:true}
const fixtureAuthorities=new WeakMap<object,string>();
const unavailable=()=>Error('Unconfirmed supervised restore. Preserve all existing data and archives.');
/** Only disposable published acceptance worktrees may enable this dispatcher.
 * Ordinary installations have no activation capability. */
export async function createApprovedRestoreAcceptanceAuthority(root:string):Promise<ApprovedRestoreAcceptanceAuthority>{
  await assertPublishedAcceptanceRoot(root);
  if((await assertHardenedAcceptanceFixture(root)).mode!=='published')throw unavailable();
  const authority=Object.freeze(Object.create(null)) as ApprovedRestoreAcceptanceAuthority;
  fixtureAuthorities.set(authority,root);return authority;
}
function assertFixture(root:string,authority:unknown):void{
  if(!authority||typeof authority!=='object'||fixtureAuthorities.get(authority)!==root)throw unavailable();
}
/** Both initial and C1 replacement startup must use their live actual owner
 * lease; a creation lease, ordinary lock, or missing policy cannot substitute. */
export async function startOwnedApiWithVerifiedRestorePolicy(root:string,lease:ActualRuntimeLockLease,api:OwnedApiController,ownerBootId:string,selection:NonNullable<Parameters<OwnedApiController['start']>[0]>){
  const policy=await prepareOwnedRestoredPolicyStartup(root,lease,api,ownerBootId);
  return api.start(selection,policy);
}
interface Options{
  readonly root:string;readonly ownerBootId:string;readonly owner:ApprovedRuntimeOwner;readonly parent:object;readonly guard:OwnerKernelGuard;
  readonly frontend:OwnedFrontendController;readonly api:()=>OwnedApiController;readonly gate:ApprovedMaintenanceOperationGate;
  readonly adopt:(api:OwnedApiController,child:ChildProcess)=>void;
  readonly attachBackup:(api:OwnedApiController)=>Promise<void>;
  readonly assertLaunchConfiguration:()=>Promise<unknown>;readonly onFailure:(operationId:string)=>Promise<void>;
}
type Phase='locking'|RestorePrebindPhase|'resuming'|'complete'|'failed';
interface Status{readonly kind:'restore-full';readonly operationId:string;readonly phase:Phase;readonly safetyArchive:'not-started'|'unknown'|'verified';readonly restoredData:'not-started'|'unknown'|'installed_verified';readonly runtime:'unknown'|'available'|'selection_required'}
const phaseEvidence:Record<Exclude<Phase,'complete'|'failed'>,Pick<Status,'safetyArchive'|'restoredData'>>={
  locking:{safetyArchive:'not-started',restoredData:'not-started'},'safety-archiving':{safetyArchive:'unknown',restoredData:'not-started'},
  'verifying-source':{safetyArchive:'verified',restoredData:'not-started'},installing:{safetyArchive:'verified',restoredData:'unknown'},
  restarting:{safetyArchive:'verified',restoredData:'installed_verified'},resuming:{safetyArchive:'verified',restoredData:'installed_verified'},
};
function statusFor(operationId:string,phase:Phase,previous:Status|null,runtime:Status['runtime']='unknown'):Status{
  const evidence=phase==='complete'?phaseEvidence.resuming:phase==='failed'?(previous??phaseEvidence.locking):phaseEvidence[phase];
  return Object.freeze({kind:'restore-full',operationId,phase,safetyArchive:evidence.safetyArchive,restoredData:evidence.restoredData,runtime});
}
/** Actual restore-only owner, inherited IPC and accepted review continuation.
 * This is intentionally not called by the ordinary launcher while native
 * end-to-end admission/restart acceptance is incomplete. */
export function createApprovedRestoreSupervisor(options:Options,authority:unknown){
  const {root,ownerBootId,owner,parent,guard,frontend,gate}=options;assertFixture(root,authority);assertApprovedMaintenanceOperationGate(gate);
  const withLease=<T>(fn:(lease:ActualRuntimeLockLease)=>Promise<T>)=>withApprovedOwnedRuntimeLockLease(root,owner,parent,fn);
  let operation:Promise<void>|undefined,status:Status|null=null,sealed=false;
  let bridge:Awaited<ReturnType<typeof attachOwnedApiRestoreIpc>>|undefined;
  type Ledger=ReturnType<typeof createApprovedRestoreReviewLedger>;
  async function verifiedOwner(lease:ActualRuntimeLockLease){
    assertFixture(root,authority);await assertPublishedAcceptanceRoot(root);await options.assertLaunchConfiguration();
    return assertApprovedRuntimeOwnerLease(root,lease,ownerBootId);
  }
  function current(api:OwnedApiController,requireAvailable:boolean){
    if(sealed||options.api()!==api||api.state!=='ready'||requireAvailable&&!gate.available())throw unavailable();
  }
  async function readUnderLease<T>(api:OwnedApiController,read:(lease:ActualRuntimeLockLease)=>Promise<T>):Promise<T>{
    current(api,true);
    return trace('review-lease',()=>withLease(async lease=>{
      const marker=await trace('review-lease-owner-before',()=>verifiedOwner(lease));current(api,true);
      const result=await read(lease);current(api,true);
      if(await trace('review-lease-owner-after',()=>verifiedOwner(lease))!==marker)throw unavailable();current(api,true);return result;
    }));
  }
  async function sendStatus(id:string,phase:Phase,runtime:Status['runtime']='unknown'){
    status=statusFor(id,phase,status,runtime);recordRestoreProofStatus(status);await trace('frontend-status',()=>frontend.status(status!));
  }
  async function run(reservation:BackupRestorationReservation,review:RestoreIpcReview,proof:unknown,ledger:Ledger,api:OwnedApiController,claim:ApprovedMaintenanceClaim){
    const id=reservation.operationId;let success=false;
    // Lock release itself can fail after a successful callback. Keep exact
    // private child/handoff identities before that finalizer, not after it.
    const retained:{handoff?:ApprovedRestoreRetirementHandoff;api?:OwnedApiController;controller?:OwnedRestoredApiController}={};
    try{
      await sendStatus(id,'locking');
      const handoff=await withLease(async lease=>{
        await verifiedOwner(lease);
        if(options.api()!==api||api.state!=='ready')throw unavailable();
        const permit=await trace('restore-accept',()=>ledger.acceptUnderFreshLease(lease,reservation,review,proof));
        const exact=await finishApprovedRestoreUnderOriginalLease(root,lease,permit,guard,phase=>sendStatus(id,phase));
        retained.handoff=exact;return exact;
      });
      const result=await withLease(async lease=>{
        await verifiedOwner(lease);
        const admitted=await admitFinishedApprovedRestore(root,lease,handoff);
        retained.api=admitted.api;retained.controller=admitted.controller;
        const child=readAdmittedRestoredApiChild(admitted.controller,retained.api,ownerBootId);
        return {...admitted,child};
      });
      const fresh=result.api;options.adopt(fresh,result.child);current(fresh,false);
      await sendStatus(id,'resuming');await trace('reattach-backup',()=>options.attachBackup(fresh));await trace('reattach-restore',()=>attach(fresh));current(fresh,false);
      await trace('frontend-resume',()=>frontend.resume(fresh.capability));await sendStatus(id,'complete',result.runtime);success=true;
    }catch{
      if(retained.api&&retained.controller){const known=retained as Required<Pick<typeof retained,'api'|'controller'>>;await trace('failure-fence',()=>fenceAdmittedRestoredApi(known.controller,known.api)).catch(()=>undefined);}
      else if(retained.handoff){const exact=retained.handoff;await trace('failure-fence',()=>discardFinishedApprovedRestore(root,exact)).catch(()=>undefined);}
      await sendStatus(id,'failed').catch(()=>undefined);await trace('failure-preservation',()=>options.onFailure(id)).catch(()=>undefined);
    }finally{gate.finish(claim,success);}
  }
  function callbacks(api:OwnedApiController,ledger:Ledger):OwnedRestoreParentCallbacks{
    return {
      listSelections:()=>readUnderLease(api,lease=>ledger.listSelections(lease)),
      prepareReview:(review,proof)=>withRestoreProofDiagnostics(()=>trace('review-preview',()=>readUnderLease(api,lease=>ledger.prepareReview(lease,review,proof)))),
      afterReservation(reservation,review,proof){
        try{current(api,true);parseBackupRestorationReservation(reservation);}catch{return;}
        if(operation||status?.phase==='failed'||reservation.ownerBootId!==ownerBootId||reservation.apiBootId!==api.capability.bootId||
          reservation.operationId!==review.operationId||reservation.contextKey!==review.contextKey||reservation.expectedMovementContext!==review.expectedMovementContext)return;
        const claim=gate.claim('restore-full',reservation.operationId);if(!claim)return;
        // Preserve the actual inherited IPC reservation, review and delivery
        // proof references; no parsed clone can redeem this owner operation.
        operation=Promise.resolve().then(()=>trackRestoreOperation(reservation.operationId,()=>trace('restore-operation',()=>run(reservation,review,proof,ledger,api,claim)))).finally(()=>{operation=undefined;});
      },
    };
  }
  async function attach(api:OwnedApiController){
    current(api,false);
    const pending:{bridge?:Awaited<ReturnType<typeof attachOwnedApiRestoreIpc>>}={};
    try{
      const next=await withLease(async lease=>{
        const marker=await verifiedOwner(lease);current(api,false);
        const ledger=createApprovedRestoreReviewLedger(root,ownerBootId,api,frontend);
        const attached=await attachOwnedApiRestoreIpc(api,ownerBootId,callbacks(api,ledger));pending.bridge=attached;
        await attached.enable();current(api,false);if(await verifiedOwner(lease)!==marker)throw unavailable();return attached;
      });
      current(api,false);bridge=next;
    }catch(error){pending.bridge?.close();throw error;}
  }
  async function observeRetentionForAcceptance(candidate:string,survivor:string){
    const api=options.api();current(api,true);
    if(frontend.state!=='open')throw unavailable();
    const apiBootId=assertOwnedApiRestoreReviewIdentity(api,ownerBootId);
    const {observeApprovedRetentionForAcceptance}=await import('./approved-retention-acceptance.js');
    const result=await withRestoreProofDiagnostics(()=>trace('retention-observation',()=>readUnderLease(api,async lease=>{
      if(frontend.state!=='open'||assertOwnedApiRestoreReviewIdentity(api,ownerBootId)!==apiBootId)throw unavailable();
      const verified=await observeApprovedRetentionForAcceptance(root,lease,ownerBootId,apiBootId,candidate,survivor);
      if(frontend.state!=='open'||assertOwnedApiRestoreReviewIdentity(api,ownerBootId)!==apiBootId)throw unavailable();return verified;
    })));
    current(api,true);if(frontend.state!=='open'||assertOwnedApiRestoreReviewIdentity(api,ownerBootId)!==apiBootId)throw unavailable();return result;
  }
  function sealForShutdown(){sealed=true;gate.sealForShutdown();if(!operation)bridge?.close();}
  return Object.freeze({attach,sealForShutdown,settled:async()=>{await operation;},status:()=>status,observeRetentionForAcceptance});
}
