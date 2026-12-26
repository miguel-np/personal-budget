import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile, truncate } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { resolveApprovedRuntimeForHost } from '../../../scripts/actual-runtime-preflight.js';
import { HARDENED_IMAGE, HARDENED_MARKER, type HardenedRuntimeIdentity } from '../../../scripts/actual-runtime-provenance.js';
import { checksumSidecarContents, type BackupManifest } from '../../../scripts/backup-restore.js';
import { encryptBackupFile } from '../../../scripts/backup-encryption.js';
import { prepareSyntheticFullRestorePreview, consumeSyntheticFullRestorePreview, authenticateCompletedArchive, reauthenticateCompletedArchive, reauthenticateRetiredCompletedArchive, recheckCompletedArchiveSources } from '../../../scripts/full-restore-preflight.js';

import { advanceMaintenanceJournal, createMaintenanceJournal } from '../../../scripts/maintenance-journal.js';
import { readCompletedSnapshotForProof, archiveCompletedForProof, retireCompletedForProof, verifyRetiredHistory } from '../../../scripts/maintenance-journal-history.js';
import { publishDurableBackupPair } from '../../../scripts/backup-durable-publication.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, rm: vi.fn(actual.rm) };
});
const actual = await vi.importActual<typeof FsPromises>('node:fs/promises');
const execute = promisify(execFile);
const roots: string[] = [];
const archiveName = 'personal-budget-20261226T120000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c03.tar.gz.enc';
const context = { bootId:'bc5a01d0-77ec-49d5-8223-a35624e19b3b', contextHash:'a'.repeat(64) };
const date = '2026-12-26T12:00:00.000Z';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const partition = 'a'.repeat(64);
async function fixtureRoot(rotation: boolean) {
  const root=await mkdtemp(join(tmpdir(),rotation?'pb-maintenance-rotation-':'pb-full-restore-preflight-'));roots.push(root);
  return root;
}
async function rotationMarker(hardened:string,rotation:boolean) {
  if(rotation) await writeFile(join(hardened,'.maintenance-rotation-fixture'),'personal-budget-synthetic-rotation-v1\n',{mode:0o600});
}
function fixtureManifest(manifest:BackupManifest,kind:string) {
  return kind==='legacy'?{...manifest,schemaVersion:3,actualServerData:{root:'actual-server-data'}}:manifest;
}
async function fixture(kind = 'good', rotation = false) {
  const root=await fixtureRoot(rotation);
  const hardened=join(root,'.local','hardened'),backups=join(hardened,'backups');
  await mkdir(backups,{recursive:true,mode:0o700});
  await mkdir(join(root,'infrastructure','actual'),{recursive:true,mode:0o700});
  for(const name of ['compose.yaml','infrastructure/actual/approved-runtime.json']) {
    await writeFile(join(root,name),await readFile(resolve(name)),{mode:0o600});
  }
  await writeFile(join(hardened,'.full-restore-preflight-fixture'),'personal-budget-synthetic-full-restore-preflight-v1\n',{mode:0o600});
  await rotationMarker(hardened,rotation);
  const contextFile=join(hardened,'.full-restore-preflight-context.json');
  await writeFile(contextFile,JSON.stringify(context),{mode:0o600});
  const runtime=(await resolveApprovedRuntimeForHost(root)).identity;
  const source=join(root,'fixture-source'),bundle=join(source,'personal-budget-backup');
  const actual=join(bundle,'actual-server-data'),state=join(bundle,'personal-budget-state');
  const budget=join(state,'budgets',partition),legacy=join(state,'legacy');
  await mkdir(actual,{recursive:true,mode:0o700});
  await mkdir(join(budget,'documents'),{recursive:true,mode:0o700});
  await mkdir(join(legacy,'documents'),{recursive:true,mode:0o700});
  await writeFile(join(actual,HARDENED_MARKER),HARDENED_IMAGE+'\n',{mode:0o600});
  await writeFile(join(actual,'synthetic-volume'),'private synthetic fixture only',{mode:0o600});
  await writeFile(join(budget,'.personal-budget-context.json'),JSON.stringify({version:1,budgetKey:partition}),{mode:0o600});
  const preferences=Buffer.from(JSON.stringify({theme:'dark'}));
  await writeFile(join(budget,'app-preferences.json'),preferences,{mode:0o600});
  const documentId='c0d3d5c1-c734-41aa-b098-0f76e3888c09',fileName=documentId+'.pdf';
  const document=Buffer.from('%PDF-1.4\nSynthetic fixture only\n');
  const index=Buffer.from(JSON.stringify({version:1,documents:[{id:documentId,fileName,displayName:'Synthetic document',
    mediaType:'application/pdf',sizeBytes:document.length,sha256:hash(document),addedAt:date,links:[]}]}));
  await writeFile(join(budget,'documents-index.json'),index,{mode:0o600});
  await writeFile(join(budget,'documents',fileName),kind==='document-hash'?Buffer.concat([document.subarray(0,-1),Buffer.from('x')]):document,{mode:0o600});
  const sourceIdentity:HardenedRuntimeIdentity={...runtime,
    ...(kind==='image'?{imageId:'sha256:'+'f'.repeat(64)}:{}),
    ...(kind==='platform'?{platform:runtime.platform==='linux/amd64'?'linux/arm64':'linux/amd64'}:{})};
  const manifest:BackupManifest={format:'personal-budget-backup',schemaVersion:4,createdAt:date,
    actualServerData:{root:'actual-server-data',runtime:sourceIdentity},personalBudgetState:{root:'personal-budget-state',
      legacy:{directory:'legacy',files:[],documents:{directory:'documents',files:[]}},budgets:[{key:partition,directory:'budgets/'+partition,
        files:[{name:'app-preferences.json',sizeBytes:preferences.length,sha256:kind==='manifest-hash'?'f'.repeat(64):hash(preferences)},{name:'documents-index.json',sizeBytes:index.length,sha256:hash(index)}],documents:{directory:'documents',files:[{fileName,sizeBytes:document.length,sha256:hash(document)}]}}],
      legacyOwnerBudgetKey:null},exclusions:[]};
  const actualManifest=fixtureManifest(manifest,kind);
  await writeFile(join(bundle,'backup-manifest.json'),JSON.stringify(actualManifest,null,2)+'\n',{mode:0o600});
  if(kind==='symlink')await symlink('/tmp',join(actual,'unsafe-link'));
  if(kind==='readonly-dir'){
    const blocked=join(actual,'blocked');await mkdir(blocked,{mode:0o700});
    await writeFile(join(blocked,'file'),'synthetic',{mode:0o600});await chmod(blocked,0o500);
  }
  if(kind==='expanded'||kind==='raw-expanded'){await writeFile(join(actual,'oversized-sparse'),'',{mode:0o600});await truncate(join(actual,'oversized-sparse'),129*1024*1024);}
  const tar=join(source,'fixture.tar.gz');
  await execute('tar',[...(kind==='raw-expanded'?[]:['--sparse']),'-czf',tar,'-C',source,'personal-budget-backup']);
  if(kind==='readonly-dir')await chmod(join(actual,'blocked'),0o700);
  const archive=join(backups,archiveName),keyFile=join(hardened,'backup-key.bin');
  const key=randomBytes(32);
  await encryptBackupFile(tar,archive,key);
  const ciphertext=await readFile(archive),digest=hash(ciphertext);
  await writeFile(archive+'.sha256',checksumSidecarContents(archiveName,digest),{mode:0o600});
  await writeFile(keyFile,kind==='wrong-key'?randomBytes(32):key,{mode:0o600});key.fill(0);
  if(kind==='bad-sidecar')await writeFile(archive+'.sha256',checksumSidecarContents(archiveName,digest).trim()+' extra\n');
  if(kind==='tamper'||kind==='tamper-rehash'){
    const bad=Buffer.from(ciphertext);bad[30]=bad[30]!^1;await writeFile(archive,bad);
    if(kind==='tamper-rehash')await writeFile(archive+'.sha256',checksumSidecarContents(archiveName,hash(bad)));
  }
  return {root,hardened,backups,archive,keyFile,contextFile, runtime, manifestHash:hash(Buffer.from(JSON.stringify(actualManifest,null,2)+'\n'))};
}
async function evidence(f:Awaited<ReturnType<typeof fixture>>){
  return Promise.all([f.archive,f.archive+'.sha256',f.keyFile,f.contextFile].map(path=>readFile(path)));
}
async function noScratch(f:Awaited<ReturnType<typeof fixture>>){
  const names=await readdir(f.hardened);
  expect(names.filter(name=>name.startsWith('.full-restore-review-'))).toEqual([]);
  expect(names).not.toContain('actual-server-data');expect(names).not.toContain('app-state');
}
beforeEach(()=>{vi.mocked(rm).mockImplementation(actual.rm);vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.mocked(rm).mockReset();vi.mocked(rm).mockImplementation(actual.rm);vi.unstubAllEnvs();vi.useRealTimers();await Promise.all(roots.splice(0).map(root=>actual.rm(root,{recursive:true,force:true})));});
describe.skipIf(process.platform!=='linux')('read-only encrypted v4 full restore synthetic preflight',()=>{
  it('authenticates canonical encrypted bytes, exposes only bounded metadata and consumes one opaque proof',async()=>{
    const f=await fixture(),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {preview,confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      expect(preview).toEqual({createdAt:date,sizeBytes:before[0]!.length,appStatePartitions:1,scope:'all_actual_and_personal_budget'});
      expect(JSON.stringify(preview)).not.toContain(archiveName);
      expect(JSON.stringify(confirmation)).toBe('{}');
      await expect(consumeSyntheticFullRestorePreview(f.root,lease,{})).rejects.toThrow();
      expect(await consumeSyntheticFullRestorePreview(f.root,lease,confirmation)).toEqual(preview);
      await expect(consumeSyntheticFullRestorePreview(f.root,lease,confirmation)).rejects.toThrow();
      expect(await evidence(f)).toEqual(before);await noScratch(f);
    });
  });
  it.each(['wrong-key','tamper','tamper-rehash','bad-sidecar','image','platform','manifest-hash','document-hash','legacy','symlink','readonly-dir','expanded','raw-expanded'])('rejects %s without changing source',async kind=>{
    const f=await fixture(kind),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(prepareSyntheticFullRestorePreview(f.root,lease,archiveName)).rejects.toThrow();
      expect(await evidence(f)).toEqual(before);await noScratch(f);
    });
  });
  it.each(['archive','key','context','sidecar'])('invalidates once on %s drift after preview',async kind=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const path=kind==='archive'?f.archive:kind==='key'?f.keyFile:kind==='sidecar'?f.archive+'.sha256':f.contextFile;
      const bytes=await readFile(path);await writeFile(path,kind==='context'?JSON.stringify({...context,contextHash:'b'.repeat(64)}):bytes);
      await expect(consumeSyntheticFullRestorePreview(f.root,lease,confirmation)).rejects.toThrow();
      await expect(consumeSyntheticFullRestorePreview(f.root,lease,confirmation)).rejects.toThrow();
      await noScratch(f);
    });
  });
  it('reports retained scratch and blocks another review when exact own cleanup fails',async()=>{
    const f=await fixture(),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      vi.mocked(rm).mockRejectedValueOnce(new Error('synthetic cleanup fault'));
      await expect(prepareSyntheticFullRestorePreview(f.root,lease,archiveName)).rejects.toThrow('Private review scratch was not retired');
      const retained=(await readdir(f.hardened)).filter(name=>name.startsWith('.full-restore-review-'));
      expect(retained).toHaveLength(1);
      await expect(prepareSyntheticFullRestorePreview(f.root,lease,archiveName)).rejects.toThrow('Private review scratch was not retired');
      expect((await readdir(f.hardened)).filter(name=>name.startsWith('.full-restore-review-'))).toEqual(retained);
      expect(await evidence(f)).toEqual(before);
    });
  });
  it('rejects context ABA even if fixture context bytes return to their previous value',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const old=await readFile(f.contextFile);
      await writeFile(f.contextFile,JSON.stringify({...context,contextHash:'b'.repeat(64)}));
      await writeFile(f.contextFile,old);
      await expect(consumeSyntheticFullRestorePreview(f.root,lease,confirmation)).rejects.toThrow();
      await noScratch(f);
    });
  });
  it('rejects expired, wrong lease and arbitrary names',async()=>{
    const f=await fixture();let expired:unknown;
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(prepareSyntheticFullRestorePreview(f.root,lease,'../'+archiveName)).rejects.toThrow();
      vi.useFakeTimers({toFake:['performance']});
      const p=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);expired=p.confirmation;
      vi.advanceTimersByTime(180001);
      await expect(consumeSyntheticFullRestorePreview(f.root,lease,p.confirmation)).rejects.toThrow();vi.useRealTimers();
      expired=(await prepareSyntheticFullRestorePreview(f.root,lease,archiveName)).confirmation;
    });
    await withActualRuntimeLockLease(f.root,async lease=>{await expect(consumeSyntheticFullRestorePreview(f.root,lease,expired)).rejects.toThrow();});
    await noScratch(f);
  });
});

