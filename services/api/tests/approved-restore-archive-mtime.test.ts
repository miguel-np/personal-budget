import { lstat,rm,utimes,type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import type * as RuntimeLock from '../../../scripts/actual-runtime-lock.mjs';
import { assertActualRuntimeLockHeld,withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { prepareApprovedSelectedSourceReceipt,redeemApprovedSelectedSourceReceipt,describeApprovedSelectedSourceReceipt } from '../../../scripts/full-restore-preflight.js';
import { resolveApprovedRuntimeForHost } from '../../../scripts/actual-runtime-preflight.js';
import { matchesHeldArchiveInventoryMetadata,openFixedArchivePair } from '../../../scripts/canonical-archive-source.js';
import { closeRotationHandles,fdPath,openMaintenanceParents,privateDirectory } from '../../../scripts/maintenance-rotation-files.js';
import { readBackupInventory } from '../src/backup-inventory.js';
import { archiveName,context,date,evidence,fixture,noScratch,roots } from './full-restore-fixture.js';

const h=vi.hoisted(()=>({observeOwner:vi.fn()}));
vi.mock('../../../scripts/actual-runtime-lock.mjs',async original=>({...await original<typeof RuntimeLock>(),assertApprovedRuntimeOwnerLease:h.observeOwner}));
beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
async function setup(){
  const f=await fixture(),runtime=await resolveApprovedRuntimeForHost(f.root);
  const owner=Object.freeze({ownerBootId:context.bootId,imageId:runtime.identity.imageId,platform:runtime.identity.platform});
  // Only outer owner proof is a contract double. Every archive input,
  // descriptor, AES/GCM/manifest and ordinary live lease is real synthetic.
  h.observeOwner.mockImplementation(async(root:string,lease:unknown,boot:string)=>{
    expect(root).toBe(f.root);expect(boot).toBe(owner.ownerBootId);
    await assertActualRuntimeLockHeld(root,lease);return owner;
  });
  return f;
}
async function setTime(path:string,fractionSeconds:number,expected:string){
  const value=1_798_400_342+fractionSeconds;
  await utimes(path,value,value);
  const before=await lstat(path,{bigint:true});
  expect((await lstat(path)).mtime.toISOString()).toBe(expected);
  return before.mtimeNs;
}
describe.skipIf(process.platform!=='linux')('authenticated selected archive display timestamp (real encrypted synthetic fixture)',()=>{
  it.each([
    {fraction:.00025,expected:'2026-12-27T19:39:02.000Z'},
    {fraction:.00075,expected:'2026-12-27T19:39:02.001Z'},
    {fraction:.99975,expected:'2026-12-27T19:39:03.000Z'},
  ])('matches inventory without losing exact ns identity at sub-ms fraction $fraction',async({fraction,expected})=>{
    const f=await setup(),mtimeNs=await setTime(f.archive,fraction,expected),before=await evidence(f);
    expect((await readBackupInventory(f.root)).entries.find(row=>row.label===archiveName)?.modifiedAt).toBe(expected);
    const receipt=await withActualRuntimeLockLease(f.root,async lease=>{
      const result=await prepareApprovedSelectedSourceReceipt(f.root,lease,context.bootId,archiveName);
      expect(result.preview).toMatchObject({createdAt:date,sizeBytes:before[0]!.length});
      const source=await describeApprovedSelectedSourceReceipt(f.root,lease,context.bootId,result.receipt);
      expect(source.source.archive.mtimeNs).toBe(String(mtimeNs));return result.receipt;
    });
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(redeemApprovedSelectedSourceReceipt(f.root,lease,context.bootId,receipt)).resolves.toBeDefined();
    });
    expect(h.observeOwner).toHaveBeenCalled();expect(await evidence(f)).toEqual(before);await noScratch(f);
  });
  it('rejects same displayed millisecond with changed exact ns at fresh-lease readback',async()=>{
    const f=await setup(),expected='2026-12-27T19:39:02.000Z';
    const oldNs=await setTime(f.archive,.000125,expected),before=await evidence(f);
    const receipt=await withActualRuntimeLockLease(f.root,async lease=>(await prepareApprovedSelectedSourceReceipt(f.root,lease,context.bootId,archiveName)).receipt);
    const newNs=await setTime(f.archive,.00025,expected);
    expect(newNs).not.toBe(oldNs);expect((await readBackupInventory(f.root)).entries[0]?.modifiedAt).toBe(expected);
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(redeemApprovedSelectedSourceReceipt(f.root,lease,context.bootId,receipt)).rejects.toThrow();
      await expect(redeemApprovedSelectedSourceReceipt(f.root,lease,context.bootId,receipt)).rejects.toThrow();
    });
    expect(await evidence(f)).toEqual(before);await noScratch(f);
  });
  it('shared retained-inventory projection matches exact held descriptors but rejects same-display drift',async()=>{
    const f=await setup(),display='2026-12-27T19:39:02.001Z',before=await evidence(f);
    const oldNs=await setTime(f.archive,.00075,display);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const handles:FileHandle[]=[];
      try{
        const parents=await openMaintenanceParents(f.root,lease,handles);
        const backups=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),join(parents.hardened.canonical,'backups'),handles);
        const {archive}=await openFixedArchivePair(parents,backups,archiveName,BigInt(Number.MAX_SAFE_INTEGER),handles);
        const entry=(await readBackupInventory(f.root)).entries.find(row=>row.label===archiveName)!;
        expect(entry.modifiedAt).toBe(display);
        await expect(matchesHeldArchiveInventoryMetadata(archive,entry)).resolves.toBe(true);
        await expect(matchesHeldArchiveInventoryMetadata(archive,{...entry,sizeBytes:entry.sizeBytes+1})).resolves.toBe(false);
        await expect(matchesHeldArchiveInventoryMetadata(archive,{...entry,modifiedAt:'2026-12-27T19:39:02.000Z'})).resolves.toBe(false);
        const changedNs=await setTime(f.archive,.0009,display);expect(changedNs).not.toBe(oldNs);
        await expect(matchesHeldArchiveInventoryMetadata(archive,entry)).rejects.toThrow();
      }finally{await closeRotationHandles(handles);}
    });
    expect(await evidence(f)).toEqual(before);await noScratch(f);
  });

});
