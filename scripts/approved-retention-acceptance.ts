import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { assertApprovedRuntimeOwnerLease,type ActualRuntimeLockLease } from './actual-runtime-lock.mjs';
import { assertHardenedAcceptanceFixture,assertPublishedAcceptanceRoot } from './hardened-candidate-fixture.js';
import { observeRetiredMaintenanceArchiveReferences,type MaintenanceArchiveReference } from './maintenance-journal-history.js';
import { readVerifiedRetiredRestorePolicy } from './approved-restore-active-policy.js';
import { readRetiredRestoreHistory } from './approved-restore-history-readback.js';
import { projectRestoreArchiveReferences } from './backup-retention-restore-references.js';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';
import { authenticate } from './canonical-restore-authentication.js';
import { assertCompletedWorkspacesClear,verifyCompletedWorkspacesAfterCleanup } from './canonical-archive-workspace.js';
import { digestSource,exactSidecar,fileEvidence,openFixedArchivePair,openHeldArchivePair,verifyHeldArchivePair,verifyHeldArchivePairFiles } from './canonical-archive-source.js';
import { resolveApprovedRuntimeForHost } from './actual-runtime-preflight.js';
import { closeRotationHandles,fdPath,listBoundedNames,openMaintenanceParents,privateDirectory,readPrivateBytes,sameFile,verifyPrivateFile,verifyRotationScope,type PrivateFile } from './maintenance-rotation-files.js';
import { readBackupInventory } from '../services/api/src/backup-inventory.js';

const unavailable=()=>Error('Unconfirmed published synthetic retention observation. Preserve all archives.');
const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const pendingPrefixes=['.maintenance-journal','.full-restore-journal','.full-restore-preserved-','.full-restore-review-','.personal-budget-restore-stage-','.backup-stage-','.backup-work-','.backup-retention-','.runtime-owner-recovery'];
function pendingName(name:string){return pendingPrefixes.some(prefix=>name.startsWith(prefix))||name.startsWith('.full-restore-history')&&name!=='.full-restore-history';}

