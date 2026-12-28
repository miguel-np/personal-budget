import { realpath,type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename,dirname,join } from 'node:path';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';
import { assertSyntheticRestoreArchivePair,prepareSyntheticFullRestorePreview } from './full-restore-preflight.js';
import { observeRetiredMaintenanceArchiveReferences } from './maintenance-journal-history.js';
import { assertCompletedWorkspacesClear } from './canonical-archive-workspace.js';
import { closeRotationHandles,fdPath,listBoundedNames,openMaintenanceParents,privateDirectory,verifyRotationScope } from './maintenance-rotation-files.js';

const unavailable=()=>Error('Synthetic retention review unavailable. Preserve all archives.');
const ageLimitMs=15*24*60*60*1000;

async function verifySyntheticReviewScope(root:string,lease:unknown,candidate:string,survivor:string):Promise<void>{
  const handles:FileHandle[]=[];
  try{
    const fixture=await privateDirectory(root,root,handles);
    const parents=await openMaintenanceParents(root,lease,handles);
    const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
    const names=await listBoundedNames(parents.hardened,256);
    if(names.some(name=>name.startsWith('.full-restore-history')))throw unavailable();
    const references=await observeRetiredMaintenanceArchiveReferences(root,lease);
    if(references.kind!=='observed'||references.references.length!==0)throw unavailable();
    await assertCompletedWorkspacesClear(parents,backups);
    const expected=[candidate,candidate+'.sha256',survivor,survivor+'.sha256'].sort();
    if(JSON.stringify(await listBoundedNames(backups,5))!==JSON.stringify(expected))throw unavailable();
    await verifyRotationScope(root,lease,parents,[fixture,backups]);
    if(JSON.stringify(names)!==JSON.stringify(await listBoundedNames(parents.hardened,256)))throw unavailable();
  }finally{await closeRotationHandles(handles);}
}

/** Explicit disposable rehearsal, no production owner/retention authority, no
 * token or archive mutation. Both independent ciphertexts must authenticate
 * with the same original key and approved runtime; manifest dates, not names
 * or mtimes, establish the synthetic age observation. */
export async function rehearseSyntheticRetentionAgeReview(root:string,lease:unknown,candidate:string,survivor:string,now:number){
  if(process.platform!=='linux'||dirname(root)!==await realpath(tmpdir())||!/^pb-full-restore-preflight-[A-Za-z0-9]{6}$/u.test(basename(root))||
    !isCanonicalBackupArchiveName(candidate)||!isCanonicalBackupArchiveName(survivor)||candidate===survivor||!Number.isSafeInteger(now))throw unavailable();
  await verifySyntheticReviewScope(root,lease,candidate,survivor);
  const candidateReview=await prepareSyntheticFullRestorePreview(root,lease,candidate);
  const survivorReview=await prepareSyntheticFullRestorePreview(root,lease,survivor);
  const created=Date.parse(candidateReview.preview.createdAt),remaining=Date.parse(survivorReview.preview.createdAt);
  if(!Number.isFinite(created)||!Number.isFinite(remaining)||created>now||remaining>now||remaining<created)throw unavailable();
  await verifySyntheticReviewScope(root,lease,candidate,survivor);
  await assertSyntheticRestoreArchivePair(root,lease,candidateReview.confirmation,survivorReview.confirmation);
  // Recheck the bounded name set after both captured source descriptors/hashes
  // were read back; this is still not CAS against unrelated processes.
  await verifySyntheticReviewScope(root,lease,candidate,survivor);
  return Object.freeze({kind:'synthetic-age-observed' as const,candidateAge:now-created>=ageLimitMs?'at-least-15-days' as const:'under-15-days' as const,
    compatibleDistinctSurvivor:'authenticated' as const,deletion:'not-authorized' as const});
}
