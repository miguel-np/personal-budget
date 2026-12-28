import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,expect,it} from 'vitest';
import {withActualRuntimeLockLease} from '../../../scripts/actual-runtime-lock.mjs';
import {readVerifiedRetiredRestorePolicy} from '../../../scripts/approved-restore-active-policy.js';
describe.skipIf(process.platform!=='linux')('active restored cache policy fixed-path boundary',()=>{
 it('ordinary absent policy is explicit and any partial cache or orphan history fails closed',async()=>{
  const root=await mkdtemp(join(tmpdir(),'pb-active-policy-test-')),hard=join(root,'.local','hardened');await mkdir(hard,{recursive:true,mode:0o700});
  try{await withActualRuntimeLockLease(root,async lease=>{
    expect(await readVerifiedRetiredRestorePolicy(root,lease)).toMatchObject({policy:{kind:'ordinary-existing'},history:null});
    const legacy=join(hard,'actual-api');await mkdir(legacy,{mode:0o700});
    await mkdir(join(legacy,'sdk-cache-v1'),{mode:0o700});await expect(readVerifiedRetiredRestorePolicy(root,lease)).rejects.toThrow();
    await rm(join(legacy,'sdk-cache-v1'),{recursive:true});await mkdir(join(hard,'.full-restore-history'),{mode:0o700});await expect(readVerifiedRetiredRestorePolicy(root,lease)).rejects.toThrow();
    await rm(join(hard,'.full-restore-history'),{recursive:true});await writeFile(join(legacy,'.personal-budget-restored-sdk-cache.json'),'{}\n',{mode:0o600});await expect(readVerifiedRetiredRestorePolicy(root,lease)).rejects.toThrow();
  });}finally{await rm(root,{recursive:true,force:true});}
 });
});
