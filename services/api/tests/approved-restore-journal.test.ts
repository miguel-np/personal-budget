import { lstat, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type * as Fs from 'node:fs/promises';
import type * as ApprovedReview from '../../../scripts/approved-restore-review.js';
import type * as Preflight from '../../../scripts/full-restore-preflight.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { createApprovedRestoreJournal, planApprovedRestoreSafety, inspectApprovedRestoreJournal, recordApprovedRestorePrepared, recordApprovedRestoreDurablePair, verifyApprovedRestoreSafetyAfterPublication } from '../../../scripts/approved-restore-journal.js';
import { prepareSyntheticFullRestorePreview, readSyntheticRestoreArchiveEvidence,assertSyntheticRestoreArchivePair } from '../../../scripts/full-restore-preflight.js';
import { assertCanonicalBackupStage, prepareCanonicalBackupStage, readOrInitializeStandaloneKey } from '../../../scripts/actual-backup-work.js';
import { publishDurableBackupPair, retireDurableBackupStage } from '../../../scripts/backup-durable-publication.js';
import { encryptBackupFile } from '../../../scripts/backup-encryption.js';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import { parseBackupRestorationReservation } from '../src/backup-restoration.js';
import { archiveName, fixture, roots, evidence, execute, hash } from './full-restore-fixture.js';

const mocks=vi.hoisted(()=>({authority:vi.fn(),source:vi.fn(),during:vi.fn(),safetyReceipt:vi.fn(),safetyDescribe:vi.fn(),pair:vi.fn()}));
vi.mock('../../../scripts/approved-restore-review.js',async original=>{
  const actual=await original<typeof ApprovedReview>();
  return {...actual,assertApprovedRestoreOperationAuthority:mocks.authority};
});
vi.mock('../../../scripts/full-restore-preflight.js',async original=>{
  const actual=await original<typeof Preflight>();
  return {...actual,recheckApprovedSelectedSourceBytes:mocks.source,recheckApprovedSelectedSourceDuringSafety:mocks.during,prepareApprovedSelectedSourceReceipt:mocks.safetyReceipt,describeApprovedSelectedSourceReceipt:mocks.safetyDescribe,recheckApprovedRestoreSourceAndSafety:mocks.pair};
});
vi.mock('node:fs/promises',async original=>{const actual=await original<typeof Fs>();return {...actual,open:vi.fn(actual.open)};});
const actualFs=await vi.importActual<typeof Fs>('node:fs/promises');
const actualAuthority=await vi.importActual<typeof ApprovedReview>('../../../scripts/approved-restore-review.js');
beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{
  vi.unstubAllEnvs();mocks.authority.mockReset();mocks.source.mockReset();mocks.during.mockReset();mocks.safetyReceipt.mockReset();mocks.safetyDescribe.mockReset();mocks.pair.mockReset();vi.mocked(open).mockReset();vi.mocked(open).mockImplementation(actualFs.open);
  await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));
});
const safetyName='personal-budget-20261226T140000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c15.tar.gz.enc';
async function approvedSyntheticBinding(f:Awaited<ReturnType<typeof fixture>>,lease:unknown){
  const selected=await prepareSyntheticFullRestorePreview(f.root,lease,archiveName);
  const bytes=await readSyntheticRestoreArchiveEvidence(f.root,lease,selected.confirmation);
  const actual=await lstat(f.hardened,{bigint:true});
  const dir={dev:String(actual.dev),ino:String(actual.ino),uid:String(actual.uid),gid:String(actual.gid),mode:String(actual.mode)};
  const reservation=parseBackupRestorationReservation({kind:'restore-full',operationId:'c0d3d5c1-c734-41aa-b098-0f76e3888c16',
    ownerBootId:'c0d3d5c1-c734-41aa-b098-0f76e3888c17',apiBootId:bytes.bootId,contextKey:bytes.contextHash,expectedMovementContext:'b'.repeat(64),
    runtimeFingerprint:'c'.repeat(64),maintenanceFingerprint:'d'.repeat(64),keyExpectation:{kind:'existing',identity:bytes.key},
    directories:{root:dir,local:dir,hardened:dir,backups:dir,actual:dir,appState:dir,legacy:dir},
    source:{source:{label:archiveName,archive:bytes.archive,sidecar:bytes.sidecar},createdAt:'2026-12-26T12:00:00.000Z',
      sizeBytes:Number(bytes.archive.size),schemaVersion:4,verification:'authenticated_same_approved_runtime',
      ciphertextDigest:bytes.digest,manifestDigest:bytes.manifestHash,imageId:bytes.imageId,platform:bytes.platform},
    safetyBackup:'required_verified_before_restore'});
  const permit=Object.freeze(Object.create(null)),continuity=Object.freeze(Object.create(null)),paused=Object.freeze(Object.create(null));
  mocks.authority.mockImplementation(async(root,activeLease,candidate)=>{
    if(root!==f.root||activeLease!==lease||candidate!==permit)throw Error('wrong synthetic authority');
    return {reservation,selectedContinuity:continuity,pausedProof:paused};
  });
  mocks.source.mockImplementation(async(root,activeLease,owner,proof)=>{
    if(root!==f.root||activeLease!==lease||owner!==reservation.ownerBootId||proof!==continuity)throw Error('wrong synthetic source');
    await readSyntheticRestoreArchiveEvidence(f.root,lease,selected.confirmation);
  });
  mocks.during.mockImplementation(async(root,activeLease,candidate,stageProof)=>{
    if(root!==f.root||activeLease!==lease||candidate!==permit)throw Error('wrong synthetic authority');
    await assertCanonicalBackupStage(root,activeLease,stageProof);
    await readSyntheticRestoreArchiveEvidence(f.root,lease,selected.confirmation);
    await assertCanonicalBackupStage(root,activeLease,stageProof);
  });
  const receipts=new WeakMap<object,unknown>();
  mocks.safetyReceipt.mockImplementation(async(root,activeLease,owner,name)=>{
    if(root!==f.root||activeLease!==lease||owner!==reservation.ownerBootId)throw Error('wrong synthetic safety authority');
    const review=await prepareSyntheticFullRestorePreview(f.root,lease,name);
    const receipt=Object.freeze(Object.create(null));receipts.set(receipt,review.confirmation);
    return {receipt,preview:review.preview};
  });
  mocks.safetyDescribe.mockImplementation(async(root,activeLease,owner,receipt)=>{
    if(root!==f.root||activeLease!==lease||owner!==reservation.ownerBootId)throw Error('wrong synthetic safety authority');
    const safety=await readSyntheticRestoreArchiveEvidence(f.root,lease,receipts.get(receipt));
    return {source:{label:safety.archiveName,archive:safety.archive,sidecar:safety.sidecar},sizeBytes:Number(safety.archive.size),
      ciphertextDigest:safety.digest,manifestDigest:safety.manifestHash,imageId:safety.imageId,platform:safety.platform};
  });
  mocks.pair.mockImplementation(async(root,activeLease,candidate,receipt)=>{
    if(root!==f.root||activeLease!==lease||candidate!==permit)throw Error('wrong synthetic pair authority');
    await assertSyntheticRestoreArchivePair(f.root,lease,selected.confirmation,receipts.get(receipt));
  });
  return {permit,reservation};
}

