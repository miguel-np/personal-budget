import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { publishDurableBackupPair } from '../../../scripts/backup-durable-publication.js';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import { advanceMaintenanceJournal, createMaintenanceJournal, createApprovedMaintenanceJournal, inspectMaintenanceJournal, type MaintenanceJournalHandle } from '../../../scripts/maintenance-journal.js';
import { readCompletedSnapshotForProof,archiveCompletedForProof,retireCompletedForProof,verifyRetiredHistory,inspectRetiredMaintenanceClear,readApprovedCompletedSnapshot,observeRetiredMaintenanceArchiveReferences } from '../../../scripts/maintenance-journal-history.js';
import { authorizeSyntheticRotation, executeSyntheticRotation } from '../../../scripts/maintenance-rotation-proof.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, open: vi.fn(actual.open), mkdir: vi.fn(actual.mkdir), unlink: vi.fn(actual.unlink) };
});
const actual = await vi.importActual<typeof FsPromises>('node:fs/promises');

const intent = {operationId:'c0d3d5c1-c734-41aa-b098-0f76e3888c01',bootId:'bc5a01d0-77ec-49d5-8223-a35624e19b3b',
  contextHash:'a'.repeat(64),imageId:'sha256:'+'b'.repeat(64),platform:'linux/amd64'};
const nextBoot='c0d3d5c1-c734-41aa-b098-0f76e3888c02';
const intent2={...intent,operationId:'c0d3d5c1-c734-41aa-b098-0f76e3888c04',bootId:nextBoot};
const boot3='c0d3d5c1-c734-41aa-b098-0f76e3888c05';
const archiveName='personal-budget-20261226T120000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c03.tar.gz.enc';
const archiveName2='personal-budget-20261226T120100Z-c0d3d5c1-c734-41aa-b098-0f76e3888c06.tar.gz.enc';
const synthetic='synthetic ciphertext only';
const digest=createHash('sha256').update(synthetic).digest('hex');
const manifestHash='d'.repeat(64);
const syntheticKey=Buffer.alloc(32,7);
const roots:string[]=[];
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'pb-maintenance-rotation-'));roots.push(root);
  const hardened=join(root,'.local','hardened'),backups=join(hardened,'backups'),journal=join(hardened,'.maintenance-journal'),history=join(hardened,'.maintenance-history');
  await mkdir(backups,{recursive:true,mode:0o700});
  await writeFile(join(hardened,'.maintenance-rotation-fixture'),'personal-budget-synthetic-rotation-v1\n',{mode:0o600});
  await writeFile(join(hardened,'backup-key.bin'),syntheticKey,{mode:0o600});
  return {root,hardened,backups,journal,history};
}
type Fixture=Awaited<ReturnType<typeof fixture>>;
async function complete(f:Fixture,lease:unknown,journal:MaintenanceJournalHandle,name=archiveName,resultBootId=nextBoot){
  const stage=await mkdtemp(join(f.backups,'.backup-stage-'));
  const staged=join(stage,name);
  await writeFile(staged,synthetic,{mode:0o600});
  await writeFile(staged+'.sha256',checksumSidecarContents(name,digest),{mode:0o600});
  await advanceMaintenanceJournal(f.root,lease,journal,{kind:'plan-archive',archiveName:name});
  await advanceMaintenanceJournal(f.root,lease,journal,{kind:'prepare-archive',digest,manifestHash});
  const pair=await publishDurableBackupPair(f.root,lease,{stageName:basename(stage),archiveName:name,expectedDigest:digest});
  await advanceMaintenanceJournal(f.root,lease,journal,{kind:'record-publication',pair});
  // Known synthetic staging links only, after recorded publication. This is
  // fixture setup, not an actual backup stage cleanup implementation.
  await actual.unlink(staged);await actual.unlink(staged+'.sha256');await actual.rmdir(stage);
  await advanceMaintenanceJournal(f.root,lease,journal,{kind:'begin-restart'});
  await advanceMaintenanceJournal(f.root,lease,journal,{kind:'complete',imageId:intent.imageId,platform:intent.platform,contextHash:intent.contextHash,resultBootId});
}
async function completedFixture(){
  const f=await fixture();
  await withActualRuntimeLockLease(f.root,async lease=>complete(f,lease,await createMaintenanceJournal(f.root,lease,intent)));
  return f;
}
type ArchiveExpected={operationId:string;archiveName:string;digest:string;manifestHash:string;imageId:string;platform:string};
type OwnerExpected={bootId:string;contextHash:string;imageId:string;platform:string};
function providers(){
  return {
    verifyCanonicalArchive:vi.fn(async (expected:ArchiveExpected)=>({kind:'synthetic-canonical-authenticated' as const,...expected})),
    verifyCurrentOwner:vi.fn(async (expected:OwnerExpected)=>({kind:'synthetic-current-ready' as const,...expected})),
  };
}
async function readStages(dir:string){
  const names=(await readdir(dir)).filter(name=>/^0[0-5]-.*\.json$/u.test(name)).sort();
  return Promise.all(names.map(async name=>[name,await readFile(join(dir,name),'utf8')]));
}
async function absent(path:string){await expect(lstat(path)).rejects.toMatchObject({code:'ENOENT'});}
beforeEach(()=>{
  vi.mocked(open).mockImplementation(actual.open);
  vi.mocked(mkdir).mockImplementation(actual.mkdir);
  vi.mocked(unlink).mockImplementation(actual.unlink);
});
afterEach(async()=>{
  vi.mocked(open).mockReset();vi.mocked(mkdir).mockReset();vi.mocked(unlink).mockReset();
  vi.mocked(open).mockImplementation(actual.open);vi.mocked(mkdir).mockImplementation(actual.mkdir);vi.mocked(unlink).mockImplementation(actual.unlink);
  await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));
});

