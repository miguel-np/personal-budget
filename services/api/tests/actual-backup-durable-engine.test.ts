import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, link, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import type * as Net from 'node:net';
import { tmpdir } from 'node:os';
import { basename,join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as RuntimePreflight from '../../../scripts/actual-runtime-preflight.js';
import { runActualBackupCommand, runApprovedSupervisedBackup,publishApprovedSupervisedBackup,restartApprovedSupervisedBackup,publishApprovedRestoreSafety,assertPublishedRestoreSafety } from '../../../scripts/actual-backup.js';
import type * as RuntimeLock from '../../../scripts/actual-runtime-lock.mjs';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { createApprovedRestoreJournal,inspectApprovedRestoreJournal,planApprovedRestoreInstall,assertApprovedRestoreInstallPlan,recordApprovedRestoreStaged,beginApprovedRestoreSwitch,assertApprovedRestoreInstallJournal } from '../../../scripts/approved-restore-journal.js';
import { assertCanonicalBackupStage } from '../../../scripts/actual-backup-work.js';
import { rehearseRootMoveJournal } from './restore-root-move-journal-fixture.js';
import { observeFixedRestoreRoots,captureFixedRestoreRoots,directoryIdentity } from '../../../scripts/restore-physical-roots.js';
import { recheckPhysicalRestoreStage } from '../../../scripts/physical-restore-stage.js';
import { privateDirectory,closeRotationHandles } from '../../../scripts/maintenance-rotation-files.js';
import { extractAndValidateBackup } from '../../../scripts/backup-bundle-validation.js';
import { parseBackupRestorationReservation } from '../src/backup-restoration.js';
import { supervisedBackupGuard } from '../../../scripts/actual-supervised-backup.js';
import { createMaintenanceJournal, inspectMaintenanceJournal } from '../../../scripts/maintenance-journal.js';
import { decryptBackupFile } from '../../../scripts/backup-encryption.js';
import { HARDENED_IMAGE, HARDENED_MARKER } from '../../../scripts/actual-runtime-provenance.js';

const preflight = vi.hoisted(() => ({
  readApprovedLocalConfig: vi.fn(), assertApprovedBackupPaths: vi.fn(),
  assertApprovedRuntime: vi.fn(), assertRuntimeContainer: vi.fn(),
  inspectApprovedContainer: vi.fn(), runApprovedDocker: vi.fn(),
}));
const restoreControls=vi.hoisted(()=>({authority:vi.fn(),source:vi.fn(),during:vi.fn(),receipt:vi.fn(),describe:vi.fn(),pair:vi.fn(),installPlan:vi.fn(),stage:vi.fn(),preservationOpen:vi.fn(),moveIntent:vi.fn(),moveResult:vi.fn(),completed:vi.fn()}));
vi.mock('../../../scripts/approved-restore-root-move.js',()=>({assertApprovedRestorePreservationOpen:restoreControls.preservationOpen,assertApprovedRestoreRootMoveIntent:restoreControls.moveIntent,assertApprovedRestoreRootMoveResult:restoreControls.moveResult,assertApprovedRestoreCompletedSwitch:restoreControls.completed}));
vi.mock('../../../scripts/approved-restore-retained-stage.js',()=>({assertApprovedRestoreStagedPlan:restoreControls.stage}));
vi.mock('../../../scripts/approved-restore-install-plan.js',()=>({assertApprovedRestoreInstallPlanEvidence:restoreControls.installPlan}));
vi.mock('../../../scripts/approved-restore-review.js',()=>({assertApprovedRestoreOperationAuthority:restoreControls.authority}));
vi.mock('../../../scripts/full-restore-preflight.js',()=>({recheckApprovedSelectedSourceBytes:restoreControls.source,recheckApprovedSelectedSourceDuringSafety:restoreControls.during,prepareApprovedSelectedSourceReceipt:restoreControls.receipt,describeApprovedSelectedSourceReceipt:restoreControls.describe,recheckApprovedRestoreSourceAndSafety:restoreControls.pair}));
const controls = vi.hoisted(() => ({
  assertFreshInitializationComplete: vi.fn(), waitForApprovedActual: vi.fn(), apiRunning: false, assertOwner: vi.fn(), assertPaused: vi.fn(),
}));
vi.mock('../../../scripts/actual-runtime-lock.mjs', async importOriginal => ({
  ...await importOriginal<typeof RuntimeLock>(), assertApprovedRuntimeOwnerLease: controls.assertOwner,
}));
vi.mock('../../../scripts/maintenance-owned-children.mjs', () => ({ assertOwnedApiPausedForBackup: controls.assertPaused }));
vi.mock('../../../scripts/actual-runtime-preflight.js', async importOriginal => ({
  ...await importOriginal<typeof RuntimePreflight>(), ...preflight,
}));
vi.mock('../../../scripts/actual-fresh-initialization.js', () => ({
  assertFreshInitializationComplete: controls.assertFreshInitializationComplete,
}));
vi.mock('../../../scripts/actual-runtime-ready.js', () => ({
  waitForApprovedActual: controls.waitForApprovedActual,
}));
vi.mock('node:net', async importOriginal => {
  const net = await importOriginal<typeof Net>();
  const { EventEmitter } = await import('node:events');
  return {
    ...net, createConnection: () => {
      const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
      queueMicrotask(() => controls.apiRunning ? socket.emit('connect') :
        socket.emit('error', Object.assign(new Error('synthetic refused connection'), { code: 'ECONNREFUSED' })));
      return socket;
    },
  };
});
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof FsPromises>();
  return { ...fs, link: vi.fn(fs.link),open:vi.fn(fs.open) };
});
const fs = await vi.importActual<typeof FsPromises>('node:fs/promises');
const roots: string[] = [];
const identity = { variant: 'hardened', version: '26.12.0', imageId: 'sha256:' + 'b'.repeat(64), platform: 'linux/amd64' };
const budget = 'a'.repeat(64);
const key = randomBytes(32);
async function fixture(existingKey = true) {
  const root = await mkdtemp(join(tmpdir(), 'pb-canonical-backup-engine-'));
  roots.push(root);
  const local = join(root, '.local'), hardened = join(local, 'hardened');
  await mkdir(local, { mode: 0o700 });
  await mkdir(hardened, { mode: 0o700 });
  const config = {
    dataDirectory: join(hardened, 'actual-server-data'), legacyData: join(hardened, 'actual-api'),
    appState: join(hardened, 'app-state'), backupDirectory: join(hardened, 'backups'), keyFile: join(hardened, 'backup-key.bin'),
  };
  for (const dir of [config.dataDirectory, config.legacyData, config.appState, config.backupDirectory]) await mkdir(dir, { mode: 0o700 });
  const partition = join(config.appState, 'budgets', budget);
  await mkdir(join(config.appState, 'budgets'), { mode: 0o700 });
  await mkdir(partition, { mode: 0o700 });
  await writeFile(join(partition, '.personal-budget-context.json'), JSON.stringify({ version: 1, budgetKey: budget }));
  await writeFile(join(partition, 'app-preferences.json'), JSON.stringify({ theme: 'dark', locale: 'es-ES' }));
  await writeFile(join(config.dataDirectory, HARDENED_MARKER), HARDENED_IMAGE + '\n');
  await writeFile(join(config.dataDirectory, 'synthetic-data'), 'synthetic ledger sentinel');
  if (existingKey) await writeFile(config.keyFile, key, { mode: 0o600 });
  const lock = join(hardened, '.runtime-operation.lock');
  const runtime = { identity, image: HARDENED_IMAGE, synthetic: false };
  let runtimeState = 'running';
  const actions: string[] = [];
  preflight.readApprovedLocalConfig.mockResolvedValue(config);
  preflight.assertApprovedBackupPaths.mockResolvedValue(undefined);
  preflight.assertApprovedRuntime.mockResolvedValue(runtime);
  preflight.assertRuntimeContainer.mockImplementation(async (_root, _runtime, _dir, state) => {
    expect(await lstat(lock)).toMatchObject({ mode: expect.any(Number) });
    expect(state).toBe(runtimeState);
  });
  preflight.inspectApprovedContainer.mockImplementation(async () => runtimeState);
  preflight.runApprovedDocker.mockImplementation(async (_root, args: string[]) => {
    expect(await lstat(lock)).toMatchObject({ mode: expect.any(Number) });
    expect(args).toEqual(['compose', args[1], 'actual']);
    expect(['start', 'stop']).toContain(args[1]);
    actions.push(args[1]!);
    runtimeState = args[1] === 'stop' ? 'stopped' : 'running';
    return { stdout: '', stderr: '' };
  });
  return { root, hardened, config, partition, lock, actions };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function inspectArchive(f: Fixture, archive: string, originalKey: Buffer) {
  const output = join(f.root, 'verification.tar.gz');
  await decryptBackupFile(archive, output, originalKey);
  const rawManifest = execFileSync('tar', ['-xOzf', output, 'personal-budget-backup/backup-manifest.json']);
  const manifest = JSON.parse(rawManifest.toString('utf8'));
  expect(manifest).toMatchObject({ schemaVersion: 4, actualServerData: { runtime: identity }, personalBudgetState: { budgets: [{ key: budget }] } });
  expect(execFileSync('tar', ['-xOzf', output, 'personal-budget-backup/actual-server-data/synthetic-data'], { encoding: 'utf8' })).toBe('synthetic ledger sentinel');
  expect(await readFile(archive + '.sha256', 'utf8')).toBe(createHash('sha256').update(await readFile(archive)).digest('hex') + '  ' + archive.split('/').at(-1) + '\n');
  return manifest;
}
beforeEach(() => {
  vi.clearAllMocks(); controls.apiRunning = false;
  controls.assertFreshInitializationComplete.mockResolvedValue(undefined);
  controls.waitForApprovedActual.mockResolvedValue(undefined);
  controls.assertOwner.mockRejectedValue(Error('synthetic owner must be explicitly tested'));
  controls.assertPaused.mockRejectedValue(Error('synthetic pause must be explicitly tested'));
  restoreControls.authority.mockRejectedValue(Error('synthetic restore permit must be explicitly tested'));
  vi.mocked(link).mockImplementation(fs.link);vi.mocked(open).mockImplementation(fs.open);
});
afterEach(async () => {
  vi.mocked(link).mockReset(); vi.mocked(link).mockImplementation(fs.link);vi.mocked(open).mockReset();vi.mocked(open).mockImplementation(fs.open);
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

describe.skipIf(process.platform !== 'linux')('canonical standalone backup durable publication', () => {
  it('authenticates actual encrypted v4 archive and restarts the same runtime once under the original lock', async () => {
    const f = await fixture();
    const result = await runActualBackupCommand(f.root, ['backup']);
    expect(result.kind).toBe('backup');
    if (result.kind !== 'backup') throw new Error('Expected backup');
    await inspectArchive(f, result.archive, key);
    expect(await lstat(result.archive)).toMatchObject({ nlink: 1 });
    expect(await lstat(result.archive + '.sha256')).toMatchObject({ nlink: 1 });
    expect(await readdir(f.config.backupDirectory)).toHaveLength(2);
    expect(await readFile(f.config.keyFile)).toEqual(key);
    expect(f.actions).toEqual(['stop', 'start']);
    expect(controls.waitForApprovedActual).toHaveBeenCalledTimes(1);
    await expect(lstat(f.lock)).rejects.toMatchObject({ code: 'ENOENT' });
  });


  it.each(['normal','late-safety','partial-plan','stage-drift','partial-stage','partial-move-result'])('canonical restore safety leaves Actual stopped and preserves install planning boundary=%s',async scenario=>{
    const lateAfterAppend=scenario==='late-safety';
    const f=await fixture();
    const historical=await runActualBackupCommand(f.root,['backup']);
    if(historical.kind!=='backup')throw Error('Expected historical synthetic backup');
    const before=await readFile(historical.archive),beforeKey=await readFile(f.config.keyFile);
    await writeFile(join(f.config.dataDirectory,'synthetic-data'),'current synthetic ledger sentinel');
    async function fileIdentity(path:string){
      const x=await lstat(path,{bigint:true});
      return {dev:String(x.dev),ino:String(x.ino),uid:String(x.uid),gid:String(x.gid),mode:String(x.mode),nlink:String(x.nlink),size:String(x.size),mtimeNs:String(x.mtimeNs),ctimeNs:String(x.ctimeNs)};
    }
    const dir=await fileIdentity(f.hardened);
    const dirInfo={dev:dir.dev,ino:dir.ino,uid:dir.uid,gid:dir.gid,mode:dir.mode};
    const ownerBootId=randomUUID(),apiBootId=randomUUID(),operationId=randomUUID(),permit=Object.freeze(Object.create(null)),continuity=Object.freeze(Object.create(null));
    async function describeArchive(name:string){
      const archive=join(f.config.backupDirectory,name),work=await mkdtemp(join(f.root,'synthetic-auth-'));
      try{
        const extracted=await extractAndValidateBackup(f.root,archive,beforeKey,work);
        const manifest=await readFile(join(extracted.bundle,'backup-manifest.json'));
        return {source:{label:name,archive:await fileIdentity(archive),sidecar:await fileIdentity(archive+'.sha256')},
          createdAt:extracted.manifest.createdAt,sizeBytes:(await lstat(archive)).size,schemaVersion:4,
          verification:'authenticated_same_approved_runtime',ciphertextDigest:createHash('sha256').update(await readFile(archive)).digest('hex'),
          manifestDigest:createHash('sha256').update(manifest).digest('hex'),imageId:identity.imageId,platform:identity.platform};
      }finally{await rm(work,{recursive:true,force:true});}
    }
    const selected=await describeArchive(basename(historical.archive));
    const reservation=parseBackupRestorationReservation({kind:'restore-full',operationId,ownerBootId,apiBootId,contextKey:budget,
      expectedMovementContext:'c'.repeat(64),runtimeFingerprint:'d'.repeat(64),maintenanceFingerprint:'e'.repeat(64),
      keyExpectation:{kind:'existing',identity:await fileIdentity(f.config.keyFile)},
      directories:{root:dirInfo,local:dirInfo,hardened:dirInfo,backups:dirInfo,actual:dirInfo,appState:dirInfo,legacy:dirInfo},
      source:selected,safetyBackup:'required_verified_before_restore'});
    await withActualRuntimeLockLease(f.root,async lease=>{
      restoreControls.authority.mockImplementation(async(root,activeLease,candidate)=>{
        if(root!==f.root||activeLease!==lease||candidate!==permit)throw Error('wrong synthetic actual permit');
        return {reservation,selectedContinuity:continuity,pausedProof:{}};
      });
      const checkSource=async()=>{expect(await describeArchive(selected.source.label)).toEqual(selected);expect(await readFile(f.config.keyFile)).toEqual(beforeKey);};
      restoreControls.source.mockImplementation(checkSource);
      restoreControls.during.mockImplementation(async(root,activeLease,candidate,stageProof)=>{
        if(root!==f.root||activeLease!==lease||candidate!==permit)throw Error('wrong synthetic stage authority');
        await assertCanonicalBackupStage(root,activeLease,stageProof);await checkSource();
      });
      const receipts=new WeakMap<object,string>();
      restoreControls.receipt.mockImplementation(async(_root,_lease,_owner,name)=>{
        const receipt=Object.freeze(Object.create(null));receipts.set(receipt,name);await describeArchive(name);return {receipt};
      });
      restoreControls.describe.mockImplementation(async(_root,_lease,_owner,receipt)=>describeArchive(receipts.get(receipt)!));
      restoreControls.pair.mockImplementation(async(root,activeLease,candidate,receipt)=>{
        if(root!==f.root||activeLease!==lease||candidate!==permit)throw Error('wrong synthetic pair authority');
        await checkSource();await describeArchive(receipts.get(receipt)!);await checkSource();
      });
      const journal=await createApprovedRestoreJournal(f.root,lease,permit);
      if(lateAfterAppend){
        let changed=false;
        vi.mocked(open).mockImplementation(async(path,flags,mode)=>{
          const file=await fs.open(path,flags,mode);
          if(String(path).endsWith('/04-safety-verified.json')&&!changed){
            const sync=file.sync.bind(file);
            vi.spyOn(file,'sync').mockImplementation(async()=>{
              await sync();
              if(!changed){changed=true;await writeFile(historical.archive,before);}
            });
          }
          return file;
        });
        await expect(publishApprovedRestoreSafety(f.root,lease,journal)).rejects.toThrow();
        expect(changed).toBe(true);
        const dir=join(f.hardened,'.full-restore-journal');
        const record=JSON.parse(await readFile(join(dir,'05-uncertain.json'),'utf8'));
        expect(record).toMatchObject({phase:'uncertain',safetyStatus:'verified',runtime:'not-started',installedData:'not-started'});
        expect(await lstat(join(f.config.backupDirectory,record.safety.name))).toMatchObject({nlink:1});
        expect(await readFile(historical.archive)).toEqual(before);
        expect(await readFile(f.config.keyFile)).toEqual(beforeKey);
        expect(f.actions).toEqual(['stop','start','stop']);
        return;
      }
      const proof=await publishApprovedRestoreSafety(f.root,lease,journal);
      const record=await inspectApprovedRestoreJournal(f.root,lease,journal);
      expect(record).toMatchObject({phase:'safety-verified',safetyStatus:'verified',runtime:'not-started',installedData:'not-started'});
      expect(f.actions).toEqual(['stop','start','stop']);
      const safety=join(f.config.backupDirectory,record.safety!.name),out=join(f.root,'restore-safety.tar.gz');
      await decryptBackupFile(safety,out,beforeKey);
      expect(execFileSync('tar',['-xOzf',out,'personal-budget-backup/actual-server-data/synthetic-data'],{encoding:'utf8'})).toBe('current synthetic ledger sentinel');
      expect(await lstat(safety)).toMatchObject({nlink:1});
      expect(await readFile(historical.archive)).toEqual(before);
      expect(await readFile(f.config.keyFile)).toEqual(beforeKey);
      await expect(assertPublishedRestoreSafety(f.root,lease,journal,{...proof},permit)).rejects.toThrow();
      await expect(assertPublishedRestoreSafety(f.root,lease,journal,proof,{})).rejects.toThrow();
      await assertPublishedRestoreSafety(f.root,lease,journal,proof,permit);
      await expect(restartApprovedSupervisedBackup(f.root,lease,proof)).rejects.toThrow();
      expect(f.actions).toEqual(['stop','start','stop']);
      const preserved=await observeFixedRestoreRoots(f.root,lease,operationId),planProof=Object.freeze(Object.create(null));
      restoreControls.installPlan.mockImplementation(async(root,activeLease,candidate,handle,safety,candidatePlan)=>{
        if(root!==f.root||activeLease!==lease||candidate!==permit||handle!==journal||safety!==proof||candidatePlan!==planProof)throw Error('wrong synthetic plan proof');
        const current=await observeFixedRestoreRoots(f.root,lease,operationId);
        if(JSON.stringify(current)!==JSON.stringify(preserved))throw Error('changed physical roots');
        return current;
      });
      await expect(planApprovedRestoreInstall(f.root,lease,journal,{},proof,planProof)).rejects.toThrow();
      if(scenario==='partial-plan'){
        let interrupted=false;
        vi.mocked(open).mockImplementation(async(path,flags,mode)=>{
          const file=await fs.open(path,flags,mode);
          if(String(path).endsWith('/05-install-planned.json')&&!interrupted){
            interrupted=true;await file.writeFile('partial synthetic install plan');await file.sync();await file.close();throw Error('interrupted plan');
          }
          return file;
        });
        await expect(planApprovedRestoreInstall(f.root,lease,journal,permit,proof,planProof)).rejects.toThrow();
        expect(interrupted).toBe(true);
        await expect(planApprovedRestoreInstall(f.root,lease,journal,permit,proof,planProof)).rejects.toThrow();
        expect(await readFile(join(f.hardened,'.full-restore-journal','05-install-planned.json'),'utf8')).toBe('partial synthetic install plan');
      }else{
        await planApprovedRestoreInstall(f.root,lease,journal,permit,proof,planProof);
        expect(await inspectApprovedRestoreJournal(f.root,lease,journal)).toMatchObject({phase:'install-planned',install:{preserved,stage:null},installedData:'not-started'});
        expect(await assertApprovedRestoreInstallPlan(f.root,lease,journal,permit,proof)).toEqual({preserved,stage:null});
        await expect(assertApprovedRestoreInstallPlan(f.root,lease,journal,permit,{})).rejects.toThrow();
        await assertPublishedRestoreSafety(f.root,lease,journal,proof,permit);
        await expect(planApprovedRestoreInstall(f.root,lease,journal,permit,proof,planProof)).rejects.toThrow();
        expect(await readdir(f.hardened)).not.toContain('.full-restore-review-'+operationId);
        const stagePath=join(f.hardened,'.full-restore-review-'+operationId),stageProof=Object.freeze(Object.create(null)),handles:FileHandle[]=[];
        await mkdir(stagePath,{mode:0o700});
        for(const [prior,name] of [[f.config.dataDirectory,'staged-actual'],[f.config.appState,'staged-app'],[f.config.legacyData,'staged-legacy']] as const){
          await cp(prior,join(stagePath,name),{recursive:true,errorOnExist:true,force:false});
        }
        try{
          const scratch=await privateDirectory(stagePath,stagePath,handles);
          const anchors={actual:await privateDirectory(join(stagePath,'staged-actual'),join(stagePath,'staged-actual'),handles),
            appState:await privateDirectory(join(stagePath,'staged-app'),join(stagePath,'staged-app'),handles),
            legacy:await privateDirectory(join(stagePath,'staged-legacy'),join(stagePath,'staged-legacy'),handles)};
          const staged={...(await captureFixedRestoreRoots(anchors,scratch.info.dev)).witness,rootIdentity:directoryIdentity(scratch.info)};
          restoreControls.stage.mockImplementation(async(root,activeLease,candidate,handle,safety,candidateStage)=>{
            if(root!==f.root||activeLease!==lease||candidate!==permit||handle!==journal||safety!==proof||candidateStage!==stageProof)throw Error('wrong synthetic retained stage');
            await recheckPhysicalRestoreStage(f.root,lease,operationId,scratch,preserved,staged);
            return {preserved,stage:staged};
          });
          if(scenario==='partial-stage'){
            let interrupted=false;
            vi.mocked(open).mockImplementation(async(path,flags,mode)=>{
              const file=await fs.open(path,flags,mode);
              if(String(path).endsWith('/06-install-staged.json')&&!interrupted){
                interrupted=true;await file.writeFile('partial synthetic stage record');await file.sync();await file.close();throw Error('interrupted stage');
              }
              return file;
            });
            await expect(recordApprovedRestoreStaged(f.root,lease,journal,permit,proof,stageProof)).rejects.toThrow();
            expect(interrupted).toBe(true);
            expect(await readFile(join(f.hardened,'.full-restore-journal','06-install-staged.json'),'utf8')).toBe('partial synthetic stage record');
            await expect(recordApprovedRestoreStaged(f.root,lease,journal,permit,proof,stageProof)).rejects.toThrow();
          }else{
            await recordApprovedRestoreStaged(f.root,lease,journal,permit,proof,stageProof);
            expect(await inspectApprovedRestoreJournal(f.root,lease,journal)).toMatchObject({phase:'install-staged',install:{preserved,stage:staged},installedData:'not-started'});
            await expect(beginApprovedRestoreSwitch(f.root,lease,journal,permit,proof,{})).rejects.toThrow();
            if(scenario==='stage-drift'){
              const stagedFile=join(stagePath,'staged-actual','synthetic-data');await writeFile(stagedFile,await readFile(stagedFile));
              await expect(beginApprovedRestoreSwitch(f.root,lease,journal,permit,proof,stageProof)).rejects.toThrow();
              const names=await readdir(join(f.hardened,'.full-restore-journal'));
              expect(names).not.toContain('07-install-switching.json');
              expect(JSON.parse(await readFile(join(f.hardened,'.full-restore-journal','07-uncertain.json'),'utf8'))).toMatchObject({phase:'uncertain',installedData:'not-started',install:{preserved,stage:staged}});
            }else{
              await beginApprovedRestoreSwitch(f.root,lease,journal,permit,proof,stageProof);
              expect(await inspectApprovedRestoreJournal(f.root,lease,journal)).toMatchObject({phase:'install-switching',installedData:'unknown',runtime:'not-started',install:{preserved,stage:staged}});
              expect(await assertApprovedRestoreInstallJournal(f.root,lease,journal,permit,proof)).toEqual({preserved,stage:staged});
              await expect(assertApprovedRestoreInstallPlan(f.root,lease,journal,permit,proof)).rejects.toThrow();
              await expect(beginApprovedRestoreSwitch(f.root,lease,journal,permit,proof,stageProof)).rejects.toThrow();
              await recheckPhysicalRestoreStage(f.root,lease,operationId,scratch,preserved,staged);
              await rehearseRootMoveJournal({root:f.root,lease,operationId,permit,journal,safetyProof:proof,stageProof,preserved,staged,
                partialResult:scenario==='partial-move-result',mocks:restoreControls});
            }
          }
        }finally{await closeRotationHandles(handles);}
        if(scenario!=='partial-move-result')expect(await readFile(join(f.config.dataDirectory,'synthetic-data'),'utf8')).toBe('current synthetic ledger sentinel');
        expect(await readdir(f.hardened)).toContain('.full-restore-review-'+operationId);
      }
      if(scenario==='normal'||scenario==='partial-move-result')expect(await readdir(f.hardened)).toContain('.full-restore-preserved-'+operationId);
      else expect(await readdir(f.hardened)).not.toContain('.full-restore-preserved-'+operationId);
      if(scenario==='partial-plan')expect(await observeFixedRestoreRoots(f.root,lease,operationId)).toEqual(preserved);
      expect(f.actions).toEqual(['stop','start','stop']);
    });
  },30_000);
  async function supervisedFixture(existingKey=true) {
    const f=await fixture(existingKey);
    const ownerBootId=randomUUID(), apiBootId=randomUUID(), operationId=randomUUID();
    controls.assertOwner.mockResolvedValue({ownerBootId,...identity,ports:{api:3000,frontend:4173,private:52001}});
    controls.assertPaused.mockResolvedValue(undefined);
    const info=await lstat(existingKey?f.config.keyFile:f.config.backupDirectory,{bigint:true});
    const directory={dev:String(info.dev),ino:String(info.ino),uid:String(info.uid),gid:String(info.gid),mode:String(info.mode)};
    const keyExpectation=existingKey?{kind:'existing' as const,identity:{
      ...directory,nlink:String(info.nlink),size:String(info.size),mtimeNs:String(info.mtimeNs),ctimeNs:String(info.ctimeNs),
    }}:{kind:'absent' as const,empty:true as const,backupDirectory:directory};
    return {f,intent:{operationId,bootId:apiBootId,contextHash:budget,imageId:identity.imageId,platform:identity.platform},
      request:{ownerBootId,apiBootId,operationId,contextKey:budget,keyExpectation,pausedProof:{}}};
  }

  it.each([true,false])('canonical supervised backup authenticates v4 and records durable publication before restart, existing key=%s', async existingKey=>{
    const {f,intent,request}=await supervisedFixture(existingKey);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      const result=await runApprovedSupervisedBackup(f.root,lease,{...request,journal});
      const originalKey=await readFile(f.config.keyFile);
      if(existingKey)expect(originalKey).toEqual(key);
      await inspectArchive(f,result.archive,originalKey);
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{operationId:request.operationId,phase:'restarting',archiveStatus:'verified',runtimeStatus:'unknown'}});
      expect(await readdir(f.config.backupDirectory)).toHaveLength(2);
      expect(f.actions).toEqual(['stop','start']);
      await expect(runApprovedSupervisedBackup(f.root,lease,{...request,journal})).rejects.toThrow();
      expect(f.actions).toEqual(['stop','start']);
    });
  });
  it('exposes a verified publication milestone before the separate one-use restart',async()=>{
    const {f,intent,request}=await supervisedFixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      const publication=await publishApprovedSupervisedBackup(f.root,lease,{...request,journal});
      expect(f.actions).toEqual(['stop']);
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'published',archiveStatus:'verified',runtimeStatus:'unknown'}});
      await expect(restartApprovedSupervisedBackup(f.root,lease,{...publication})).rejects.toThrow();
      const verified=await restartApprovedSupervisedBackup(f.root,lease,publication);
      await inspectArchive(f,verified.archive,key);
      expect(f.actions).toEqual(['stop','start']);
      await expect(restartApprovedSupervisedBackup(f.root,lease,publication)).rejects.toThrow();
      expect(f.actions).toEqual(['stop','start']);
    });
  });
  it('keeps canonical publication authorization separate from C1 restart authorization',async()=>{
    const {f,intent,request}=await supervisedFixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      const guard=supervisedBackupGuard(f.root,lease,{...request,journal});
      expect(Object.keys(guard.publication).sort()).toEqual(['assertIntent','assertPaused','assertWorkspace','keyExpectation','planArchive','recordDurablePair','recordPrepared'].sort());
      expect(Object.keys(guard.restart)).toEqual(['begin']);
      expect(guard.publication).not.toHaveProperty('append');
      expect(guard.publication).not.toHaveProperty('begin');
      expect(f.actions).toEqual([]);
    });
  });
  it('does not record or retire a published pair when the same-operation pause proof stops being valid',async()=>{
    const {f,intent,request}=await supervisedFixture();
    let linked=false;
    vi.mocked(link).mockImplementation(async(source,target)=>{
      await fs.link(source,target);
      if(String(source).endsWith('.tar.gz.enc')){linked=true;controls.assertPaused.mockRejectedValue(Error('synthetic pause invalidated after pair link'));}
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      await expect(publishApprovedSupervisedBackup(f.root,lease,{...request,journal})).rejects.toThrow();
      expect(linked).toBe(true);
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'prepared',archiveStatus:'unknown'}});
      expect((await readdir(f.config.backupDirectory)).some(name=>name.startsWith('.backup-stage-'))).toBe(true);
      expect(f.actions).toEqual(['stop']);
      await expect(lstat(f.config.keyFile)).resolves.toMatchObject({nlink:1});
      expect(await readFile(f.config.keyFile)).toEqual(key);
    });
  });
  it('preserves the published stage if the original key drifts during the publication guard',async()=>{
    const {f,intent,request}=await supervisedFixture();
    let changed=false;
    const foreign=Buffer.alloc(32,9);
    vi.mocked(link).mockImplementation(async(source,target)=>{
      await fs.link(source,target);
      if(String(source).endsWith('.tar.gz.enc'))controls.assertPaused.mockImplementation(async()=>{
        if(!changed){changed=true;await writeFile(f.config.keyFile,foreign,{mode:0o600});}
      });
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      await expect(publishApprovedSupervisedBackup(f.root,lease,{...request,journal})).rejects.toThrow();
      expect(changed).toBe(true);
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'prepared',archiveStatus:'unknown'}});
      expect((await readdir(f.config.backupDirectory)).some(name=>name.startsWith('.backup-stage-'))).toBe(true);
      expect(await readFile(f.config.keyFile)).toEqual(foreign);
      expect(f.actions).toEqual(['stop']);
    });
  });
  it.each(['missing-key','changed-key','first-key-appeared','wrong-context','invalid-owner','unconfirmed-pause'] as const)('rejects supervised %s without runtime or key mutation',async issue=>{
    const {f,intent,request}=await supervisedFixture(issue!=='first-key-appeared');
    if(issue==='missing-key')await rm(f.config.keyFile);
    if(issue==='changed-key'||issue==='first-key-appeared')await writeFile(f.config.keyFile,Buffer.alloc(32,7),{mode:0o600});
    if(issue==='invalid-owner')controls.assertOwner.mockRejectedValue(Error('synthetic unconfirmed owner'));
    if(issue==='unconfirmed-pause')controls.assertPaused.mockRejectedValue(Error('synthetic still-open API'));
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      await expect(runApprovedSupervisedBackup(f.root,lease,{...request,...(issue==='wrong-context'?{contextKey:'c'.repeat(64)}:{}),journal})).rejects.toThrow();
      expect(f.actions).toEqual([]);
      expect(await readdir(f.config.backupDirectory)).toEqual([]);
      if(issue==='missing-key')await expect(lstat(f.config.keyFile)).rejects.toMatchObject({code:'ENOENT'});
      if(issue==='changed-key'||issue==='first-key-appeared')expect(await readFile(f.config.keyFile)).toEqual(Buffer.alloc(32,7));
    });
  });
  it('keeps the encrypted stage and prepared journal on ambiguous publication without restarting or replaying',async()=>{
    const {f,intent,request}=await supervisedFixture();
    vi.mocked(link).mockImplementation(async(source,target)=>{
      await fs.link(source,target);
      if(String(source).endsWith('.tar.gz.enc'))throw Error('synthetic uncertain publication');
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      const journal=await createMaintenanceJournal(f.root,lease,intent);
      await expect(runApprovedSupervisedBackup(f.root,lease,{...request,journal})).rejects.toThrow();
      expect(await inspectMaintenanceJournal(f.root,lease)).toMatchObject({kind:'record',record:{phase:'prepared',archiveStatus:'unknown'}});
      expect((await readdir(f.config.backupDirectory)).some(name=>name.startsWith('.backup-stage-'))).toBe(true);
      expect(f.actions).toEqual(['stop']);
      await expect(runApprovedSupervisedBackup(f.root,lease,{...request,journal})).rejects.toThrow();
      expect(f.actions).toEqual(['stop']);
    });
  });

  it('allows a deliberate second standalone backup after verified prior publication without overwriting the first pair or key', async () => {
    const f = await fixture();
    const first = await runActualBackupCommand(f.root, ['backup']);
    if (first.kind !== 'backup') throw Error('Expected backup');
    const original = await readFile(first.archive), sidecar = await readFile(first.archive + '.sha256');
    const second = await runActualBackupCommand(f.root, ['backup']);
    if (second.kind !== 'backup') throw Error('Expected backup');
    expect(second.archive).not.toBe(first.archive);
    expect(await readFile(first.archive)).toEqual(original);
    expect(await readFile(first.archive + '.sha256')).toEqual(sidecar);
    expect(await readFile(f.config.keyFile)).toEqual(key);
    expect(await readdir(f.config.backupDirectory)).toHaveLength(4);
    expect(f.actions).toEqual(['stop', 'start', 'stop', 'start']);
  });

  it('preserves encrypted stage and published pair when the archive link outcome is uncertain; refuses another backup', async () => {
    const f = await fixture();
    vi.mocked(link).mockImplementation(async (source, target) => {
      await fs.link(source, target);
      if (String(source).endsWith('.tar.gz.enc')) throw Error('synthetic uncertain link outcome');
    });
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    const paths = await readdir(f.config.backupDirectory);
    const stage = paths.find(name => name.startsWith('.backup-stage-'));
    const archive = paths.find(name => name.endsWith('.tar.gz.enc'));
    expect(stage).toBeDefined(); expect(archive).toBeDefined();
    const stagePath = join(f.config.backupDirectory, stage!);
    expect((await readdir(stagePath)).sort()).toEqual([archive!, archive! + '.sha256'].sort());
    expect(await readFile(join(stagePath, archive!))).toEqual(await readFile(join(f.config.backupDirectory, archive!)));
    expect(f.actions).toEqual(['stop']);
    expect(controls.waitForApprovedActual).not.toHaveBeenCalled();
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    expect(f.actions).toEqual(['stop']);
    expect(await readFile(f.config.keyFile)).toEqual(key);
  });

  it.each(['active-api', 'journal', 'history', 'unresolved-stage', 'retained-review', 'stale-lock', 'first-budget'] as const)('rejects %s before any Docker state change or key creation', async kind => {
    const f = await fixture(false);
    if (kind === 'active-api') controls.apiRunning = true;
    if (kind === 'journal') await mkdir(join(f.hardened, '.maintenance-journal'), { mode: 0o700 });
    if (kind === 'history') await mkdir(join(f.hardened, '.maintenance-history'), { mode: 0o700 });
    if (kind === 'unresolved-stage') await mkdir(join(f.config.backupDirectory, '.backup-stage-abcdef'), { mode: 0o700 });
    if (kind === 'retained-review') await mkdir(join(f.hardened,'.full-restore-review-abcdef'),{mode:0o700});
    if (kind === 'stale-lock') await writeFile(f.lock, 'synthetic stale marker', { mode: 0o600 });
    if (kind === 'first-budget') controls.assertFreshInitializationComplete.mockRejectedValueOnce(Error('synthetic bootstrap pending'));
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    expect(f.actions).toEqual([]);
    await expect(lstat(f.config.keyFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not replace a missing original key if a prior checksum exists without its archive', async () => {
    const f = await fixture(false);
    await writeFile(join(f.config.backupDirectory, 'prior.tar.gz.enc.sha256'), 'synthetic retained checksum', { mode: 0o600 });
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    expect(f.actions).toEqual([]);
    await expect(lstat(f.config.keyFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects shared original key inode without touching it or stopping Actual', async () => {
    const f = await fixture();
    const other = join(f.root, 'synthetic-key-copy-link');
    await fs.link(f.config.keyFile, other);
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    expect(f.actions).toEqual([]);
    expect(await readFile(other)).toEqual(key);
    expect(await lstat(other)).toMatchObject({ nlink: 2 });
  });

  it('detects original key drift during capture and never publishes or restarts', async () => {
    const f = await fixture();
    const originalDocker = preflight.runApprovedDocker.getMockImplementation()!;
    preflight.runApprovedDocker.mockImplementation(async (...args) => {
      const result = await originalDocker(...args);
      if (args[1][1] === 'stop') await writeFile(f.config.keyFile, Buffer.alloc(32, 3));
      return result;
    });
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow();
    expect(f.actions).toEqual(['stop']);
    const names = await readdir(f.config.backupDirectory);
    expect(names.every(name => name.startsWith('.backup-stage-'))).toBe(true);
    expect(await readFile(f.config.keyFile)).toEqual(Buffer.alloc(32, 3));
  });

  it('keeps verified archive when exact restart readiness fails and does not retry start', async () => {
    const f = await fixture();
    controls.waitForApprovedActual.mockRejectedValueOnce(Error('synthetic readiness failure'));
    await expect(runActualBackupCommand(f.root, ['backup'])).rejects.toThrow(/Verified archive retained/);
    const paths = await readdir(f.config.backupDirectory);
    expect(paths).toHaveLength(2);
    expect(paths.some(name => name.endsWith('.tar.gz.enc'))).toBe(true);
    expect(f.actions).toEqual(['stop', 'start', 'stop']);
    expect(controls.waitForApprovedActual).toHaveBeenCalledTimes(1);
  });

  it('preserves standalone explicit first-copy key creation only in a positively empty backup directory', async () => {
    const f = await fixture(false);
    const result = await runActualBackupCommand(f.root, ['backup']);
    expect(result.kind).toBe('backup');
    if (result.kind !== 'backup') throw Error('Expected backup');
    const originalKey = await readFile(f.config.keyFile);
    expect(originalKey).toHaveLength(32);
    expect((await lstat(f.config.keyFile)).mode & 0o777).toBe(0o600);
    await inspectArchive(f, result.archive, originalKey);
  });
});