async function retainedRestoreReferences(root:string,lease:ActualRuntimeLockLease,parents:Awaited<ReturnType<typeof openMaintenanceParents>>,handles:FileHandle[]){
  const policy=await readVerifiedRetiredRestorePolicy(root,lease);
  if(policy.policy.kind!=='restored-split'||!policy.history||!policy.policyHash)throw unavailable();
  const hard=parents.hardened,history=await privateDirectory(join(fdPath(hard.handle),'.full-restore-history'),join(hard.canonical,'.full-restore-history'),handles);
  const names=await listBoundedNames(history,256);
  if(!names.includes(policy.history.record.operationId)||names.some(name=>!uuid.test(name)))throw unavailable();
  const refs=[];
  for(const name of names){
    const retained=await readRetiredRestoreHistory(root,lease,name),record=retained.record;
    const projected=projectRestoreArchiveReferences(retained.copies.slice(0,22).map(bytes=>bytes.toString('utf8')));
    if(projected.operationId!==name||projected.imageId!==record.imageId||projected.platform!==record.platform||
       projected.transcriptHash!==record.transcriptHash||projected.installedRecordHash!==record.installedRecordHash||
       projected.references[0]!.digest!==record.selectedDigest||projected.references[1]!.digest!==record.safetyDigest)throw unavailable();
    if(name===policy.history.record.operationId&&retained.retiredHistoryHash!==policy.history.retiredHistoryHash)throw unavailable();
    for(const ref of projected.references)refs.push(Object.freeze({...ref,operationId:name,historyHash:retained.retiredHistoryHash,imageId:record.imageId,platform:record.platform}));
  }
  if(!equal(names,await listBoundedNames(history,256)))throw unavailable();
  await verifyRotationScope(root,lease,parents,[history]);
  refs.sort((a,b)=>a.operationId.localeCompare(b.operationId)||a.kind.localeCompare(b.kind));
  return {policyHash:policy.policyHash,references:refs};
}
async function observeGraph(root:string,lease:ActualRuntimeLockLease,ownerBootId:string){
  const owner=await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId),handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles),names=await listBoundedNames(parents.hardened,2_000);
    if(names.some(pendingName))throw unavailable();
    const maintenance=await observeRetiredMaintenanceArchiveReferences(root,lease);
    if(maintenance.kind!=='observed'||maintenance.references.length<2)throw unavailable();
    const restore=await retainedRestoreReferences(root,lease,parents,handles);
    if(restore.references.length<2||restore.references.some(ref=>maintenance.references.some(other=>other.operationId===ref.operationId)))throw unavailable();
    await verifyRotationScope(root,lease,parents);
    if(!equal(names,await listBoundedNames(parents.hardened,2_000))||await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId)!==owner)throw unavailable();
    return Object.freeze({maintenance:maintenance.references,restores:restore.references,policyHash:restore.policyHash,scopeDigest:sha(JSON.stringify(names))});
  }finally{await closeRotationHandles(handles);}
}
type Graph=Awaited<ReturnType<typeof observeGraph>>;
interface HeldInventoryEntry{readonly name:string;readonly archive:PrivateFile;readonly sidecar:PrivateFile;readonly key:PrivateFile;readonly digest:string;readonly sidecarDigest:string;readonly keyHash:string}
async function readEntry(root:Awaited<ReturnType<typeof openMaintenanceParents>>,backups:Awaited<ReturnType<typeof privateDirectory>>,name:string,handles:FileHandle[]):Promise<HeldInventoryEntry>{
  const {archive,sidecar,key}=await openFixedArchivePair(root,backups,name,BigInt(Number.MAX_SAFE_INTEGER),handles);
  const digest=await digestSource(archive),sidecarBytes=await readPrivateBytes(sidecar);
  exactSidecar(sidecarBytes,name,digest);const keyBytes=await readPrivateBytes(key);
  try{return {name,archive,sidecar,key,digest,sidecarDigest:sha(sidecarBytes),keyHash:sha(keyBytes)};}finally{keyBytes.fill(0);}
}
function verifyInventoryIdentities(parents:Awaited<ReturnType<typeof openMaintenanceParents>>,backups:Awaited<ReturnType<typeof privateDirectory>>,entries:readonly HeldInventoryEntry[]){
  const first=entries[0]!,root=parents.hardened.info;
  const identities=[...entries.flatMap(entry=>[entry.archive,entry.sidecar]),first.key].map(file=>file.info);
  if(backups.info.dev!==root.dev||new Set(identities.map(info=>`${info.dev}:${info.ino}`)).size!==identities.length||
     identities.some(info=>info.dev!==root.dev||info.uid!==root.uid||info.gid!==root.gid)||
     entries.some(entry=>entry.keyHash!==first.keyHash||!sameFile(entry.key.info,first.key.info)))throw unavailable();
}
async function holdInventory(root:string,lease:ActualRuntimeLockLease,handles:FileHandle[]){
  const inventory=await readBackupInventory(root),parents=await openMaintenanceParents(root,lease,handles);
  if(inventory.availability!=='available'||!inventory.complete||inventory.totalRecognized!==inventory.entries.length||inventory.entries.length<2||inventory.entries.length>100||inventory.otherCandidateCount!==0||inventory.key!=='present_structurally'||inventory.entries.some(entry=>entry.checksum!=='present'))throw unavailable();
  const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
  await assertCompletedWorkspacesClear(parents,backups);
  const names=inventory.entries.map(entry=>entry.label).sort(),expected=names.flatMap(name=>[name,name+'.sha256']).sort();
  if(!equal(expected,await listBoundedNames(backups,200)))throw unavailable();
  const entries:HeldInventoryEntry[]=[];
  for(const name of names){
    const entry=await readEntry(parents,backups,name,handles),metadata=inventory.entries.find(item=>item.label===name);
    if(!metadata||metadata.sizeBytes!==Number(entry.archive.info.size)||metadata.modifiedAt!==new Date(Number(entry.archive.info.mtimeMs)).toISOString())throw unavailable();
    entries.push(entry);
  }
  verifyInventoryIdentities(parents,backups,entries);
  const projection=entries.map(entry=>({name:entry.name,digest:entry.digest,archive:fileEvidence(entry.archive.info),sidecar:fileEvidence(entry.sidecar.info),sidecarDigest:entry.sidecarDigest,keyHash:entry.keyHash,key:fileEvidence(entry.key.info)}));
  return {parents,backups,expected,entries,projection,inventoryDigest:sha(JSON.stringify(projection))};
}
type HeldInventory=Awaited<ReturnType<typeof holdInventory>>;
async function verifyInventory(root:string,lease:ActualRuntimeLockLease,inventory:HeldInventory){
  for(const entry of inventory.entries){
    if(await digestSource(entry.archive)!==entry.digest)throw unavailable();
    exactSidecar(await readPrivateBytes(entry.sidecar),entry.name,entry.digest);
    const key=await readPrivateBytes(entry.key);try{if(sha(key)!==entry.keyHash)throw unavailable();}finally{key.fill(0);}
  }
  if(!equal(inventory.expected,await listBoundedNames(inventory.backups,200)))throw unavailable();
  await verifyRotationScope(root,lease,inventory.parents,[inventory.backups]);
  await verifyInventoryFiles(inventory);
}
async function verifyInventoryFiles(inventory:HeldInventory){for(const entry of inventory.entries)for(const file of [entry.archive,entry.sidecar,entry.key])await verifyPrivateFile(file);}
function verifyGraphInventory(graph:Graph,inventory:HeldInventory){
  const references=[...graph.maintenance,...graph.restores];
  for(const ref of references){
    if(!inventory.entries.some(entry=>entry.name===ref.archiveName&&entry.digest===ref.digest))throw unavailable();
    if(references.some(other=>(other.archiveName===ref.archiveName||other.digest===ref.digest)&&
      (other.archiveName!==ref.archiveName||other.digest!==ref.digest||other.manifestHash!==ref.manifestHash||other.imageId!==ref.imageId||other.platform!==ref.platform)))throw unavailable();
  }
}
function exactC1(graph:Graph,name:string,inventory:HeldInventory):MaintenanceArchiveReference{
  const entry=inventory.entries.find(item=>item.name===name);if(!entry)throw unavailable();
  const matching=graph.maintenance.filter(ref=>ref.archiveName===name||ref.digest===entry.digest),ref=matching[0];
  if(matching.length!==1||!ref||ref.archiveName!==name||ref.digest!==entry.digest)throw unavailable();return ref;
}
async function authenticateReference(root:string,lease:ActualRuntimeLockLease,ownerBootId:string,ref:MaintenanceArchiveReference){
  const verified=await authenticate(root,lease,{kind:'selected-readback',archiveName:ref.archiveName,ownerBootId});
  await verifyCompletedWorkspacesAfterCleanup(root,lease,verified.readback);
  if(verified.readback.digest!==ref.digest||verified.readback.manifestHash!==ref.manifestHash||verified.readback.runtime.identity.imageId!==ref.imageId||verified.readback.runtime.identity.platform!==ref.platform)throw unavailable();
  return verified;
}
async function fixtureOwner(root:string,lease:ActualRuntimeLockLease,ownerBootId:string){
  const owner=await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId);
  await assertPublishedAcceptanceRoot(root);
  if((await assertHardenedAcceptanceFixture(root)).mode!=='published'||await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId)!==owner)throw unavailable();
  return owner;
}
/** Published synthetic acceptance only. Real owner/lease, physically retained
 * restore history, complete fixed inventory, two independently authenticated
 * archives and final held readback. No current movement-context or retention
 * policy authority; the age clock is deliberately synthetic. This returns
 * evidence only, never an expiration record, token, or deletion permission. */
