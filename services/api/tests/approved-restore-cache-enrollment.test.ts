import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import type {FileHandle} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {withActualRuntimeLockLease} from '../../../scripts/actual-runtime-lock.mjs';
import {captureFixedRestoreRoots,openFixedRestoreRoots} from '../../../scripts/restore-physical-roots.js';
import {openMaintenanceParents,closeRotationHandles} from '../../../scripts/maintenance-rotation-files.js';
import {prepareApprovedRestoreCacheEnrollment,assertApprovedRestoreCacheEnrollment,type CacheEnrollmentScope} from '../../../scripts/approved-restore-cache-enrollment.js';
import type * as Continuation from "../../../scripts/approved-restore-cache-continuation.js";
const seam=vi.hoisted(()=>({complete:vi.fn(),authority:vi.fn(),journal:vi.fn(),prepare:vi.fn(),check:vi.fn()}));
vi.mock('../../../scripts/approved-restore-root-move.js',()=>({assertApprovedRestoreCompletedSwitch:seam.complete}));
vi.mock('../../../scripts/approved-restore-review.js',()=>({assertApprovedRestoreOperationAuthority:seam.authority}));
vi.mock('../../../scripts/approved-restore-journal.js',()=>({inspectApprovedRestoreJournal:seam.journal}));
vi.mock('../../../scripts/approved-restore-journal-record.js',()=>({encodeApprovedRestoreRecord:(value:unknown)=>JSON.stringify(value)+'\n'}));
vi.mock('../../../scripts/approved-restore-cache-continuation.js',()=>({prepareApprovedRestoreCacheContinuation:seam.prepare,assertApprovedRestoreCacheContinuation:seam.check}));
const roots:string[]=[];afterEach(async()=>{vi.resetAllMocks();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const operationId='11111111-1111-4111-8111-111111111111',ownerBootId='22222222-2222-4222-8222-222222222222',apiBootId='33333333-3333-4333-8333-333333333333';
async function fixture(fn:(scope:CacheEnrollmentScope,hardened:string)=>Promise<void>){
  const root=await mkdtemp(join(tmpdir(),'pb-cache-enrollment-test-'));roots.push(root);const hardened=join(root,'.local','hardened');
  await mkdir(hardened,{recursive:true,mode:0o700});
  for(const name of ['actual-server-data','app-state','actual-api']){await mkdir(join(hardened,name),{mode:0o700});await writeFile(join(hardened,name,'synthetic.json'),'{}',{mode:0o600});}
  await withActualRuntimeLockLease(root,async lease=>{
    const handles:FileHandle[]=[];
    try{
      const p=await openMaintenanceParents(root,lease,handles),a=await openFixedRestoreRoots(p.hardened,handles),actual=await captureFixedRestoreRoots(a,p.hardened.info.dev);
      const complete={live:actual.witness,preserved:actual.witness,stageEmpty:true,parentsSynced:true,sdkCache:'pristine-confirmed'};
      seam.complete.mockResolvedValue(complete);seam.authority.mockResolvedValue({reservation:{operationId}});seam.journal.mockResolvedValue({phase:'install-verified',switchProgress:{completion:complete},operationId,ownerBootId,apiBootId});seam.prepare.mockResolvedValue({});seam.check.mockResolvedValue(undefined);
    }finally{await closeRotationHandles(handles);}
    await fn([root,lease,{},{},{},{},{},{}],hardened);
  });
}
describe.skipIf(process.platform!=='linux')('cache enrollment filesystem with synthetic authority only',()=>{
  it('creates exactly one empty private cache, durable records, no PB changes and no replay',()=>fixture(async(scope,hard)=>{
    const proof=await prepareApprovedRestoreCacheEnrollment(...scope),observed=await assertApprovedRestoreCacheEnrollment(...scope,proof);
    expect(observed.cacheName).toBe('sdk-cache-v1');expect(await readdir(join(hard,'actual-api','sdk-cache-v1'))).toEqual([]);expect(await readFile(join(hard,'app-state','synthetic.json'),'utf8')).toBe('{}');
    const prefix='.full-restore-preserved-cache-'+operationId;expect((await readdir(hard)).filter(name=>name.startsWith(prefix))).toEqual([prefix+'.created.json',prefix+'.intent.json']);
    await expect(prepareApprovedRestoreCacheEnrollment(...scope)).rejects.toThrow();await expect(assertApprovedRestoreCacheEnrollment(...scope,{})).rejects.toThrow();
  }));
  it('unavailable real continuation refuses before creating marker or cache',()=>fixture(async(scope,hard)=>{
    const real=await vi.importActual<typeof Continuation>('../../../scripts/approved-restore-cache-continuation.js');seam.prepare.mockImplementation(real.prepareApprovedRestoreCacheContinuation);
    await expect(prepareApprovedRestoreCacheEnrollment(...scope)).rejects.toThrow();expect(await readdir(join(hard,'actual-api'))).toEqual(['synthetic.json']);expect((await readdir(hard)).some(n=>n.includes('preserved-cache'))).toBe(false);
  }));
  it('failed post-intent continuation retains intent and never creates cache',()=>fixture(async(scope,hard)=>{
    seam.check.mockRejectedValueOnce(Error('synthetic hold'));await expect(prepareApprovedRestoreCacheEnrollment(...scope)).rejects.toThrow();expect(await readdir(join(hard,'actual-api'))).toEqual(['synthetic.json']);expect((await readdir(hard)).some(n=>n.endsWith('.intent.json'))).toBe(true);await expect(prepareApprovedRestoreCacheEnrollment(...scope)).rejects.toThrow();
  }));
  it('new child or marker drift revokes proof',()=>fixture(async(scope,hard)=>{
    const proof=await prepareApprovedRestoreCacheEnrollment(...scope);await writeFile(join(hard,'actual-api','sdk-cache-v1','unexpected'),'no',{mode:0o600});await expect(assertApprovedRestoreCacheEnrollment(...scope,proof)).rejects.toThrow();await rm(join(hard,'actual-api','sdk-cache-v1','unexpected'));await expect(assertApprovedRestoreCacheEnrollment(...scope,proof)).rejects.toThrow();
  }));
});
