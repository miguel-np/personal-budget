import { assertApprovedRuntimeOwnerLease, type ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import { assertOwnedApiPausedForBackup } from './maintenance-owned-children.mjs';
import { advanceMaintenanceJournal, inspectMaintenanceJournal, type MaintenanceJournalHandle } from './maintenance-journal.js';
import { join } from 'node:path';
import { assertBackupWorkspaceClear,assertStandaloneKeyUnchanged, type ReviewedBackupKey, type StandaloneBackupKey } from './actual-backup-work.js';
import type { DurableBackupPair } from './backup-durable-publication.js';
import type { HardenedRuntimeIdentity } from './actual-runtime-provenance.js';

export interface SupervisedBackupRequest {
  readonly ownerBootId:string;
  readonly apiBootId:string;
  readonly operationId:string;
  readonly contextKey:string;
  readonly keyExpectation:ReviewedBackupKey;
  readonly journal:MaintenanceJournalHandle;
  readonly pausedProof:unknown;
}
/** Internal publication vocabulary, independent of the backup-only C1
 * restart transition. No public engine entry point accepts arbitrary guards. */
export interface CanonicalArchivePublicationGuard {
  readonly keyExpectation:ReviewedBackupKey;
  readonly assertWorkspace:()=>Promise<void>;
  readonly assertIntent:(runtime:HardenedRuntimeIdentity)=>Promise<void>;
  readonly assertPaused:(runtime:HardenedRuntimeIdentity,stageProof?:unknown)=>Promise<void>;
  readonly planArchive:(runtime:HardenedRuntimeIdentity,archiveName:string)=>Promise<void>;
  readonly recordPrepared:(runtime:HardenedRuntimeIdentity,prepared:{readonly digest:string;readonly manifestHash:string},key:StandaloneBackupKey,stageProof?:unknown)=>Promise<void>;
  readonly assertSourceContinuity?:(runtime:HardenedRuntimeIdentity,stageProof:unknown)=>Promise<void>;
  readonly afterRetirement?:(runtime:HardenedRuntimeIdentity,key:StandaloneBackupKey)=>Promise<void>;
  readonly recordDurablePair:(runtime:HardenedRuntimeIdentity,pair:DurableBackupPair,key:StandaloneBackupKey,stageProof?:unknown)=>Promise<void>;
}
export interface BackupRestartGuard {readonly begin:(runtime:HardenedRuntimeIdentity)=>Promise<void>}
const unavailable=()=>Error('Supervised backup prerequisites not verified; preserve all existing files.');
function fixedKey(value:ReviewedBackupKey):ReviewedBackupKey{
  if(!value||!['existing','absent'].includes(value.kind))throw unavailable();
  const copy=structuredClone(value);
  Object.freeze(copy.kind==='existing'?copy.identity:copy.backupDirectory);
  return Object.freeze(copy);
}
/** Internal same-process C1 guard. This backup-only factory never creates
 * a restore-source or restore journal authorization. */
export function supervisedBackupGuard(root:string,lease:ActualRuntimeLockLease,request:SupervisedBackupRequest):{
  readonly publication:CanonicalArchivePublicationGuard;readonly restart:BackupRestartGuard;
} {
  const {ownerBootId,apiBootId,operationId,contextKey,journal,pausedProof}=request;
  const keyExpectation=fixedKey(request.keyExpectation);
  async function assertPaused(runtime:HardenedRuntimeIdentity):Promise<void> {
    const owner=await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId);
    if(owner.imageId!==runtime.imageId||owner.platform!==runtime.platform)throw unavailable();
    await assertOwnedApiPausedForBackup(pausedProof,owner.ownerBootId,operationId,owner.ports,apiBootId);
  }
  async function assertIntent(runtime:HardenedRuntimeIdentity):Promise<void> {
    await assertPaused(runtime);
    const current=await inspectMaintenanceJournal(root,lease);
    if(current.kind!=='record')throw unavailable();
    const r=current.record;
    if(r.phase!=='intent'||r.operationId!==operationId||r.bootId!==apiBootId||
       r.contextHash!==contextKey||r.imageId!==runtime.imageId||r.platform!==runtime.platform)throw unavailable();
  }
  async function planArchive(runtime:HardenedRuntimeIdentity,archiveName:string):Promise<void>{
    await assertIntent(runtime);
    await advanceMaintenanceJournal(root,lease,journal,{kind:'plan-archive',archiveName});
  }
  async function recordPrepared(runtime:HardenedRuntimeIdentity,prepared:{readonly digest:string;readonly manifestHash:string},key:StandaloneBackupKey):Promise<void>{
    await assertPaused(runtime);
    await assertStandaloneKeyUnchanged(root,lease,key);
    await advanceMaintenanceJournal(root,lease,journal,{kind:'prepare-archive',digest:prepared.digest,manifestHash:prepared.manifestHash});
  }
  async function recordDurablePair(runtime:HardenedRuntimeIdentity,pair:DurableBackupPair,key:StandaloneBackupKey):Promise<void>{
    await assertPaused(runtime);
    await assertStandaloneKeyUnchanged(root,lease,key);
    await advanceMaintenanceJournal(root,lease,journal,{kind:'record-publication',pair});
  }
  async function begin(runtime:HardenedRuntimeIdentity):Promise<void>{
    await assertPaused(runtime);
    await advanceMaintenanceJournal(root,lease,journal,{kind:'begin-restart'});
  }
  return Object.freeze({publication:Object.freeze({keyExpectation,assertWorkspace:()=>assertBackupWorkspaceClear(root,lease,join(root,'.local','hardened','backups')),assertIntent,assertPaused,planArchive,recordPrepared,recordDurablePair}),
    restart:Object.freeze({begin})});
}
