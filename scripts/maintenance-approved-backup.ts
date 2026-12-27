import { createHash } from 'node:crypto';
import { assertApprovedRuntimeOwnerLease,withApprovedOwnedRuntimeLockLease,type ActualRuntimeLockLease,type ApprovedRuntimeOwner } from './actual-runtime-lock.mjs';
import { assertApprovedRuntime,assertRuntimeContainer,inspectApprovedContainerHealth,readApprovedLocalConfig } from './actual-runtime-preflight.js';
import { advanceMaintenanceJournal,createApprovedMaintenanceJournal,inspectMaintenanceJournal,type MaintenanceJournalHandle } from './maintenance-journal.js';
import { archiveApprovedCompleted,inspectRetiredMaintenanceClear,readApprovedCompletedSnapshot,retireApprovedCompleted } from './maintenance-journal-history.js';
import { authenticateCompletedArchive,reauthenticateRetiredCompletedArchive,recheckCompletedArchiveSources } from './full-restore-preflight.js';
import { publishApprovedSupervisedBackup,restartApprovedSupervisedBackup } from './actual-backup.js';
import type {OwnedBackupParentIpc} from './maintenance-backup-ipc.mjs';
import { proveOwnedApiPausedForBackup,proveOwnedApiReadyForRotation,type OwnedApiController,type OwnedFrontendController,type OwnedRuntimePorts } from './maintenance-owned-children.mjs';
import { parseBackupCreationAuthority,parseBackupCreationReservation,type BackupCreationAuthority,type BackupCreationReservation } from '../services/api/src/backup-creation.js';
import { readBackupCreationFilesystemUnderOwnerLease } from '../services/api/src/backup-creation-filesystem.js';
import {assertApprovedMaintenanceOperationGate,type ApprovedMaintenanceOperationGate} from './approved-maintenance-operation-gate.js';

interface ApprovedBackupControllerOptions {
  readonly root:string;readonly ownerBootId:string;readonly owner:ApprovedRuntimeOwner;readonly parent:object;
  readonly ports:OwnedRuntimePorts;readonly frontend:OwnedFrontendController;
  readonly api:()=>OwnedApiController;
  /** Fixed launcher child factory, same inherited guard and recorded private port. */
  readonly replaceApi:(lease:ActualRuntimeLockLease,contextKey:string,operationId:string)=>Promise<OwnedApiController>;
  readonly attachRestorationAfterBackup?:(api:OwnedApiController)=>Promise<void>;
  readonly onFailure:(operationId:string)=>Promise<void>;
  readonly assertLaunchConfiguration?:()=>Promise<unknown>;
  /** Optional only while the native guarded restore supervisor is dormant. */
  readonly maintenanceGate?:ApprovedMaintenanceOperationGate;
}
type Phase='locking'|'pausing'|'draining'|'stopping'|'archiving'|'restarting'|'resuming'|'complete'|'failed';
type ArchiveStatus='not-started'|'unknown'|'verified';
interface Status {readonly operationId:string;readonly phase:Phase;readonly archive:ArchiveStatus;readonly runtime:'unknown'|'available'}
const unavailable=()=>Error('Unconfirmed supervised backup; preserve existing files.');
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const unchanged=(left:unknown,right:unknown)=>JSON.stringify(left)===JSON.stringify(right);
type ReadyAuthority=Extract<BackupCreationAuthority,{available:true}>;