describe.skipIf(process.platform!=='linux')('completed journal canonical archive readback',()=>{
  async function complete(kind='good'){
    const f=await fixture('good',true);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const intent={operationId:'c0d3d5c1-c734-41aa-b098-0f76e3888c01',...context,imageId:f.runtime.imageId,platform:f.runtime.platform};
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      const stage=await mkdtemp(join(f.backups,'.backup-stage-'));
      const staged=join(stage,archiveName);
      await rename(f.archive,staged); await rename(f.archive+'.sha256',staged+'.sha256');
      const digest=hash(await readFile(staged)),manifestHash=kind==='manifest'?'f'.repeat(64):f.manifestHash;
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'plan-archive',archiveName});
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'prepare-archive',digest,manifestHash});
      const pair=await publishDurableBackupPair(f.root,lease,{stageName:basename(stage),archiveName,expectedDigest:digest});
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'record-publication',pair});
      await actual.rm(stage,{recursive:true});
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'begin-restart'});
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'complete',contextHash:context.contextHash,imageId:f.runtime.imageId,platform:f.runtime.platform,resultBootId:'c0d3d5c1-c734-41aa-b098-0f76e3888c02'});
    });
    return f;
  }
  it.each(['good','manifest','key','digest','stage','tamper-rehash'])('reauthenticates a completed journal: %s',async kind=>{
    const f=await complete(kind);
    if(kind==='key') await writeFile(f.keyFile,randomBytes(32));
    if(kind==='digest'||kind==='tamper-rehash'){
      const bytes=await readFile(f.archive);bytes[30]=bytes[30]!^1;await writeFile(f.archive,bytes);
      if(kind==='tamper-rehash') await writeFile(f.archive+'.sha256',checksumSidecarContents(archiveName,hash(bytes)));
    }
    const unknown=join(f.backups,'.backup-stage-unknown');
    if(kind==='stage') await mkdir(unknown,{mode:0o700});
    const before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const snapshot=await readCompletedSnapshotForProof(f.root,lease);
      if(kind==='good'){
        const proof=await authenticateCompletedArchive(f.root,lease,snapshot);
        expect(JSON.stringify(proof)).toBe('{}');
        await reauthenticateCompletedArchive(f.root,lease,proof,snapshot);
        const duplicate=await readCompletedSnapshotForProof(f.root,lease);
        await expect(reauthenticateCompletedArchive(f.root,lease,proof,duplicate)).rejects.toThrow();
        await expect(reauthenticateCompletedArchive(f.root,lease,{...proof},snapshot)).rejects.toThrow();
        // ABA of the original key's bytes cannot substitute for its exact identity.
        const key=await readFile(f.keyFile);await writeFile(f.keyFile,randomBytes(32));await writeFile(f.keyFile,key);key.fill(0);
        await expect(reauthenticateCompletedArchive(f.root,lease,proof,snapshot)).rejects.toThrow();
      }else await expect(authenticateCompletedArchive(f.root,lease,snapshot)).rejects.toThrow();
      await expect(authenticateCompletedArchive(f.root,lease,{...snapshot})).rejects.toThrow();
      expect(await evidence(f)).toEqual(before);await noScratch(f);
      if(kind==='stage') expect(await readdir(unknown)).toEqual([]);
    });
  });
  it.each(['backups','hardened'].flatMap(directory=>['.backup-stage-','.backup-work-','.personal-budget-restore-stage-','.full-restore-review-'].map(prefix=>({directory,prefix}))))('rejects and preserves $prefix in $directory before authentication',async({directory,prefix})=>{
    const f=await complete();
    const retained=join(directory==='backups'?f.backups:f.hardened,prefix+'unresolved');
    await mkdir(retained,{mode:0o700});
    await writeFile(join(retained,'untouched'),'synthetic recovery evidence',{mode:0o600});
    const before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const snapshot=await readCompletedSnapshotForProof(f.root,lease);
      await expect(authenticateCompletedArchive(f.root,lease,snapshot)).rejects.toThrow();
      expect(await readFile(join(retained,'untouched'),'utf8')).toBe('synthetic recovery evidence');
      expect(await evidence(f)).toEqual(before);
    });
  });
  it.each(['backups','hardened'].flatMap(directory=>['.backup-stage-','.backup-work-','.personal-budget-restore-stage-','.full-restore-review-'].map(prefix=>({directory,prefix}))))('rejects and preserves $prefix in $directory after authentication',async({directory,prefix})=>{
    const f=await complete();
    const retained=join(directory==='backups'?f.backups:f.hardened,prefix+'unresolved');
    const before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const snapshot=await readCompletedSnapshotForProof(f.root,lease);
      vi.mocked(rm).mockImplementationOnce(async(path,options)=>{
        await mkdir(retained,{mode:0o700});
        await writeFile(join(retained,'untouched'),'synthetic recovery evidence',{mode:0o600});
        return actual.rm(path,options);
      });
      await expect(authenticateCompletedArchive(f.root,lease,snapshot)).rejects.toThrow();
      expect(await readFile(join(retained,'untouched'),'utf8')).toBe('synthetic recovery evidence');
      expect(await evidence(f)).toEqual(before);
    });
  });
  it.each(['good','archive','key','stage','retired-chain'])('reauthenticates the exact retired archive: %s',async kind=>{
    const f=await complete();
    const before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const snapshot=await readCompletedSnapshotForProof(f.root,lease);
      const duplicate=await readCompletedSnapshotForProof(f.root,lease);
      const proof=await authenticateCompletedArchive(f.root,lease,snapshot);
      const archived=await archiveCompletedForProof(f.root,lease,snapshot,[]);
      const retired=await retireCompletedForProof(f.root,lease,archived);
      await verifyRetiredHistory(f.root,lease,retired,snapshot);
      await expect(reauthenticateCompletedArchive(f.root,lease,proof,snapshot)).rejects.toThrow();
      await expect(reauthenticateRetiredCompletedArchive(f.root,lease,proof,duplicate,retired)).rejects.toThrow();
      await expect(reauthenticateRetiredCompletedArchive(f.root,lease,{...proof},snapshot,retired)).rejects.toThrow();
      await expect(reauthenticateRetiredCompletedArchive(f.root,lease,proof,snapshot,{...retired})).rejects.toThrow();
      const stage=join(f.backups,'.backup-work-unknown');
      const history=join(f.hardened,'.maintenance-history',snapshot.record.operationId,'retired.json');
      if(kind==='archive') await writeFile(f.archive,Buffer.concat([before[0]!,Buffer.from('x')]));
      if(kind==='key') await writeFile(f.keyFile,randomBytes(32));
      if(kind==='stage') await mkdir(stage,{mode:0o700});
      if(kind==='retired-chain') await writeFile(history,'{}');
      const current=await evidence(f);
      if(kind==='good') await reauthenticateRetiredCompletedArchive(f.root,lease,proof,snapshot,retired);
      else await expect(reauthenticateRetiredCompletedArchive(f.root,lease,proof,snapshot,retired)).rejects.toThrow();
      expect(await evidence(f)).toEqual(current);await noScratch(f);
      if(kind==='stage') expect(await readdir(stage)).toEqual([]);
      if(kind==='retired-chain') expect(await readFile(history,'utf8')).toBe('{}');
      await expect(readdir(join(f.hardened,'.maintenance-journal'))).rejects.toMatchObject({code:'ENOENT'});
    });
  });
  it.each(['active','retired'])('rechecks the exact %s sources without creating scratch or trusting a copied proof',async phase=>{
    const f=await complete();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const snapshot=await readCompletedSnapshotForProof(f.root,lease);
      const duplicate=await readCompletedSnapshotForProof(f.root,lease);
      const proof=await authenticateCompletedArchive(f.root,lease,snapshot);
      let retired:unknown;
      if(phase==='retired'){
        const archived=await archiveCompletedForProof(f.root,lease,snapshot,[]);
        retired=await retireCompletedForProof(f.root,lease,archived);
      }
      const calls=vi.mocked(rm).mock.calls.length;
      await recheckCompletedArchiveSources(f.root,lease,proof,snapshot,retired);
      expect(vi.mocked(rm).mock.calls).toHaveLength(calls);
      await expect(recheckCompletedArchiveSources(f.root,lease,{...proof},snapshot,retired)).rejects.toThrow();
      await expect(recheckCompletedArchiveSources(f.root,lease,proof,duplicate,retired)).rejects.toThrow();
      const stage=join(f.backups,'.backup-work-retained');
      await mkdir(stage,{mode:0o700});
      await expect(recheckCompletedArchiveSources(f.root,lease,proof,snapshot,retired)).rejects.toThrow();
      await actual.rm(stage,{recursive:true});
      const key=await readFile(f.keyFile);await writeFile(f.keyFile,randomBytes(32));await writeFile(f.keyFile,key);key.fill(0);
      await expect(recheckCompletedArchiveSources(f.root,lease,proof,snapshot,retired)).rejects.toThrow();
      expect(vi.mocked(rm).mock.calls).toHaveLength(calls);await noScratch(f);
    });
  });
  it('rejects retired archive evidence from a different lease',async()=>{
    const f=await complete();
    const prior=await withActualRuntimeLockLease(f.root,async lease=>{
      const snapshot=await readCompletedSnapshotForProof(f.root,lease);
      const proof=await authenticateCompletedArchive(f.root,lease,snapshot);
      const archived=await archiveCompletedForProof(f.root,lease,snapshot,[]);
      const retired=await retireCompletedForProof(f.root,lease,archived);
      return {snapshot,proof,retired};
    });
    // Ordinary acquisition may correctly reject retired maintenance history;
    // a stale token cannot pass regardless of that admission boundary.
    await expect(reauthenticateRetiredCompletedArchive(f.root,{},prior.proof,prior.snapshot,prior.retired)).rejects.toThrow();
    await noScratch(f);
  });
  it('rejects a completed snapshot from a stale lease',async()=>{
    const f=await complete();
    const snapshot=await withActualRuntimeLockLease(f.root,lease=>readCompletedSnapshotForProof(f.root,lease));
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(authenticateCompletedArchive(f.root,lease,snapshot)).rejects.toThrow();
    }); await noScratch(f);
  });
});
