import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import { prepareSyntheticFullRestorePreview, consumeSyntheticFullRestorePreview, rehearseSyntheticFullRestoreInstallation, authenticateCompletedArchive, reauthenticateCompletedArchive, reauthenticateRetiredCompletedArchive, recheckCompletedArchiveSources, prepareApprovedSelectedArchiveReadback, consumeApprovedSelectedArchiveReadback, prepareApprovedSelectedSourceReceipt, redeemApprovedSelectedSourceReceipt, recheckApprovedSelectedSourceBytes, describeApprovedSelectedSourceReceipt, recheckApprovedSelectedSourceDuringSafety } from '../../../scripts/full-restore-preflight.js';

import { advanceMaintenanceJournal, createMaintenanceJournal } from '../../../scripts/maintenance-journal.js';
import { readCompletedSnapshotForProof, archiveCompletedForProof, retireCompletedForProof, verifyRetiredHistory } from '../../../scripts/maintenance-journal-history.js';
import { openFixedArchivePair, observeFixedArchiveReadback, sameReadback } from '../../../scripts/canonical-archive-source.js';
import { openMaintenanceParents, privateDirectory, fdPath, closeRotationHandles, verifyRotationScope } from '../../../scripts/maintenance-rotation-files.js';
import { resolveApprovedRuntimeForHost } from '../../../scripts/actual-runtime-preflight.js';
import type { FileHandle } from 'node:fs/promises';
import { prepareCanonicalBackupStage, assertCanonicalBackupStage } from '../../../scripts/actual-backup-work.js';
import { publishDurableBackupPair } from '../../../scripts/backup-durable-publication.js';
import { archiveName, context, date, hash, partition, roots, fixture, evidence, noScratch } from './full-restore-fixture.js';


vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, rm: vi.fn(actual.rm), rename: vi.fn(actual.rename), open:vi.fn(actual.open) };
});
const actual = await vi.importActual<typeof FsPromises>('node:fs/promises');
beforeEach(()=>{vi.mocked(rm).mockImplementation(actual.rm);vi.mocked(rename).mockImplementation(actual.rename);vi.mocked(open).mockImplementation(actual.open);vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.mocked(rm).mockReset();vi.mocked(rm).mockImplementation(actual.rm);vi.mocked(rename).mockReset();vi.mocked(rename).mockImplementation(actual.rename);vi.mocked(open).mockReset();vi.mocked(open).mockImplementation(actual.open);vi.unstubAllEnvs();vi.useRealTimers();await Promise.all(roots.splice(0).map(root=>actual.rm(root,{recursive:true,force:true})));});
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
  it('rehearses only authenticated selected bytes and app state in private scratch',async()=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const result=await rehearseSyntheticFullRestoreInstallation(f.root,lease,confirmation);
      expect(result).toEqual({scope:'synthetic_private_staging_only',actualBytes:'verified',applicationState:'verified',previousSyntheticState:'preserved',safetyArchive:'not_created',runtime:'not_started'});
      await expect(rehearseSyntheticFullRestoreInstallation(f.root,lease,confirmation)).rejects.toThrow();
      expect(await evidence(f)).toEqual(before);await noScratch(f);
    });
  });
  it.each(['actual','application'] as const)('rejects altered %s bytes during synthetic staging, preserving originals',async kind=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      let tampered=false;
      vi.mocked(rename).mockImplementation(async(source,target)=>{
        await actual.rename(source,target);
        const destination=String(target);
        if(kind==='actual'&&destination.endsWith('/installed-actual')){tampered=true;await writeFile(join(destination,'nested','binary'),Buffer.from([0,1,2,254]));}
        if(kind==='application'&&destination.endsWith('/installed-app/budgets')){tampered=true;await writeFile(join(destination,partition,'app-preferences.json'),'tampered');}
      });
      await expect(rehearseSyntheticFullRestoreInstallation(f.root,lease,confirmation)).rejects.toThrow();
      expect(tampered).toBe(true);expect(await evidence(f)).toEqual(before);await noScratch(f);
      expect((await readdir(f.hardened)).some(name=>name.startsWith('.pre-restore-'))).toBe(false);
    });
  });
  it('rechecks the original selected archive identity after private staging',async()=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {confirmation}=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      let changed=false;
      vi.mocked(rename).mockImplementation(async(source,target)=>{
        await actual.rename(source,target);
        if(String(target).endsWith('/installed-app/budgets')){
          changed=true;await writeFile(f.archive,before[0]!);
        }
      });
      await expect(rehearseSyntheticFullRestoreInstallation(f.root,lease,confirmation)).rejects.toThrow();
      expect(changed).toBe(true);expect(await evidence(f)).toEqual(before);await noScratch(f);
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
  it.each(['backups','hardened'].flatMap(directory=>['.backup-stage-','.backup-work-','.personal-budget-restore-stage-','.full-restore-review-','.full-restore-preserved-'].map(prefix=>({directory,prefix}))))('rejects and preserves $prefix in $directory before authentication',async({directory,prefix})=>{
    const f=await complete();
    const retained=join(directory==='backups'?f.backups:f.hardened,prefix+'unresolved');
    const before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const snapshot=await readCompletedSnapshotForProof(f.root,lease);
      await mkdir(retained,{mode:0o700});
      await writeFile(join(retained,'untouched'),'synthetic recovery evidence',{mode:0o600});
      await expect(authenticateCompletedArchive(f.root,lease,snapshot)).rejects.toThrow();
      expect(await readFile(join(retained,'untouched'),'utf8')).toBe('synthetic recovery evidence');
      expect(await evidence(f)).toEqual(before);
    });
  });
  it.each(['backups','hardened'].flatMap(directory=>['.backup-stage-','.backup-work-','.personal-budget-restore-stage-','.full-restore-review-','.full-restore-preserved-'].map(prefix=>({directory,prefix}))))('rejects and preserves $prefix in $directory after authentication',async({directory,prefix})=>{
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
describe.skipIf(process.platform!=='linux')('approved selected source readback has no synthetic or ordinary lease issuer',()=>{
  it('rejects a valid canonical encrypted fixture under an ordinary lock, without scratch, writes or a permit',async()=>{
    const f=await fixture('good');
    const before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(prepareApprovedSelectedArchiveReadback(f.root,lease,context.bootId,archiveName)).rejects.toThrow();
      await expect(prepareApprovedSelectedArchiveReadback(f.root,lease,context.bootId,'../'+archiveName)).rejects.toThrow();
      const synthetic=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      await expect(consumeApprovedSelectedArchiveReadback(f.root,lease,context.bootId,synthetic.confirmation)).rejects.toThrow();
      await expect(consumeApprovedSelectedArchiveReadback(f.root,lease,context.bootId,{})).rejects.toThrow();
      expect(await consumeSyntheticFullRestorePreview(f.root,lease,synthetic.confirmation)).toEqual(synthetic.preview);
      expect(await evidence(f)).toEqual(before);await noScratch(f);
    });
  });
  it('rejects a stale ordinary lease before touching the selected source',async()=>{
    const f=await fixture('good'),before=await evidence(f);
    const stale=await withActualRuntimeLockLease(f.root,async lease=>lease);
    await expect(prepareApprovedSelectedArchiveReadback(f.root,stale,context.bootId,archiveName)).rejects.toThrow();
    expect(await evidence(f)).toEqual(before);await noScratch(f);
  });
});

