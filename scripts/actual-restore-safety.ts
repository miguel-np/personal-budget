import type { ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import type { CanonicalArchivePublicationGuard } from './actual-supervised-backup.js';
import type { HardenedRuntimeIdentity } from './actual-runtime-provenance.js';
import { assertApprovedRestoreSafetyContext,planApprovedRestoreSafety,recordApprovedRestorePrepared,
  recordApprovedRestoreDurablePair,verifyApprovedRestoreSafetyAfterPublication } from './approved-restore-journal.js';

const unavailable=()=>Error('Unconfirmed restore safety archive. Preserve the journal and all existing copies.');
/** Distinct restore-only canonical publisher guard. Only an actual parent
 * permit-backed journal handle can supply it. No C1 restart authorization. */
export async function approvedRestoreSafetyGuard(root:string,lease:ActualRuntimeLockLease,journal:unknown):Promise<CanonicalArchivePublicationGuard>{
  const initial=await assertApprovedRestoreSafetyContext(root,lease,journal);
  if(initial.record.phase!=='intent')throw unavailable();
  async function check(runtime:HardenedRuntimeIdentity,stageProof?:unknown){
    const current=await assertApprovedRestoreSafetyContext(root,lease,journal,stageProof);
    if(current.record.imageId!==runtime.imageId||current.record.platform!==runtime.platform)throw unavailable();
    return current.record;
  }
  async function assertIntent(runtime:HardenedRuntimeIdentity):Promise<void>{
    if((await check(runtime)).phase!=='intent')throw unavailable();
  }
  const guard:CanonicalArchivePublicationGuard={
    keyExpectation:initial.keyExpectation,
    assertWorkspace:async()=>{if((await assertApprovedRestoreSafetyContext(root,lease,journal)).record.phase!=='intent')throw unavailable();},
    assertIntent,
    assertPaused:async(runtime,stageProof)=>{await check(runtime,stageProof);},
    assertSourceContinuity:async(runtime,stageProof)=>{if(!stageProof)throw unavailable();await check(runtime,stageProof);},
    planArchive:async(runtime,name)=>{await assertIntent(runtime);await planApprovedRestoreSafety(root,lease,journal,name);},
    recordPrepared:async(runtime,prepared,key,stageProof)=>{await check(runtime,stageProof);await recordApprovedRestorePrepared(root,lease,journal,stageProof,prepared,key);},
    recordDurablePair:async(runtime,pair,key,stageProof)=>{await check(runtime,stageProof);await recordApprovedRestoreDurablePair(root,lease,journal,stageProof,pair,key);},
    afterRetirement:async(runtime,key)=>{await check(runtime);await verifyApprovedRestoreSafetyAfterPublication(root,lease,journal,key);},
  };
  return Object.freeze(guard);
}