describe.skipIf(process.platform!=='linux')('approved restore intent/planning storage (actual authority mocked only for synthetic file tests)',()=>{
  it('real production assertion rejects forged permit before any journal creation',async()=>{
    const f=await fixture();mocks.authority.mockImplementation(actualAuthority.assertApprovedRestoreOperationAuthority);
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(createApprovedRestoreJournal(f.root,lease,{})).rejects.toThrow();
      expect(await readdir(f.hardened)).not.toContain('.full-restore-journal');
    });
  });
  it('writes immutable selected-source intent and distinct planned safety name before any archive effect',async()=>{
    const f=await fixture(),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {permit,reservation}=await approvedSyntheticBinding(f,lease);
      const handle=await createApprovedRestoreJournal(f.root,lease,permit);
      expect(JSON.stringify(handle)).toBe('{}');
      const dir=join(f.hardened,'.full-restore-journal');
      const initial=await readFile(join(dir,'00-intent.json'));
      expect(await inspectApprovedRestoreJournal(f.root,lease,handle)).toMatchObject({phase:'intent',operationId:reservation.operationId,safety:null});
      await planApprovedRestoreSafety(f.root,lease,handle,safetyName);
      expect(await inspectApprovedRestoreJournal(f.root,lease,handle)).toMatchObject({phase:'safety-planned',safety:{name:safetyName,digest:null},installedData:'not-started'});
      expect(await readFile(join(dir,'00-intent.json'))).toEqual(initial);
      expect(await readdir(dir)).toEqual(['00-intent.json','01-safety-planned.json']);
      expect(await evidence(f)).toEqual(before);
      expect(await readdir(f.backups)).toEqual([archiveName,archiveName+'.sha256']);
      await expect(createApprovedRestoreJournal(f.root,lease,permit)).rejects.toThrow();
      await expect(planApprovedRestoreSafety(f.root,lease,handle,safetyName)).rejects.toThrow();
    });
  });
  it.each([false,true])('records authenticated safety pair and refuses late selected drift=%s',async lateDrift=>{
    const f=await fixture('installation'),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {permit,reservation}=await approvedSyntheticBinding(f,lease);
      const handle=await createApprovedRestoreJournal(f.root,lease,permit);
      await planApprovedRestoreSafety(f.root,lease,handle,safetyName);
      const key=await readOrInitializeStandaloneKey(f.root,lease,f.backups,f.keyFile,reservation.keyExpectation);
      try{
        const prepared=await prepareCanonicalBackupStage(f.root,lease,f.backups,async(work,stage)=>{
          const bundle=join(f.root,'fixture-source','personal-budget-backup');
          await writeFile(join(bundle,'actual-server-data','synthetic-volume'),'different current state',{mode:0o600});
          const tar=join(work,'safety.tar.gz'),encrypted=join(stage,safetyName);
          await execute('tar',['-czf',tar,'-C',join(f.root,'fixture-source'),'personal-budget-backup']);
          await encryptBackupFile(tar,encrypted,key.bytes);
          const digest=hash(await readFile(encrypted));
          await writeFile(encrypted+'.sha256',checksumSidecarContents(safetyName,digest),{mode:0o600});
          return {digest,manifestHash:hash(await readFile(join(bundle,'backup-manifest.json')))};
        });
        await recordApprovedRestorePrepared(f.root,lease,handle,prepared.stageProof,prepared.value,key);
        expect(await inspectApprovedRestoreJournal(f.root,lease,handle)).toMatchObject({phase:'safety-prepared',safetyStatus:'unknown'});
        const pair=await publishDurableBackupPair(f.root,lease,{stageName:prepared.stageName,archiveName:safetyName,expectedDigest:prepared.value.digest});
        await recordApprovedRestoreDurablePair(f.root,lease,handle,prepared.stageProof,pair,key);
        expect(await inspectApprovedRestoreJournal(f.root,lease,handle)).toMatchObject({phase:'safety-published',safetyStatus:'published-unverified'});
        expect(await lstat(join(f.backups,safetyName))).toMatchObject({nlink:2});
        await retireDurableBackupStage(f.root,lease,pair);
        if(lateDrift){
          const describe=mocks.safetyDescribe.getMockImplementation()!;
          mocks.safetyDescribe.mockImplementationOnce(async(...args)=>{
            const verified=await describe(...args);
            // Same ciphertext bytes, different immutable selected identity.
            await writeFile(f.archive,await readFile(f.archive));
            return verified;
          });
          await expect(verifyApprovedRestoreSafetyAfterPublication(f.root,lease,handle,key)).rejects.toThrow();
          const dir=join(f.hardened,'.full-restore-journal');
          expect(await readdir(dir)).not.toContain('04-safety-verified.json');
          expect(JSON.parse(await readFile(join(dir,'04-uncertain.json'),'utf8'))).toMatchObject({phase:'uncertain',safetyStatus:'published-unverified'});
          expect(await lstat(join(f.backups,safetyName))).toMatchObject({nlink:1});
          expect(await evidence(f)).toEqual(before);
          return;
        }
        await verifyApprovedRestoreSafetyAfterPublication(f.root,lease,handle,key);
        expect(await inspectApprovedRestoreJournal(f.root,lease,handle)).toMatchObject({phase:'safety-verified',safetyStatus:'verified',installedData:'not-started',runtime:'not-started'});
        expect(await lstat(join(f.backups,safetyName))).toMatchObject({nlink:1});
        expect(await evidence(f)).toEqual(before);
      }finally{key.bytes.fill(0);}
    });
  });
  it('rejects a fabricated prepared ciphertext digest and preserves the exact encrypted stage',async()=>{
    const f=await fixture('installation');
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {permit,reservation}=await approvedSyntheticBinding(f,lease);
      const handle=await createApprovedRestoreJournal(f.root,lease,permit);
      await planApprovedRestoreSafety(f.root,lease,handle,safetyName);
      const key=await readOrInitializeStandaloneKey(f.root,lease,f.backups,f.keyFile,reservation.keyExpectation);
      try{
        const prepared=await prepareCanonicalBackupStage(f.root,lease,f.backups,async(work,stage)=>{
          const tar=join(work,'safety.tar.gz'),encrypted=join(stage,safetyName);
          await execute('tar',['-czf',tar,'-C',join(f.root,'fixture-source'),'personal-budget-backup']);
          await encryptBackupFile(tar,encrypted,key.bytes);
          const digest=hash(await readFile(encrypted));
          await writeFile(encrypted+'.sha256',checksumSidecarContents(safetyName,digest),{mode:0o600});
          return {digest,manifestHash:f.manifestHash};
        });
        await expect(recordApprovedRestorePrepared(f.root,lease,handle,prepared.stageProof,{digest:'e'.repeat(64),manifestHash:f.manifestHash},key)).rejects.toThrow();
        expect(hash(await readFile(join(f.backups,prepared.stageName,safetyName)))).toBe(prepared.value.digest);
        await expect(lstat(join(f.backups,safetyName))).rejects.toMatchObject({code:'ENOENT'});
        await expect(recordApprovedRestorePrepared(f.root,lease,handle,prepared.stageProof,prepared.value,key)).rejects.toThrow();
      }finally{key.bytes.fill(0);}
    });
  });
  it('preserves interrupted exclusive plan record and never retries or creates a safety archive',async()=>{
    const f=await fixture(),before=await evidence(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const {permit}=await approvedSyntheticBinding(f,lease);
      const handle=await createApprovedRestoreJournal(f.root,lease,permit);
      let interrupted=false;
      vi.mocked(open).mockImplementation(async(path,flags,mode)=>{
        const file=await actualFs.open(path,flags,mode);
        if(String(path).endsWith('/01-safety-planned.json')&&!interrupted){
          interrupted=true;await file.writeFile('partial synthetic approved plan');await file.sync();await file.close();throw Error('interrupted');
        }
        return file;
      });
      await expect(planApprovedRestoreSafety(f.root,lease,handle,safetyName)).rejects.toThrow();
      expect(interrupted).toBe(true);
      await expect(planApprovedRestoreSafety(f.root,lease,handle,safetyName)).rejects.toThrow();
      expect(await readFile(join(f.hardened,'.full-restore-journal','01-safety-planned.json'),'utf8')).toBe('partial synthetic approved plan');
      expect(await evidence(f)).toEqual(before);
      expect(await readdir(f.backups)).toEqual([archiveName,archiveName+'.sha256']);
    });
  });
});
