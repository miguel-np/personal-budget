import { createHash } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { publishDurableBackupPair } from '../../../scripts/backup-durable-publication.js';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import { advanceMaintenanceJournal, createMaintenanceJournal, inspectMaintenanceJournal } from '../../../scripts/maintenance-journal.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, open: vi.fn(actual.open), link: vi.fn(actual.link), unlink: vi.fn(actual.unlink) };
});
const actual = await vi.importActual<typeof FsPromises>('node:fs/promises');
const intent = {
  operationId: 'c0d3d5c1-c734-41aa-b098-0f76e3888c01',
  bootId: 'bc5a01d0-77ec-49d5-8223-a35624e19b3b',
  contextHash: 'a'.repeat(64), imageId: 'sha256:' + 'b'.repeat(64), platform: 'linux/amd64',
};
const newBootId = 'c0d3d5c1-c734-41aa-b098-0f76e3888c02';
const archiveName = 'personal-budget-20261226T120000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c03.tar.gz.enc';
const synthetic = 'synthetic ciphertext only';
const digest = createHash('sha256').update(synthetic).digest('hex');
const manifestHash = 'd'.repeat(64);
const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pb-maintenance-journal-'));
  roots.push(root);
  const hardened = join(root, '.local', 'hardened');
  const backups = join(hardened, 'backups');
  await mkdir(backups, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(backups, '.backup-stage-'));
  const staged = join(stage, archiveName), target = join(backups, archiveName);
  await writeFile(staged, synthetic, { mode: 0o600 });
  await writeFile(staged + '.sha256', checksumSidecarContents(archiveName, digest), { mode: 0o600 });
  return { root, hardened, journal: join(hardened, '.maintenance-journal'), stage, staged, target };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const syncEvents: string[] = [];
