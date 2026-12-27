import { mkdtemp,mkdir,readdir,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect,it,vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { prepareApprovedRestorePrebindDispatch } from '../../../scripts/approved-restore-prebind-dispatch.js';

it('rejects a structural permit and ordinary owner lease before any prebind phase or file mutation',async()=>{
  const root=await mkdtemp(join(tmpdir(),'pb-dormant-prebind-authority-'));
  try{
    const hardened=join(root,'.local','hardened');await mkdir(hardened,{recursive:true,mode:0o700});
    const report=vi.fn(async()=>undefined);
    await withActualRuntimeLockLease(root,async lease=>{
      const before=await readdir(hardened);
      await expect(prepareApprovedRestorePrebindDispatch(root,lease,Object.freeze({}),report)).rejects.toThrow();
      expect(await readdir(hardened)).toEqual(before);expect(report).not.toHaveBeenCalled();
    });
  }finally{await rm(root,{recursive:true,force:true});}
});