describe.skipIf(process.platform!=='linux')('explicit synthetic completed journal rotation proof',()=>{
  it('verifies a retired history against the same opaque snapshot and admits only positively empty active state',async()=>{
    const f=await completedFixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(readApprovedCompletedSnapshot(f.root,lease,intent.bootId,{})).rejects.toThrow();
      const snapshot=await readCompletedSnapshotForProof(f.root,lease);
      expect(await inspectRetiredMaintenanceClear(f.root,lease)).toEqual({kind:'blocked'});
      const archived=await archiveCompletedForProof(f.root,lease,snapshot,[]);
      const retired=await retireCompletedForProof(f.root,lease,archived);
      await verifyRetiredHistory(f.root,lease,retired,snapshot);
      await expect(createApprovedMaintenanceJournal(f.root,lease,intent.bootId,intent2)).rejects.toThrow();
      await expect(verifyRetiredHistory(f.root,lease,{...retired},snapshot)).rejects.toThrow();
      expect(await inspectRetiredMaintenanceClear(f.root,lease)).toEqual({kind:'clear',history:[{operationId:intent.operationId,chainDigest:snapshot.chainDigest}]});
      await mkdir(join(f.root,'.local','hardened','.full-restore-journal'),{mode:0o700});
      expect(await inspectRetiredMaintenanceClear(f.root,lease)).toEqual({kind:'blocked'});
      await rm(join(f.root,'.local','hardened','.full-restore-journal'),{recursive:true});
      await writeFile(join(f.history,intent.operationId,'retired.json'),'tampered',{mode:0o600});
      await expect(verifyRetiredHistory(f.root,lease,retired,snapshot)).rejects.toThrow();
      expect(await inspectRetiredMaintenanceClear(f.root,lease)).toEqual({kind:'blocked'});
    });
  });
  it('observes only fully retired canonical archive references, never pending active journals',async()=>{
    const f=await completedFixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      expect(await observeRetiredMaintenanceArchiveReferences(f.root,lease)).toEqual({kind:'blocked'});
      const snapshot=await readCompletedSnapshotForProof(f.root,lease);
      const archived=await archiveCompletedForProof(f.root,lease,snapshot,[]);
      await retireCompletedForProof(f.root,lease,archived);
      const expected={kind:'observed',references:[{operationId:intent.operationId,chainDigest:snapshot.chainDigest,
        archiveName,digest,manifestHash,imageId:intent.imageId,platform:intent.platform}]};
      expect(await observeRetiredMaintenanceArchiveReferences(f.root,lease)).toEqual(expected);
      // A reference remains protected even if its ciphertext is absent; the
      // journal witness is not a usable-archive authentication or deletion permit.
      await actual.unlink(join(f.backups,archiveName));
      expect(await observeRetiredMaintenanceArchiveReferences(f.root,lease)).toEqual(expected);
      await writeFile(join(f.history,intent.operationId,'retired.json'),'tampered',{mode:0o600});
      expect(await observeRetiredMaintenanceArchiveReferences(f.root,lease)).toEqual({kind:'blocked'});
    });
    expect(await observeRetiredMaintenanceArchiveReferences(f.root,{})).toEqual({kind:'blocked'});
  });
  it('distinguishes positively absent C1 history from unknown or staged names',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      expect(await observeRetiredMaintenanceArchiveReferences(f.root,lease)).toEqual({kind:'observed',references:[]});
      for (const name of ['.maintenance-history-unknown','.full-restore-journal','.full-restore-preserved-unresolved','.backup-work-unresolved']) {
        const path=join(f.hardened,name);await mkdir(path,{mode:0o700});
        expect(await observeRetiredMaintenanceArchiveReferences(f.root,lease)).toEqual({kind:'blocked'});
        await actual.rmdir(path);
      }
    });
  });
  it('archives every immutable prior record, retires only own active marker and creates a new intent within the same fresh lock',async()=>{
    const f=await completedFixture(), prior=await readStages(f.journal), p=providers();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const proof=await authorizeSyntheticRotation(f.root,lease,intent2,p);
      const next=await executeSyntheticRotation(f.root,lease,proof);
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'intent',operationId:intent2.operationId,bootId:nextBoot}});
      await expect(executeSyntheticRotation(f.root,lease,proof)).rejects.toThrow();
      const archived=join(f.history,intent.operationId);
      expect(await readStages(archived)).toEqual(prior);
      expect((await readdir(archived)).sort()).toEqual([...prior.map(([name])=>name),'sealed.json','retired.json'].sort());
      expect(await readFile(join(f.backups,archiveName),'utf8')).toBe(synthetic);
      expect(await readFile(join(f.hardened,'backup-key.bin'))).toEqual(syntheticKey);
      expect(p.verifyCanonicalArchive).toHaveBeenCalled();expect(p.verifyCurrentOwner).toHaveBeenCalled();
      await complete(f,lease,next,archiveName2,boot3);
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(authorizeSyntheticRotation(f.root,lease,{...intent,bootId:boot3},providers())).rejects.toThrow();
    });
    expect(await readStages(join(f.history,intent.operationId))).toEqual(prior);
    expect(await readFile(join(f.backups,archiveName2),'utf8')).toBe(synthetic);
  });

  it.each(['missing-key','archive-bytes','sidecar','context','old-boot','image','fixture-marker','proof'] as const)('rejects %s before history or active retirement',async kind=>{
    const f=await completedFixture(), prior=await readStages(f.journal), p=providers();
    let candidate=intent2;
    if(kind==='missing-key')await actual.unlink(join(f.hardened,'backup-key.bin'));
    if(kind==='archive-bytes')await writeFile(join(f.backups,archiveName),'tampered synthetic');
    if(kind==='sidecar')await writeFile(join(f.backups,archiveName+'.sha256'),'bad checksum');
    if(kind==='context')candidate={...candidate,contextHash:'e'.repeat(64)};
    if(kind==='old-boot')candidate={...candidate,bootId:intent.bootId};
    if(kind==='image')candidate={...candidate,imageId:'sha256:'+'e'.repeat(64)};
    if(kind==='fixture-marker')await actual.unlink(join(f.hardened,'.maintenance-rotation-fixture'));
    if(kind==='proof')p.verifyCanonicalArchive.mockImplementationOnce(async expected=>({kind:'synthetic-canonical-authenticated',...expected,manifestHash:'e'.repeat(64)}));
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(authorizeSyntheticRotation(f.root,lease,candidate,p)).rejects.toThrow();
    });
    expect(await readStages(f.journal)).toEqual(prior);
    await absent(f.history);
  });

  it('does not rotate within the original writing lease or accept structural/copied/stale proof capabilities',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      await complete(f,lease,await createMaintenanceJournal(f.root,lease,intent));
      await expect(authorizeSyntheticRotation(f.root,lease,intent2,providers())).rejects.toThrow();
    });
    let expired:unknown;
    await withActualRuntimeLockLease(f.root,async lease=>{
      const proof=await authorizeSyntheticRotation(f.root,lease,intent2,providers());expired=proof;
      await expect(executeSyntheticRotation(f.root,lease,{...proof})).rejects.toThrow();
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(executeSyntheticRotation(f.root,lease,expired)).rejects.toThrow();
    });
    await absent(f.history);
  });

  it('rechecks the actual archive and current owner after authorization before making history',async()=>{
    const f=await completedFixture(), prior=await readStages(f.journal), p=providers();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const proof=await authorizeSyntheticRotation(f.root,lease,intent2,p);
      await writeFile(join(f.backups,archiveName),'changed after proof');
      await expect(executeSyntheticRotation(f.root,lease,proof)).rejects.toThrow();
      await expect(executeSyntheticRotation(f.root,lease,proof)).rejects.toThrow();
    });
    expect(await readStages(f.journal)).toEqual(prior);
    await absent(f.history);
  });

  it.each([1, 3, 4])('rejects file drift inside injected proof callback %i before trusting its result',async call=>{
    const f=await completedFixture(), prior=await readStages(f.journal), p=providers();
    let seen=0;
    p.verifyCurrentOwner.mockImplementation(async expected=>{
      if(++seen===call)await writeFile(join(f.backups,archiveName),'changed within synthetic proof');
      return {kind:'synthetic-current-ready',...expected};
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      if(call===1){
        await expect(authorizeSyntheticRotation(f.root,lease,intent2,p)).rejects.toThrow();
      }else{
        const proof=await authorizeSyntheticRotation(f.root,lease,intent2,p);
        await expect(executeSyntheticRotation(f.root,lease,proof)).rejects.toThrow();
      }
    });
    if(call===1){await absent(f.history);expect(await readStages(f.journal)).toEqual(prior);}
    else if(call===3){expect(await readStages(f.journal)).toEqual(prior);await absent(join(f.history,intent.operationId,'retired.json'));}
    else{await absent(f.journal);expect(await readStages(join(f.history,intent.operationId))).toEqual(prior);}
    expect(await readFile(join(f.backups,archiveName),'utf8')).toBe('changed within synthetic proof');
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(createMaintenanceJournal(f.root,lease,intent2)).rejects.toThrow();
    });
  });

  it.each(['pending','partial-history','symlink-history','bounded-history'] as const)('blocks %s without pruning, reattempt or source deletion',async kind=>{
    const f=kind==='pending'?await fixture():await completedFixture();
    if(kind==='pending')await withActualRuntimeLockLease(f.root,lease=>createMaintenanceJournal(f.root,lease,intent));
    if(kind==='partial-history'){await mkdir(join(f.history,intent.operationId),{recursive:true,mode:0o700});}
    if(kind==='symlink-history'){const foreign=join(f.hardened,'foreign');await mkdir(foreign,{mode:0o700});await symlink(foreign,f.history);}
    if(kind==='bounded-history'){
      await mkdir(f.history,{mode:0o700});
      for(let index=0;index<129;index++)await mkdir(join(f.history,'c0d3d5c1-c734-41aa-b098-'+String(index).padStart(12,'0')),{mode:0o700});
    }
    const before=await readStages(f.journal);
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(authorizeSyntheticRotation(f.root,lease,intent2,providers())).rejects.toThrow();
    });
    expect(await readStages(f.journal)).toEqual(before);
    if(kind==='bounded-history')expect(await readdir(f.history)).toHaveLength(129);
  });

  it('partial history copy failure leaves original complete journal intact and blocks new creation',async()=>{
    const f=await completedFixture(), prior=await readStages(f.journal);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const proof=await authorizeSyntheticRotation(f.root,lease,intent2,providers());
      vi.mocked(open).mockImplementation(async(...args)=>{
        const h=await actual.open(...args);
        if(String(args[0]).endsWith('01-archiving.json')&&typeof args[1]==='number'&&(args[1]&constants.O_CREAT)!==0){
          vi.spyOn(h,'sync').mockRejectedValueOnce(new Error('synthetic history file sync failure'));
        }
        return h;
      });
      await expect(executeSyntheticRotation(f.root,lease,proof)).rejects.toThrow();
    });
    expect(await readStages(f.journal)).toEqual(prior);
    expect(await readdir(f.history)).toEqual([intent.operationId]);
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(authorizeSyntheticRotation(f.root,lease,intent2,providers())).rejects.toThrow();
    });
  });

  it('a retirement failure leaves full immutable history and partial active chain, never resumes or deletes archive',async()=>{
    const f=await completedFixture(),prior=await readStages(f.journal);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const proof=await authorizeSyntheticRotation(f.root,lease,intent2,providers());
      vi.mocked(unlink).mockImplementation(async path=>{
        if(String(path).endsWith('01-archiving.json'))throw new Error('synthetic retirement failure');
        return actual.unlink(path);
      });
      await expect(executeSyntheticRotation(f.root,lease,proof)).rejects.toThrow();
    });
    expect(await readStages(join(f.history,intent.operationId))).toEqual(prior);
    await absent(join(f.history,intent.operationId,'retired.json'));
    expect(await readdir(f.journal)).not.toContain('00-intent.json');
    await withActualRuntimeLockLease(f.root,async lease=>{
      expect(await inspectMaintenanceJournal(f.root,lease)).toEqual({kind:'blocked'});
      await expect(createMaintenanceJournal(f.root,lease,intent2)).rejects.toThrow();
    });
    expect(await readFile(join(f.backups,archiveName),'utf8')).toBe(synthetic);
  });

  it('durable sealed history without retirement marker blocks even if the active directory is absent',async()=>{
    const f=await completedFixture(),prior=await readStages(f.journal);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const proof=await authorizeSyntheticRotation(f.root,lease,intent2,providers());
      vi.mocked(open).mockImplementation(async(...args)=>{
        if(String(args[0]).endsWith('retired.json'))throw new Error('synthetic interrupted retirement marker');
        return actual.open(...args);
      });
      await expect(executeSyntheticRotation(f.root,lease,proof)).rejects.toThrow();
    });
    vi.mocked(open).mockImplementation(actual.open);
    await absent(f.journal);
    expect(await readStages(join(f.history,intent.operationId))).toEqual(prior);
    await absent(join(f.history,intent.operationId,'retired.json'));
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(createMaintenanceJournal(f.root,lease,intent2)).rejects.toThrow();
    });
  });

  it('if new intent creation fails after durable retirement, history and archive remain and a direct create cannot bypass proof',async()=>{
    const f=await completedFixture(),prior=await readStages(f.journal);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const proof=await authorizeSyntheticRotation(f.root,lease,intent2,providers());
      vi.mocked(mkdir).mockImplementation(async(path,options)=>{
        if(String(path).endsWith('/.maintenance-journal'))throw new Error('synthetic next intent mkdir failure');
        return actual.mkdir(path,options);
      });
      await expect(executeSyntheticRotation(f.root,lease,proof)).rejects.toThrow();
    });
    vi.mocked(mkdir).mockImplementation(actual.mkdir);
    await absent(f.journal);
    expect(await readStages(join(f.history,intent.operationId))).toEqual(prior);
    expect(await readFile(join(f.history,intent.operationId,'retired.json'),'utf8')).toContain(intent.operationId);
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(createMaintenanceJournal(f.root,lease,intent2)).rejects.toThrow();
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
    });
    expect(await readFile(join(f.backups,archiveName),'utf8')).toBe(synthetic);
  });
});

it.skipIf(process.platform==='linux')('rotation proof unavailable on unsupported platforms',async()=>{
  await expect(authorizeSyntheticRotation('.',{},intent2,providers())).rejects.toThrow();
});