/** No path, command, secret or operation control is accepted from a browser. */
export function createApprovedBackupController(options:ApprovedBackupControllerOptions) {
  const {root,ownerBootId,owner,parent,ports,frontend,maintenanceGate}=options;
  if(maintenanceGate)assertApprovedMaintenanceOperationGate(maintenanceGate);
  let operation:Promise<void>|undefined;
  let status:Status|null=null;
  let sealed=false,bridge:OwnedBackupParentIpc|undefined;
  const seen=new Set<string>();
  const withLease=<T>(fn:(lease:ActualRuntimeLockLease)=>Promise<T>)=>withApprovedOwnedRuntimeLockLease(root,owner,parent,fn);
  async function sendStatus(operationId:string,phase:Phase,archive:ArchiveStatus='not-started'):Promise<void>{
    status=Object.freeze({operationId,phase,archive,runtime:phase==='complete'?'available':'unknown'});
    await frontend.status(status);
  }

  async function authorityUnderLease(lease:ActualRuntimeLockLease,apiBootId:string):Promise<ReadyAuthority> {
    await options.assertLaunchConfiguration?.();
    const marker=await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId);
    const config=await readApprovedLocalConfig(root);
    const runtime=await assertApprovedRuntime(root,config.dataDirectory);
    if(runtime.identity.imageId!==marker.imageId||runtime.identity.platform!==marker.platform)throw unavailable();
    await assertRuntimeContainer(root,runtime,config.dataDirectory,'running');
    if(!await inspectApprovedContainerHealth(root,runtime,config.dataDirectory))throw unavailable();
    const clear=await inspectRetiredMaintenanceClear(root,lease);
    if(clear.kind!=='clear'||clear.history.length+1>=128)throw unavailable();
    return {available:true,reason:'ready',runtimeFingerprint:digest([ownerBootId,apiBootId,marker.guard,marker.ports,runtime.identity]),
      maintenanceFingerprint:digest(clear.history)};
  }
  async function readAuthority():Promise<BackupCreationAuthority> {
    if(sealed||operation||status?.phase==='failed'||maintenanceGate&&!maintenanceGate.available())return {available:false,reason:'maintenance_pending'};
    const api=options.api();
    if(api.state!=='ready')return {available:false,reason:'owner_unverified'};
    try{const authority=await withLease(lease=>authorityUnderLease(lease,api.capability.bootId));return sealed||maintenanceGate&&!maintenanceGate.available()?{available:false,reason:'maintenance_pending'}:authority;}
    catch{return {available:false,reason:'owner_unverified'};}
  }
  async function verifyReview(lease:ActualRuntimeLockLease,reservation:BackupCreationReservation):Promise<void>{
    const authority=await authorityUnderLease(lease,reservation.apiBootId);
    if(authority.runtimeFingerprint!==reservation.runtimeFingerprint||authority.maintenanceFingerprint!==reservation.maintenanceFingerprint)throw unavailable();
    const files=await readBackupCreationFilesystemUnderOwnerLease(root,lease,ownerBootId);
    if(!files.available||files.key!==reservation.key||!unchanged(files.keyExpectation,reservation.keyExpectation)||
      !unchanged(files.directories,reservation.directories))throw unavailable();
  }
  async function stopOriginalApi(api:OwnedApiController,reservation:BackupCreationReservation) {
    const id=reservation.operationId;
    await sendStatus(id,'pausing');await frontend.pause(id);
    await sendStatus(id,'draining');
    const drained=await api.drain(id);
    if(drained.creationPending||drained.contextKey!==reservation.contextKey||drained.movementContext!==reservation.expectedMovementContext)throw unavailable();
    await sendStatus(id,'stopping');await api.close();
    return proveOwnedApiPausedForBackup(api,frontend,ownerBootId,id,ports);
  }
  async function markUncertain(lease:ActualRuntimeLockLease,journal:MaintenanceJournalHandle,operationId:string):Promise<void> {
    try{
      const current=await inspectMaintenanceJournal(root,lease);
      if(current.kind!=='record'||current.record.operationId!==operationId)return;
      if(current.record.archiveStatus==='verified'&&status)status=Object.freeze({...status,archive:'verified'});
      if(!['complete','uncertain'].includes(current.record.phase))await advanceMaintenanceJournal(root,lease,journal,{kind:'uncertain'});
    }catch{/* Preserve the last durable evidence; do not retry an uncertain append. */}
  }
  async function captureAndRestart(lease:ActualRuntimeLockLease,reservation:BackupCreationReservation,api:OwnedApiController) {
    const operationId=reservation.operationId;
    await verifyReview(lease,reservation);
    const pausedProof=await stopOriginalApi(api,reservation);
    // Recheck space and all reviewed identities after the real API/inbox/SDK
    // are closed, before creating the durable intent or original key.
    await verifyReview(lease,reservation);
    const marker=await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId);
    const journal=await createApprovedMaintenanceJournal(root,lease,ownerBootId,{operationId,bootId:reservation.apiBootId,
      contextHash:reservation.contextKey,imageId:marker.imageId,platform:marker.platform});
    const request={ownerBootId,operationId,apiBootId:reservation.apiBootId,contextKey:reservation.contextKey,
      keyExpectation:reservation.keyExpectation,journal,pausedProof};
    try{
      await sendStatus(operationId,'archiving','unknown');
      const publication=await publishApprovedSupervisedBackup(root,lease,request);
      await sendStatus(operationId,'restarting','verified');
      const verified=await restartApprovedSupervisedBackup(root,lease,publication);
      const fresh=await options.replaceApi(lease,reservation.contextKey,operationId);
      const proof=await proveOwnedApiReadyForRotation(fresh,frontend,ownerBootId,operationId,ports,reservation.contextKey);
      await advanceMaintenanceJournal(root,lease,journal,{kind:'complete',imageId:verified.runtime.identity.imageId,
        platform:verified.runtime.identity.platform,contextHash:reservation.contextKey,resultBootId:fresh.capability.bootId});
      return {fresh,proof};
    }catch(error){await markUncertain(lease,journal,operationId);throw error;}
  }
  async function retireCompleted(lease:ActualRuntimeLockLease,readyProof:unknown) {
    const snapshot=await readApprovedCompletedSnapshot(root,lease,ownerBootId,readyProof);
    const auth=await authenticateCompletedArchive(root,lease,snapshot);
    const archived=await archiveApprovedCompleted(root,lease,snapshot,auth);
    const retired=await retireApprovedCompleted(root,lease,archived,auth);
    await reauthenticateRetiredCompletedArchive(root,lease,auth,snapshot,retired);
    await recheckCompletedArchiveSources(root,lease,auth,snapshot,retired);
  }
  async function run(reservation:BackupCreationReservation,api:OwnedApiController):Promise<void> {
    const id=reservation.operationId;
    try{
      await sendStatus(id,'locking');
      const result=await withLease(lease=>captureAndRestart(lease,reservation,api));
      // Lock release and a fresh exact owner lease are required before the
      // complete historical record can be retired and future operations allowed.
      await withLease(lease=>retireCompleted(lease,result.proof));
      await sendStatus(id,'resuming','verified');
      await result.fresh.admit(id,reservation.contextKey);
      if(options.attachRestorationAfterBackup){
        await attach(result.fresh);await options.attachRestorationAfterBackup(result.fresh);
        await frontend.resume(result.fresh.capability);
      }else{
        await frontend.resume(result.fresh.capability);await attach(result.fresh);
      }
      await sendStatus(id,'complete','verified');
    }catch{
      await sendStatus(id,'failed',status?.archive??'not-started').catch(()=>undefined);
      await options.onFailure(id).catch(()=>undefined);
    }
  }
  function afterReservation(input:BackupCreationReservation):void {
    const api=options.api();
    let reservation:BackupCreationReservation;
    try{reservation=parseBackupCreationReservation(input);}catch{return;}
    if(sealed||operation||status?.phase==='failed'||seen.size>=128||seen.has(reservation.operationId)||
      reservation.ownerBootId!==ownerBootId||reservation.apiBootId!==api.capability.bootId||api.state!=='ready')return;
    const claim=maintenanceGate?.claim('create',reservation.operationId);
    if(maintenanceGate&&!claim)return;
    seen.add(reservation.operationId);
    operation=Promise.resolve().then(()=>run(reservation,api)).finally(()=>{
      if(claim)maintenanceGate!.finish(claim,status?.phase==='complete');
      operation=undefined;
    });
  }
  async function attach(api:OwnedApiController):Promise<void> {
    if(sealed)return;
    bridge=api.attachBackupCreation({parseAuthority:parseBackupCreationAuthority,parseReservation:parseBackupCreationReservation,readAuthority,afterReservation});
    try{await bridge.enable();}catch(error){if(!sealed)throw error;}
  }
  function sealForShutdown():void{sealed=true;maintenanceGate?.sealForShutdown();bridge?.close();}
  return Object.freeze({attach,readAuthority,afterReservation,sealForShutdown,settled:async()=>{await operation;},status:()=>status});
}