export async function observeApprovedRetentionForAcceptance(root:string,lease:unknown,ownerBootId:string,apiBootId:string,candidate:string,survivor:string){
  if(!uuid.test(ownerBootId)||!uuid.test(apiBootId)||ownerBootId===apiBootId||!isCanonicalBackupArchiveName(candidate)||!isCanonicalBackupArchiveName(survivor)||candidate===survivor)throw unavailable();
  // The actual owner verifier must positively admit the lease before any
  // archive is opened. An ordinary or forged lease cannot enter this hook.
  const owner=await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId),liveLease=lease as ActualRuntimeLockLease;
  if(await fixtureOwner(root,liveLease,ownerBootId)!==owner)throw unavailable();
  const handles:FileHandle[]=[];
  try{
    const graph=await observeGraph(root,liveLease,ownerBootId),inventory=await holdInventory(root,liveLease,handles);
    verifyGraphInventory(graph,inventory);
    const oldRef=exactC1(graph,candidate,inventory),survivorRef=exactC1(graph,survivor,inventory);
    if(graph.restores.some(ref=>ref.archiveName===candidate||ref.digest===oldRef.digest)||oldRef.digest===survivorRef.digest)throw unavailable();
    const old=await authenticateReference(root,liveLease,ownerBootId,oldRef),fresh=await authenticateReference(root,liveLease,ownerBootId,survivorRef);
    const created=Date.parse(old.preview.createdAt),remaining=Date.parse(fresh.preview.createdAt),syntheticReviewTime=created+15*86_400_000;
    if(!Number.isFinite(syntheticReviewTime)||!Number.isFinite(remaining)||remaining<created||remaining>syntheticReviewTime)throw unavailable();
    const held=await openHeldArchivePair(inventory.parents,inventory.backups,{name:candidate,expected:old.readback},{name:survivor,expected:fresh.readback},handles);
    await verifyInventory(root,liveLease,inventory);
    if(!equal(graph,await observeGraph(root,liveLease,ownerBootId)))throw unavailable();
    if(await fixtureOwner(root,liveLease,ownerBootId)!==owner)throw unavailable();
    await verifyHeldArchivePair(inventory.parents,inventory.backups,held,await resolveApprovedRuntimeForHost(root));
    await assertCompletedWorkspacesClear(inventory.parents,inventory.backups);
    await verifyRotationScope(root,liveLease,inventory.parents,[inventory.backups]);
    await verifyInventoryFiles(inventory);await verifyHeldArchivePairFiles(held);
    const identityHash=sha(JSON.stringify({owner,apiBootId,graph,inventoryDigest:inventory.inventoryDigest,oldRef,survivorRef,created,remaining,syntheticReviewTime}));
    return Object.freeze({kind:'synthetic-retention-approved-owner-observation' as const,history:'physically-retained' as const,protectedSourceSafety:'present' as const,
      candidateC1:'matched' as const,survivor:'authenticated-compatible' as const,age:'synthetic-15-day-boundary' as const,identityHash,
      contextAuthority:'not-issued' as const,deletionAuthority:'not-issued' as const});
  }finally{await closeRotationHandles(handles);}
}
