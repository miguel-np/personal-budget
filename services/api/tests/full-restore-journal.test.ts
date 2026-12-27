import { mkdtemp, open, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import { encryptBackupFile } from '../../../scripts/backup-encryption.js';
import { prepareSyntheticFullRestorePreview } from '../../../scripts/full-restore-preflight.js';
import { publishDurableBackupPair } from '../../../scripts/backup-durable-publication.js';
import { createSyntheticFullRestoreJournal, planSyntheticRestoreSafety, recordSyntheticRestoreSafety, reauthenticateSyntheticRestoreSource, beginSyntheticRestoreInstallation, recordSyntheticRestoreInstallation, inspectSyntheticRestoreJournal, markSyntheticRestoreUncertain } from '../../../scripts/full-restore-journal.js';
import { archiveName, execute, roots, hash, fixture, evidence, noScratch } from './full-restore-fixture.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, rm: vi.fn(actual.rm), rename: vi.fn(actual.rename), open:vi.fn(actual.open), unlink:vi.fn(actual.unlink) };
});
const actual = await vi.importActual<typeof FsPromises>('node:fs/promises');
beforeEach(()=>{vi.mocked(rm).mockImplementation(actual.rm);vi.mocked(rename).mockImplementation(actual.rename);vi.mocked(open).mockImplementation(actual.open);vi.mocked(unlink).mockImplementation(actual.unlink);vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.mocked(rm).mockReset();vi.mocked(rm).mockImplementation(actual.rm);vi.mocked(rename).mockReset();vi.mocked(rename).mockImplementation(actual.rename);vi.mocked(open).mockReset();vi.mocked(open).mockImplementation(actual.open);vi.mocked(unlink).mockReset();vi.mocked(unlink).mockImplementation(actual.unlink);vi.unstubAllEnvs();vi.useRealTimers();await Promise.all(roots.splice(0).map(root=>actual.rm(root,{recursive:true,force:true})));});
const safetyName='personal-budget-20261226T130000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c13.tar.gz.enc';
const restoreOperationId='c0d3d5c1-c734-41aa-b098-0f76e3888c14';
async function publishSyntheticSafety(f:Awaited<ReturnType<typeof fixture>>,lease:unknown){
  const source=join(f.root,'fixture-source'),bundle=join(source,'personal-budget-backup');
  await writeFile(join(bundle,'actual-server-data','synthetic-volume'),'different current synthetic state',{mode:0o600});
  const manifestPath=join(bundle,'backup-manifest.json');
  const current=JSON.parse(await readFile(manifestPath,'utf8'));
  await writeFile(manifestPath,JSON.stringify({...current,createdAt:'2026-12-26T13:00:00.000Z'},null,2)+'\n',{mode:0o600});
  const tar=join(source,'current.tar.gz');
  await execute('tar',['-czf',tar,'-C',source,'personal-budget-backup']);
  const stage=await mkdtemp(join(f.backups,'.backup-stage-'));
  const encrypted=join(stage,safetyName),key=await readFile(f.keyFile);
  try{await encryptBackupFile(tar,encrypted,key);}finally{key.fill(0);}
  const digest=hash(await readFile(encrypted));
  await writeFile(encrypted+'.sha256',checksumSidecarContents(safetyName,digest),{mode:0o600});
  return publishDurableBackupPair(f.root,lease,{stageName:basename(stage),archiveName:safetyName,expectedDigest:digest});
}
describe.skipIf(process.platform!=='linux')('distinct durable synthetic full-restore journal',()=>{
  it('records only actual synthetic archive proof, source reauthentication and isolated installation witness',async()=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const journal=await createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation);
      expect(JSON.stringify(journal)).toBe('{}');
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toMatchObject({kind:'record',record:{kind:'restore-full',authority:'synthetic-fixture-only',phase:'intent',runtime:'not_started'}});
      await planSyntheticRestoreSafety(f.root,lease,journal,safetyName);
      const pair=await publishSyntheticSafety(f,lease);
      await recordSyntheticRestoreSafety(f.root,lease,journal,pair);
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'safety-verified',safety:{archiveName:safetyName},restoredData:'not_started'}});
      await reauthenticateSyntheticRestoreSource(f.root,lease,journal);
      await beginSyntheticRestoreInstallation(f.root,lease,journal);
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'installing',restoredData:'unknown'}});
      await recordSyntheticRestoreInstallation(f.root,lease,journal);
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'installed',restoredData:'synthetic_staged_verified',runtime:'not_started'}});
      expect(await readdir(join(f.hardened,'.full-restore-journal'))).toEqual(['00-intent.json','01-safety-archiving.json','02-safety-published.json','03-safety-verified.json','04-source-verified.json','05-installing.json','06-installed.json']);
      expect(await evidence(f)).toEqual(before);await noScratch(f);
      expect(await readFile(join(f.backups,safetyName))).not.toEqual(before[0]);
      await expect(recordSyntheticRestoreInstallation(f.root,lease,journal)).rejects.toThrow();
      await expect(createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation)).rejects.toThrow();
    });
  });
  it('durably records the linked safety pair before its first stage unlink and retains evidence on interruption',async()=>{
    const f=await fixture('installation');
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const journal=await createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation);
      await planSyntheticRestoreSafety(f.root,lease,journal,safetyName);
      const pair=await publishSyntheticSafety(f,lease);
      let observed:unknown;
      vi.mocked(unlink).mockImplementation(async path=>{
        if(String(path).endsWith('/'+safetyName)){
          observed=await inspectSyntheticRestoreJournal(f.root,lease);
          throw Error('synthetic stage retirement interrupted');
        }
        await actual.unlink(path);
      });
      await expect(recordSyntheticRestoreSafety(f.root,lease,journal,pair)).rejects.toThrow();
      expect(observed).toMatchObject({kind:'record',record:{phase:'safety-published',publication:{archiveName:safetyName,digest:pair.digest,sizeBytes:pair.sizeBytes}}});
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'uncertain',publication:{archiveName:safetyName,digest:pair.digest},safety:null}});
      expect((await readdir(f.backups)).some(name=>name.startsWith('.backup-stage-'))).toBe(true);
      expect(hash(await readFile(join(f.backups,safetyName)))).toBe(pair.digest);
      await expect(recordSyntheticRestoreSafety(f.root,lease,journal,pair)).rejects.toThrow();
    });
  });
  it('keeps both linked safety files and stage if the publication record is interrupted',async()=>{
    const f=await fixture('installation');
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const journal=await createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation);
      await planSyntheticRestoreSafety(f.root,lease,journal,safetyName);
      const pair=await publishSyntheticSafety(f,lease);
      let interrupted=false;
      vi.mocked(open).mockImplementation(async(path,flags,mode)=>{
        const file=await actual.open(path,flags,mode);
        if(String(path).endsWith('/02-safety-published.json')&&!interrupted){
          interrupted=true;
          await file.writeFile('partial publication');await file.sync();await file.close();
          throw Error('synthetic publication record interrupted');
        }
        return file;
      });
      await expect(recordSyntheticRestoreSafety(f.root,lease,journal,pair)).rejects.toThrow();
      expect(interrupted).toBe(true);
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toEqual({kind:'blocked'});
      const stage=(await readdir(f.backups)).find(name=>name.startsWith('.backup-stage-'));
      expect(stage).toBeDefined();
      expect(await readFile(join(f.backups,stage!,safetyName))).toEqual(await readFile(join(f.backups,safetyName)));
      expect(await readFile(join(f.backups,stage!,safetyName+'.sha256'))).toEqual(await readFile(join(f.backups,safetyName+'.sha256')));
      await expect(recordSyntheticRestoreSafety(f.root,lease,journal,pair)).rejects.toThrow();
    });
  });
  it('rejects forged pair and cannot proceed or replay after uncertain status',async()=>{
    const f=await fixture('installation');
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const journal=await createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation);
      await planSyntheticRestoreSafety(f.root,lease,journal,safetyName);
      await expect(recordSyntheticRestoreSafety(f.root,lease,journal,{archiveName:safetyName,digest:'a'.repeat(64)})).rejects.toThrow();
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'uncertain',restoredData:'not_started',safety:null}});
      await expect(reauthenticateSyntheticRestoreSource(f.root,lease,journal)).rejects.toThrow();
      await expect(planSyntheticRestoreSafety(f.root,lease,journal,safetyName)).rejects.toThrow();
    });
  });
  it('blocks source identity drift after real synthetic safety publication before installing',async()=>{
    const f=await fixture('installation');
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const journal=await createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation);
      await planSyntheticRestoreSafety(f.root,lease,journal,safetyName);
      const pair=await publishSyntheticSafety(f,lease);
      await recordSyntheticRestoreSafety(f.root,lease,journal,pair);
      await writeFile(f.archive,await readFile(f.archive));
      await expect(reauthenticateSyntheticRestoreSource(f.root,lease,journal)).rejects.toThrow();
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'uncertain',safety:{archiveName:safetyName},restoredData:'not_started'}});
      await expect(beginSyntheticRestoreInstallation(f.root,lease,journal)).rejects.toThrow();
      await noScratch(f);
    });
  });
  it('does not record installed if selected identity drifts during the final safety archive recheck',async()=>{
    const f=await fixture('installation');
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const journal=await createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation);
      await planSyntheticRestoreSafety(f.root,lease,journal,safetyName);
      const pair=await publishSyntheticSafety(f,lease);
      await recordSyntheticRestoreSafety(f.root,lease,journal,pair);
      await reauthenticateSyntheticRestoreSource(f.root,lease,journal);
      await beginSyntheticRestoreInstallation(f.root,lease,journal);
      let stagingDone=false,changed=false;
      vi.mocked(rename).mockImplementation(async(source,target)=>{
        await actual.rename(source,target);
        if(String(target).endsWith('/installed-app/budgets'))stagingDone=true;
      });
      vi.mocked(open).mockImplementation(async(path,flags,mode)=>{
        if(stagingDone&&!changed&&String(path).endsWith('/'+safetyName)){
          changed=true;await writeFile(f.archive,await readFile(f.archive));
        }
        return actual.open(path,flags,mode);
      });
      await expect(recordSyntheticRestoreInstallation(f.root,lease,journal)).rejects.toThrow();
      expect(changed).toBe(true);
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'uncertain',restoredData:'unknown',safety:{archiveName:safetyName}}});
      await noScratch(f);
    });
  });
  it('does not record installed if safety identity drifts during the final selected archive recheck',async()=>{
    const f=await fixture('installation');
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const journal=await createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation);
      await planSyntheticRestoreSafety(f.root,lease,journal,safetyName);
      const pair=await publishSyntheticSafety(f,lease);
      await recordSyntheticRestoreSafety(f.root,lease,journal,pair);
      await reauthenticateSyntheticRestoreSource(f.root,lease,journal);
      await beginSyntheticRestoreInstallation(f.root,lease,journal);
      let stagingDone=false,changed=false;
      vi.mocked(rename).mockImplementation(async(source,target)=>{
        await actual.rename(source,target);
        if(String(target).endsWith('/installed-app/budgets'))stagingDone=true;
      });
      vi.mocked(open).mockImplementation(async(path,flags,mode)=>{
        if(stagingDone&&!changed&&String(path).endsWith('/'+archiveName)){
          const safety=join(f.backups,safetyName);
          changed=true;await writeFile(safety,await readFile(safety));
        }
        return actual.open(path,flags,mode);
      });
      await expect(recordSyntheticRestoreInstallation(f.root,lease,journal)).rejects.toThrow();
      expect(changed).toBe(true);
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'uncertain',restoredData:'unknown',safety:{archiveName:safetyName}}});
      await noScratch(f);
    });
  });
  it('does not open a restore journal over an unknown backup stage',async()=>{
    const f=await fixture(),foreign=await mkdtemp(join(f.backups,'.backup-stage-'));
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      await expect(createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation)).rejects.toThrow();
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toEqual({kind:'absent'});
      expect(await readdir(foreign)).toEqual([]);
    });
  });
  it('retains the actual partial exclusive record after an injected write interruption',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const journal=await createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation);
      const dir=join(f.hardened,'.full-restore-journal'),intent=await readFile(join(dir,'00-intent.json'));
      let interrupted=false;
      vi.mocked(open).mockImplementation(async(path,flags,mode)=>{
        const file=await actual.open(path,flags,mode);
        if(String(path).endsWith('/01-safety-archiving.json')&&!interrupted){
          interrupted=true;
          await file.writeFile('partial synthetic record');await file.sync();await file.close();
          throw Error('synthetic write interrupted');
        }
        return file;
      });
      await expect(planSyntheticRestoreSafety(f.root,lease,journal,safetyName)).rejects.toThrow();
      expect(interrupted).toBe(true);
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toEqual({kind:'blocked'});
      await expect(planSyntheticRestoreSafety(f.root,lease,journal,safetyName)).rejects.toThrow();
      expect(await readFile(join(dir,'00-intent.json'))).toEqual(intent);
      expect(await readFile(join(dir,'01-safety-archiving.json'),'utf8')).toBe('partial synthetic record');
      expect((await readdir(dir)).sort()).toEqual(['00-intent.json','01-safety-archiving.json']);
    });
  });
  it('does not resume an otherwise valid journal under a later lease',async()=>{
    const f=await fixture();let journal:unknown;
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      journal=await createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation);
    });
    const dir=join(f.hardened,'.full-restore-journal'),intent=await readFile(join(dir,'00-intent.json'));
    await expect(withActualRuntimeLockLease(f.root,async lease=>{
      await planSyntheticRestoreSafety(f.root,lease,journal,safetyName);
    })).rejects.toThrow(/unconfirmed full restore/i);
    expect(await readdir(dir)).toEqual(['00-intent.json']);
    expect(await readFile(join(dir,'00-intent.json'))).toEqual(intent);
  });
  it('preserves partial/unknown journal and refuses a fresh writer or forged handle',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
      const journal=await createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation);
      const dir=join(f.hardened,'.full-restore-journal');
      await expect(markSyntheticRestoreUncertain(f.root,lease,{})).rejects.toThrow();
      await writeFile(join(dir,'unknown.tmp'),'partial',{flag:'wx',mode:0o600});
      expect(await inspectSyntheticRestoreJournal(f.root,lease)).toEqual({kind:'blocked'});
      await expect(planSyntheticRestoreSafety(f.root,lease,journal,safetyName)).rejects.toThrow();
      await expect(createSyntheticFullRestoreJournal(f.root,lease,restoreOperationId,selected.confirmation)).rejects.toThrow();
      expect((await readdir(dir)).sort()).toEqual(['00-intent.json','unknown.tmp']);
    });
  });
});
