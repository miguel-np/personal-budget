import type {FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import type {ApprovedRestoreRecord} from './approved-restore-journal-record.js';
import {fileEvidence,type CanonicalArchiveFileIdentity} from './canonical-archive-source.js';
import {prepareApprovedSelectedSourceReceipt,describeApprovedSelectedSourceReceipt} from './full-restore-preflight.js';
import {closeRotationHandles,fdPath,openMaintenanceParents,openPrivateFile,privateDirectory,verifyPrivateFile,verifyRotationScope} from './maintenance-rotation-files.js';
const unavailable=()=>Error('Exact original restored source/safety archives unavailable. Keep gates fenced.');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export interface RetiredArchiveSnapshot{readonly key:CanonicalArchiveFileIdentity;readonly archives:readonly {readonly name:string;readonly archive:CanonicalArchiveFileIdentity;readonly sidecar:CanonicalArchiveFileIdentity}[]}
/** Fixed source/safety/key metadata from the actual original held-pair
 * boundary; caller verifies that pair immediately after this capture. */
export async function captureRetiredArchiveSnapshot(root:string,lease:unknown,record:ApprovedRestoreRecord):Promise<RetiredArchiveSnapshot>{
  if(!record.safety?.sizeBytes||!record.safety.digest||!record.safety.manifestHash)throw unavailable();
  const handles:FileHandle[]=[];
  try{const parents=await openMaintenanceParents(root,lease,handles),hard=parents.hardened,backups=await privateDirectory(join(fdPath(hard.handle),'backups'),join(hard.canonical,'backups'),handles),key=await openPrivateFile(join(fdPath(hard.handle),'backup-key.bin'),32n,handles);
    if(key.info.size!==32n)throw unavailable();const archives=[],files=[key];
    for(const entry of [record.selected,record.safety]){const archive=await openPrivateFile(join(fdPath(backups.handle),entry.name),BigInt(entry.sizeBytes!),handles),sidecar=await openPrivateFile(join(fdPath(backups.handle),entry.name+'.sha256'),4096n,handles);
      if(archive.info.size!==BigInt(entry.sizeBytes!))throw unavailable();files.push(archive,sidecar);archives.push({name:entry.name,archive:fileEvidence(archive.info),sidecar:fileEvidence(sidecar.info)});}
    await verifyRotationScope(root,lease,parents,[backups]);for(const file of files)await verifyPrivateFile(file);return Object.freeze({key:fileEvidence(key.info),archives:Object.freeze(archives)});
  }finally{await closeRotationHandles(handles);}
}
/** Fresh genuine owner lease: AES/GCM/v4 reauthentication of both exact
 * immutable archives and original key, then final physical identity check. */
export async function verifyRetiredArchiveSnapshot(root:string,lease:unknown,ownerBootId:string,record:ApprovedRestoreRecord,expected:RetiredArchiveSnapshot):Promise<void>{
  if(!record.safety?.sizeBytes||!equal(await captureRetiredArchiveSnapshot(root,lease,record),expected))throw unavailable();
  for(const [index,entry] of [record.selected,record.safety].entries()){
    const {receipt}=await prepareApprovedSelectedSourceReceipt(root,lease,ownerBootId,entry.name),actual=await describeApprovedSelectedSourceReceipt(root,lease,ownerBootId,receipt);
    if(actual.source.label!==entry.name||!equal(actual.source.archive,expected.archives[index]?.archive)||!equal(actual.source.sidecar,expected.archives[index]?.sidecar)||actual.ciphertextDigest!==entry.digest||actual.manifestDigest!==entry.manifestHash||actual.sizeBytes!==entry.sizeBytes||actual.imageId!==record.imageId||actual.platform!==record.platform)throw unavailable();
  }
  if(!equal(await captureRetiredArchiveSnapshot(root,lease,record),expected))throw unavailable();
}