describe.skipIf(process.platform!=='linux')('cross-lease selected source continuity cannot issue from ordinary or synthetic authority',()=>{
  it('rejects ordinary same and fresh leases, even with a genuine encrypted source and genuine synthetic proof',async()=>{
    const f=await fixture('good');
    const before=await evidence(f);
    const previous=await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(prepareApprovedSelectedSourceReceipt(f.root,lease,context.bootId,archiveName)).rejects.toThrow();
      const synthetic=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      await expect(redeemApprovedSelectedSourceReceipt(f.root,lease,context.bootId,synthetic.confirmation)).rejects.toThrow();
      await expect(recheckApprovedSelectedSourceBytes(f.root,lease,context.bootId,synthetic.confirmation)).rejects.toThrow();
      expect(await consumeSyntheticFullRestorePreview(f.root,lease,synthetic.confirmation)).toEqual(synthetic.preview);
      return synthetic.confirmation;
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(prepareApprovedSelectedSourceReceipt(f.root,lease,context.bootId,archiveName)).rejects.toThrow();
      await expect(redeemApprovedSelectedSourceReceipt(f.root,lease,context.bootId,previous)).rejects.toThrow();
      await expect(redeemApprovedSelectedSourceReceipt(f.root,lease,context.bootId,{})).rejects.toThrow();
      await expect(recheckApprovedSelectedSourceBytes(f.root,lease,context.bootId,previous)).rejects.toThrow();
      expect(await evidence(f)).toEqual(before);await noScratch(f);
    });
  });
  it('rejects projection of a synthetic or forged source receipt without exposing archive evidence',async()=>{
    const f=await fixture('good');
    const before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const synthetic=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      await expect(describeApprovedSelectedSourceReceipt(f.root,lease,context.bootId,synthetic.confirmation)).rejects.toThrow();
      await expect(describeApprovedSelectedSourceReceipt(f.root,lease,context.bootId,{})).rejects.toThrow();
      expect(await consumeSyntheticFullRestorePreview(f.root,lease,synthetic.confirmation)).toEqual(synthetic.preview);
      expect(await evidence(f)).toEqual(before);await noScratch(f);
    });
  });
  it('reads the same real encrypted synthetic source during an exact owned stage and detects key ABA',async()=>{
    const f=await fixture('good');
    await withActualRuntimeLockLease(f.root,async lease=>{
      async function readback(){
        const handles:FileHandle[]=[];
        try{
          const parents=await openMaintenanceParents(f.root,lease,handles);
          const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),f.backups,handles);
          const {archive,sidecar,key}=await openFixedArchivePair(parents,backups,archiveName,64n*1024n*1024n,handles);
          const value=await observeFixedArchiveReadback(parents,backups,[archive,sidecar,key],archiveName,await resolveApprovedRuntimeForHost(f.root),f.manifestHash);
          await verifyRotationScope(f.root,lease,parents,[backups]);return value;
        }finally{await closeRotationHandles(handles);}
      }
      const before=await readback(),original=await evidence(f);
      const stage=await prepareCanonicalBackupStage(f.root,lease,f.backups,async(_work,_stage,proof)=>{
        await assertCanonicalBackupStage(f.root,lease,proof);
        expect(sameReadback(before,await readback())).toBe(true);
        const key=await readFile(f.keyFile);await writeFile(f.keyFile,randomBytes(32));await writeFile(f.keyFile,key);key.fill(0);
        expect(sameReadback(before,await readback())).toBe(false);
        await assertCanonicalBackupStage(f.root,lease,proof);
      });
      await assertCanonicalBackupStage(f.root,lease,stage.stageProof);
      expect(await evidence(f)).toEqual(original);await noScratch(f);
    });
  });
  it('cannot use a genuine owned stage or synthetic archive proof as a production restore source permit',async()=>{
    const f=await fixture('good'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const synthetic=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const stage=await prepareCanonicalBackupStage(f.root,lease,f.backups,async(work,path,proof)=>{
        await writeFile(join(path,'preserve'),'synthetic stage marker',{mode:0o600});
        await assertCanonicalBackupStage(f.root,lease,proof);
        await expect(recheckApprovedSelectedSourceDuringSafety(f.root,lease,synthetic.confirmation,proof)).rejects.toThrow();
        await expect(recheckApprovedSelectedSourceDuringSafety(f.root,lease,{},proof)).rejects.toThrow();
        expect(await readFile(join(path,'preserve'),'utf8')).toBe('synthetic stage marker');
        void work;
      });
      await assertCanonicalBackupStage(f.root,lease,stage.stageProof);
      await expect(recheckApprovedSelectedSourceDuringSafety(f.root,lease,synthetic.confirmation,stage.stageProof)).rejects.toThrow();
      expect(await readFile(join(f.backups,stage.stageName,'preserve'),'utf8')).toBe('synthetic stage marker');
      expect(await evidence(f)).toEqual(before);await noScratch(f);
    });
  });
  it('rejects a stale lock and arbitrary selected pathname',async()=>{
    const f=await fixture('good'),before=await evidence(f);
    const stale=await withActualRuntimeLockLease(f.root,async lease=>lease);
    await expect(prepareApprovedSelectedSourceReceipt(f.root,stale,context.bootId,archiveName)).rejects.toThrow();
    await expect(prepareApprovedSelectedSourceReceipt(f.root,stale,context.bootId,'../'+archiveName)).rejects.toThrow();
    expect(await evidence(f)).toEqual(before);await noScratch(f);
  });
});