function observeSync(f: Fixture, fault?: (label: string, count: number) => void | Promise<void>) {
  const counts = new Map<string, number>();
  vi.mocked(open).mockImplementation(async (...args) => {
    const handle = await actual.open(...args);
    const path = String(args[0]);
    const label = path === f.hardened || path.endsWith('/hardened') ? 'hardened' :
      path.endsWith('/.maintenance-journal') ? 'journal' : /\.stage-\d\d\.tmp$/u.test(path) ? 'record' : null;
    if (label) {
      const sync = handle.sync.bind(handle);
      vi.spyOn(handle, 'sync').mockImplementation(async () => {
        syncEvents.push(label);
        const count = (counts.get(label) ?? 0) + 1; counts.set(label, count);
        await fault?.(label, count); await sync();
      });
    }
    return handle;
  });
}
beforeEach(() => {
  syncEvents.length = 0;
  vi.mocked(open).mockImplementation(actual.open);
  vi.mocked(link).mockImplementation(actual.link);
  vi.mocked(unlink).mockImplementation(actual.unlink);
});
afterEach(async () => {
  vi.mocked(open).mockReset(); vi.mocked(link).mockReset(); vi.mocked(unlink).mockReset();
  vi.mocked(open).mockImplementation(actual.open); vi.mocked(link).mockImplementation(actual.link); vi.mocked(unlink).mockImplementation(actual.unlink);
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
const planned = { kind: 'plan-archive', archiveName };
const prepared = { kind: 'prepare-archive', digest, manifestHash };
const completion = { kind: 'complete', imageId:intent.imageId, platform:intent.platform, contextHash:intent.contextHash, resultBootId:newBootId };
async function actualPair(f: Fixture, lease: unknown) {
  return publishDurableBackupPair(f.root, lease, { stageName: basename(f.stage), archiveName, expectedDigest: digest });
}
async function status(f: Fixture) {
  return withActualRuntimeLockLease(f.root, lease => inspectMaintenanceJournal(f.root, lease));
}

describe.skipIf(process.platform !== 'linux')('bounded private maintenance journal', () => {
  it('durably records the contiguous phase chain with real same-lease publication, never overwriting an earlier stage', async () => {
    const f = await fixture();
    observeSync(f);
    let expired: unknown;
    await withActualRuntimeLockLease(f.root, async lease => {
      expect(await inspectMaintenanceJournal(f.root, lease)).toEqual({ kind: 'absent' });
      const journal = await createMaintenanceJournal(f.root, lease, intent);
      expired = journal;
      expect(syncEvents[0]).toBe('hardened');
      const initialPath=join(f.journal,'00-intent.json');
      const initial=await readFile(initialPath,'utf8'), initialInfo=await lstat(initialPath);
      expect(JSON.parse(initial)).toMatchObject({operationId:intent.operationId,phase:'intent',archiveStatus:'not-started',runtimeStatus:'unknown'});
      await advanceMaintenanceJournal(f.root,lease,journal,planned);
      await advanceMaintenanceJournal(f.root,lease,journal,prepared);
      const pair=await actualPair(f,lease);
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'record-publication',pair});
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'published',archiveStatus:'verified',runtimeStatus:'unknown',archive:{name:archiveName,digest,manifestHash}}});
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'begin-restart'});
      await advanceMaintenanceJournal(f.root,lease,journal,completion);
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'complete',runtimeStatus:'ready-under-lock',archiveStatus:'verified',resultBootId:newBootId}});
      expect(await readFile(initialPath,'utf8')).toBe(initial);
      expect((await lstat(initialPath)).ino).toBe(initialInfo.ino);
      expect((await readdir(f.journal)).sort()).toEqual(['00-intent.json','01-archiving.json','02-prepared.json','03-published.json','04-restarting.json','05-complete.json']);
      for(const name of await readdir(f.journal)){
        const stat=await lstat(join(f.journal,name));expect(stat.mode&0o777).toBe(0o600);expect(stat.nlink).toBe(1);
      }
      expect(await readFile(f.target,'utf8')).toBe(synthetic);
      await expect(createMaintenanceJournal(f.root,lease,{...intent,operationId:newBootId})).rejects.toThrow();
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'complete'}});
      await expect(advanceMaintenanceJournal(f.root,lease,expired,{kind:'uncertain'})).rejects.toThrow();
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
    });
  });

  it('preserves verified publication in a terminal uncertain record and never resumes it', async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      await advanceMaintenanceJournal(f.root,lease,journal,planned);
      await advanceMaintenanceJournal(f.root,lease,journal,prepared);
      const pair=await actualPair(f,lease);
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'record-publication',pair});
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'begin-restart'});
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'uncertain'});
      await expect(advanceMaintenanceJournal(f.root,lease,journal,completion)).rejects.toThrow();
    });
    expect(await status(f)).toMatchObject({kind:'record',record:{phase:'uncertain',archiveStatus:'verified',runtimeStatus:'unknown',archive:{name:archiveName,digest,manifestHash}}});
    expect(await readFile(f.target,'utf8')).toBe(synthetic);
  });

  it('records an early terminal uncertainty without inventing a verified archive',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      await advanceMaintenanceJournal(f.root,lease,journal,planned);
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'uncertain'});
      await expect(advanceMaintenanceJournal(f.root,lease,journal,prepared)).rejects.toThrow();
    });
    expect(await status(f)).toMatchObject({kind:'record',record:{phase:'uncertain',archiveStatus:'unknown',runtimeStatus:'unknown',archive:{name:archiveName,digest:null,manifestHash:null}}});
    await expect(lstat(f.target)).rejects.toMatchObject({code:'ENOENT'});
  });

  it('after durable pair but before journal publication, a subsequent lease only inspects unknown and cannot replay',async()=>{
    const f=await fixture();
    let escaped:unknown, pair:unknown;
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);escaped=journal;
      await advanceMaintenanceJournal(f.root,lease,journal,planned);
      await advanceMaintenanceJournal(f.root,lease,journal,prepared);
      pair=await actualPair(f,lease);
      // Synthetic interruption before durable publication is recorded.
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'prepared',archiveStatus:'unknown',archive:{name:archiveName,digest,manifestHash}}});
      await expect(advanceMaintenanceJournal(f.root,lease,escaped,{kind:'record-publication',pair})).rejects.toThrow();
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
    });
    expect(await readFile(f.target,'utf8')).toBe(synthetic);
    expect(await readFile(f.staged,'utf8')).toBe(synthetic);
  });

  it('rejects fake, foreign and stale journal tokens; only one concurrent transition is admitted', async()=>{
    const f=await fixture(),other=await fixture();
    let expired:unknown;
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent); expired=journal;
      await expect(advanceMaintenanceJournal(f.root,lease,{},planned)).rejects.toThrow();
      await withActualRuntimeLockLease(other.root,async otherLease=>{
        await expect(advanceMaintenanceJournal(other.root,otherLease,journal,planned)).rejects.toThrow();
      });
      const outcomes=await Promise.allSettled([advanceMaintenanceJournal(f.root,lease,journal,planned),advanceMaintenanceJournal(f.root,lease,journal,planned)]);
      expect(outcomes.map(result=>result.status).sort()).toEqual(['fulfilled','rejected']);
      expect((await readdir(f.journal)).sort()).toEqual(['00-intent.json','01-archiving.json']);
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(advanceMaintenanceJournal(f.root,lease,expired,prepared)).rejects.toThrow();
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
    });
  });

  it('a structural pair is not verified publication and a poisoned token cannot retry even with real proof', async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      await advanceMaintenanceJournal(f.root,lease,journal,planned);
      await advanceMaintenanceJournal(f.root,lease,journal,prepared);
      const pair=await actualPair(f,lease);
      await expect(advanceMaintenanceJournal(f.root,lease,journal,{kind:'record-publication',pair:{...pair}})).rejects.toThrow();
      await expect(advanceMaintenanceJournal(f.root,lease,journal,{kind:'record-publication',pair})).rejects.toThrow();
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'prepared',archiveStatus:'unknown'}});
    });
    expect(await readFile(f.target,'utf8')).toBe(synthetic);
  });

  it('a real durable pair cannot replace the expected prepared digest',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      await advanceMaintenanceJournal(f.root,lease,journal,planned);
      await advanceMaintenanceJournal(f.root,lease,journal,{...prepared,digest:'e'.repeat(64)});
      const pair=await actualPair(f,lease);
      await expect(advanceMaintenanceJournal(f.root,lease,journal,{kind:'record-publication',pair})).rejects.toThrow();
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'prepared',archiveStatus:'unknown',archive:{digest:'e'.repeat(64)}}});
    });
    expect(await readFile(f.target,'utf8')).toBe(synthetic);
  });

  it('rejects runtime/context drift and cannot mark an incorrect completion available',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      await advanceMaintenanceJournal(f.root,lease,journal,planned);
      await advanceMaintenanceJournal(f.root,lease,journal,prepared);
      const pair=await actualPair(f,lease);
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'record-publication',pair});
      await advanceMaintenanceJournal(f.root,lease,journal,{kind:'begin-restart'});
      await expect(advanceMaintenanceJournal(f.root,lease,journal,{...completion,contextHash:'e'.repeat(64)})).rejects.toThrow();
      await expect(advanceMaintenanceJournal(f.root,lease,journal,completion)).rejects.toThrow();
    });
    expect(await status(f)).toMatchObject({kind:'record',record:{phase:'restarting',archiveStatus:'verified',runtimeStatus:'unknown'}});
  });

  it('rejects extra credentials or paths and a noncanonical archive plan, without creating or replacing evidence',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(createMaintenanceJournal(f.root,lease,{...intent,password:'synthetic-secret'})).rejects.toThrow();
      expect(await inspectMaintenanceJournal(f.root,lease)).toEqual({kind:'absent'});
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      await expect(advanceMaintenanceJournal(f.root,lease,journal,{kind:'plan-archive',archiveName:'../outside'})).rejects.toThrow();
      expect((await readdir(f.journal)).sort()).toEqual(['00-intent.json']);
      expect(await readFile(join(f.journal,'00-intent.json'),'utf8')).not.toContain('synthetic-secret');
    });
  });

  it.each([
    ['empty directory',async(f:Fixture)=>{await rm(join(f.journal,'00-intent.json'));}],
    ['unknown leftover temp',async(f:Fixture)=>{await writeFile(join(f.journal,'.stage-01.tmp'),'partial',{mode:0o600});}],
    ['unknown file',async(f:Fixture)=>{await writeFile(join(f.journal,'unexpected'),'foreign',{mode:0o600});}],
    ['oversized record',async(f:Fixture)=>{await writeFile(join(f.journal,'00-intent.json'),'x'.repeat(5000));}],
    ['malformed record',async(f:Fixture)=>{await writeFile(join(f.journal,'00-intent.json'),'{partial');}],
    ['nonprivate record',async(f:Fixture)=>{await chmod(join(f.journal,'00-intent.json'),0o644);}],
    ['record symlink',async(f:Fixture)=>{await rename(join(f.journal,'00-intent.json'),join(f.hardened,'preserved'));await symlink(join(f.hardened,'preserved'),join(f.journal,'00-intent.json'));}],
    ['sequence conflict',async(f:Fixture)=>{const initial=await readFile(join(f.journal,'00-intent.json'));await writeFile(join(f.journal,'02-prepared.json'),initial,{mode:0o600});}],
    ['different operation in valid next-stage syntax',async(f:Fixture)=>{
      const initial=JSON.parse(await readFile(join(f.journal,'00-intent.json'),'utf8'));
      const next={...initial,sequence:1,operationId:newBootId,phase:'archiving',archive:{name:archiveName,digest:null,manifestHash:null},archiveStatus:'unknown'};
      await writeFile(join(f.journal,'01-archiving.json'),JSON.stringify(next)+'\n',{mode:0o600});
    }],
    ['unknown record field',async(f:Fixture)=>{
      const initial=JSON.parse(await readFile(join(f.journal,'00-intent.json'),'utf8'));
      await writeFile(join(f.journal,'00-intent.json'),JSON.stringify({...initial,secret:'synthetic-unexpected'})+'\n');
    }],
    ['duplicate JSON key',async(f:Fixture)=>{
      const initial=await readFile(join(f.journal,'00-intent.json'),'utf8');
      expect(initial.startsWith('{')).toBe(true);
      expect(JSON.parse(initial).version).toBe(1);
      await writeFile(join(f.journal,'00-intent.json'),`{"version":1,${initial.slice(1)}`);
    }],
  ] as const)('blocks read-only inspection and creation on %s without cleanup',async(_label,arrange)=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,lease=>createMaintenanceJournal(f.root,lease,intent));
    await arrange(f);
    const before=(await readdir(f.journal)).sort();
    await withActualRuntimeLockLease(f.root,async lease=>{
      expect(await inspectMaintenanceJournal(f.root,lease)).toEqual({kind:'blocked'});
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
    });
    expect((await readdir(f.journal)).sort()).toEqual(before);
  });

  it('rejects a symlinked journal directory without following or replacing it',async()=>{
    const f=await fixture();
    const foreign = join(f.hardened,'foreign');
    await mkdir(foreign,{mode:0o700}); await writeFile(join(foreign,'marker'),'untouched',{mode:0o600});
    await symlink(foreign,f.journal);
    await withActualRuntimeLockLease(f.root,async lease=>{
      expect(await inspectMaintenanceJournal(f.root,lease)).toEqual({kind:'blocked'});
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
    });
    expect(await readFile(join(foreign,'marker'),'utf8')).toBe('untouched');
    expect((await lstat(f.journal)).isSymbolicLink()).toBe(true);
  });

  it('a replacement journal directory cannot inherit the existing live token even with identical intent bytes',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      const original=await readFile(join(f.journal,'00-intent.json'));
      await rename(f.journal,f.journal+'.preserved');
      await mkdir(f.journal,{mode:0o700});
      await writeFile(join(f.journal,'00-intent.json'),original,{mode:0o600});
      await expect(advanceMaintenanceJournal(f.root,lease,journal,planned)).rejects.toThrow();
      expect(await readdir(f.journal)).toEqual(['00-intent.json']);
      expect(await readFile(join(f.journal+'.preserved','00-intent.json'))).toEqual(original);
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
    });
  });

  it('a replaced immutable record cannot inherit the existing token even with identical bytes',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      const current=join(f.journal,'00-intent.json');
      const original=await readFile(current);
      await rename(current,join(f.hardened,'preserved-intent'));
      await writeFile(current,original,{mode:0o600});
      await expect(advanceMaintenanceJournal(f.root,lease,journal,planned)).rejects.toThrow();
      expect(await readdir(f.journal)).toEqual(['00-intent.json']);
      expect(await readFile(join(f.hardened,'preserved-intent'))).toEqual(original);
    });
  });

  it('a failed parent directory fsync leaves the initial marker blocked before any action',async()=>{
    const f=await fixture();
    observeSync(f, label=>{if(label==='hardened')throw new Error('synthetic parent fsync failure');});
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
      expect(await inspectMaintenanceJournal(f.root,lease)).toEqual({kind:'blocked'});
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
    });
    expect(await readdir(f.journal)).toEqual([]);
  });

  it('failure syncing removal of the temporary link cannot resume even if the published record is readable',async()=>{
    const f=await fixture();
    let expired:unknown;
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);expired=journal;
      observeSync(f,(label,count)=>{if(label==='journal'&&count===2)throw new Error('synthetic cleanup fsync failure');});
      await expect(advanceMaintenanceJournal(f.root,lease,journal,planned)).rejects.toThrow();
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'archiving'}});
      await expect(advanceMaintenanceJournal(f.root,lease,journal,prepared)).rejects.toThrow();
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(advanceMaintenanceJournal(f.root,lease,expired,prepared)).rejects.toThrow();
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
    });
  });

  it('an exclusive stage-link collision never clobbers a newly created foreign record',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      const original=await readFile(join(f.journal,'00-intent.json'));
      vi.mocked(link).mockImplementationOnce(async(from,to)=>{
        await writeFile(to,'foreign concurrent record',{flag:'wx',mode:0o600});
        await actual.link(from,to);
      });
      await expect(advanceMaintenanceJournal(f.root,lease,journal,planned)).rejects.toThrow();
      expect(await readFile(join(f.journal,'01-archiving.json'),'utf8')).toBe('foreign concurrent record');
      expect(await readFile(join(f.journal,'00-intent.json'))).toEqual(original);
      expect(await inspectMaintenanceJournal(f.root,lease)).toEqual({kind:'blocked'});
      await expect(advanceMaintenanceJournal(f.root,lease,journal,planned)).rejects.toThrow();
    });
  });

  it.each(['record-sync','link-before','link-after','directory-sync','cleanup'] as const)('preserves the prior record and blocks replay after uncertain %s',async(fault)=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      const first=join(f.journal,'00-intent.json'), bytes=await readFile(first,'utf8'), ino=(await lstat(first)).ino;
      if(fault==='record-sync'||fault==='directory-sync'){
        observeSync(f,label=>{if(label===(fault==='record-sync'?'record':'journal'))throw new Error('synthetic sync failure');});
      }else if(fault==='link-before'){
        vi.mocked(link).mockRejectedValueOnce(new Error('synthetic link failure'));
      }else if(fault==='link-after'){
        vi.mocked(link).mockImplementationOnce(async(from,to)=>{await actual.link(from,to);throw new Error('synthetic ambiguous link');});
      }else{
        vi.mocked(unlink).mockRejectedValueOnce(new Error('synthetic cleanup failure'));
      }
      await expect(advanceMaintenanceJournal(f.root,lease,journal,planned)).rejects.toThrow();
      await expect(advanceMaintenanceJournal(f.root,lease,journal,planned)).rejects.toThrow();
      expect(await readFile(first,'utf8')).toBe(bytes);
      expect((await lstat(first)).ino).toBe(ino);
      expect(await inspectMaintenanceJournal(f.root,lease)).toEqual({kind:'blocked'});
      await expect(createMaintenanceJournal(f.root,lease,intent)).rejects.toThrow();
      expect((await readdir(f.journal)).some(name=>name.startsWith('.stage-'))).toBe(true);
    });
  });
});

it.skipIf(process.platform==='linux')('private maintenance journal is unavailable on unsupported platforms',async()=>{
  await expect(createMaintenanceJournal('.',{},intent)).rejects.toThrow();
});
