import type { ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import { assertApprovedRestoreOperationAuthority } from './approved-restore-review.js';
import { assertApprovedRuntime,assertRuntimeContainer,hardenedPaths } from './actual-runtime-preflight.js';
import { observeFixedRestoreRoots,restoreKinds,type RestorePreservedRoots } from './restore-physical-roots.js';

const unavailable=()=>Error('Exact approved restore install plan could not be established. Preserve all copies and current data.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
declare const planBrand:unique symbol;
export interface ApprovedRestoreInstallPlanProof{readonly [planBrand]:true}
type Authority=Awaited<ReturnType<typeof assertApprovedRestoreOperationAuthority>>;
interface Binding{
  readonly root:string;readonly lease:ActualRuntimeLockLease;readonly permit:unknown;readonly journal:unknown;readonly safetyProof:unknown;
  readonly authority:Authority;readonly preserved:RestorePreservedRoots;
}
const plans=new WeakMap<object,Binding>(),attempted=new WeakSet<object>();

async function observeApprovedRoots(root:string,lease:ActualRuntimeLockLease,permit:unknown,expected?:Authority):Promise<{authority:Authority;preserved:RestorePreservedRoots}>{
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(expected&&(authority.selectedContinuity!==expected.selectedContinuity||authority.reservation!==expected.reservation||authority.pausedProof!==expected.pausedProof))throw unavailable();
  const path=hardenedPaths(root).dataDirectory,runtime=await assertApprovedRuntime(root,path);
  if(runtime.identity.imageId!==authority.reservation.source.imageId||runtime.identity.platform!==authority.reservation.source.platform)throw unavailable();
  await assertRuntimeContainer(root,runtime,path,'stopped');
  const preserved=await observeFixedRestoreRoots(root,lease,authority.reservation.operationId);
  if(restoreKinds.some(kind=>!equal(preserved[kind].identity,authority.reservation.directories[kind])))throw unavailable();
  const current=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(current.selectedContinuity!==authority.selectedContinuity||current.reservation!==authority.reservation||current.pausedProof!==authority.pausedProof)throw unavailable();
  await assertRuntimeContainer(root,runtime,path,'stopped');
  return {authority,preserved};
}
/** Read-only physical observation under genuine restore-specific paused owner.
 * It cannot itself create a durable plan or write any runtime directory. */
export async function observeApprovedRestorePreservedRoots(root:string,lease:ActualRuntimeLockLease,permit:unknown):Promise<RestorePreservedRoots>{
  return (await observeApprovedRoots(root,lease,permit)).preserved;
}

/** Genuine exact operation and verified safety archive only. Produces a
 * private pre-stage plan, not an installer or permission to replace data. */
export async function prepareApprovedRestoreInstallPlan(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown):Promise<ApprovedRestoreInstallPlanProof>{
  const authority=await assertApprovedRestoreOperationAuthority(root,lease,permit);
  if(attempted.has(authority.selectedContinuity))throw unavailable();
  attempted.add(authority.selectedContinuity);
  const {assertPublishedRestoreSafety}=await import('./actual-backup.js');
  await assertPublishedRestoreSafety(root,lease,journal,safetyProof,permit);
  const {preserved}=await observeApprovedRoots(root,lease,permit,authority);
  await assertPublishedRestoreSafety(root,lease,journal,safetyProof,permit);
  const checked=await observeApprovedRoots(root,lease,permit,authority);
  if(!equal(preserved,checked.preserved))throw unavailable();
  const proof=Object.freeze(Object.create(null)) as ApprovedRestoreInstallPlanProof;
  plans.set(proof,{root,lease,permit,journal,safetyProof,authority,preserved});
  return proof;
}
/** Writer must present the very same opaque proof+permit+journal+safety
 * references and recheck all originals before appending install-planned. */
export async function assertApprovedRestoreInstallPlanEvidence(root:string,lease:ActualRuntimeLockLease,permit:unknown,journal:unknown,safetyProof:unknown,planProof:unknown):Promise<RestorePreservedRoots>{
  const binding=planProof&&typeof planProof==='object'?plans.get(planProof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.permit!==permit||binding.journal!==journal||binding.safetyProof!==safetyProof)throw unavailable();
  try{
    const {assertPublishedRestoreSafety}=await import('./actual-backup.js');
    await assertPublishedRestoreSafety(root,lease,journal,safetyProof,permit);
    const checked=await observeApprovedRoots(root,lease,permit,binding.authority);
    if(!equal(binding.preserved,checked.preserved))throw unavailable();
    return binding.preserved;
  }catch(error){plans.delete(planProof as object);throw error;}
}
