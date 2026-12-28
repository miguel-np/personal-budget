import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import type { OwnedApiController } from '../../../scripts/maintenance-owned-children.mjs';
import { createApprovedRestoreAcceptanceAuthority, startOwnedApiWithVerifiedRestorePolicy } from '../../../scripts/maintenance-approved-restore-supervisor.js';

it('no ordinary installation or structural controller acquires fixture restore or policy startup authority',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'pb-dormant-owner-supervisor-')));
  try{
    const hardened=join(root,'.local','hardened');await mkdir(hardened,{recursive:true,mode:0o700});
    const start=vi.fn(async()=>null),api={state:'inert',start} as unknown as OwnedApiController;
    await expect(createApprovedRestoreAcceptanceAuthority(root)).rejects.toThrow();
    if(typeof process.getuid !== 'function' || typeof process.getgid !== 'function'){
      const enter=vi.fn(async()=>undefined);
      const before=await readdir(hardened);
      await expect(withActualRuntimeLockLease(root,enter)).rejects.toThrow('A real canonical runtime root is required for a live lease.');
      expect(enter).not.toHaveBeenCalled();expect(await readdir(hardened)).toEqual(before);
      expect(start).not.toHaveBeenCalled();
      return;
    }
    await withActualRuntimeLockLease(root,async lease=>{
      const before=await readdir(hardened);
      await expect(startOwnedApiWithVerifiedRestorePolicy(root,lease,api,'ordinary-owner',{kind:'observe-current'})).rejects.toThrow();
      expect(start).not.toHaveBeenCalled();expect(await readdir(hardened)).toEqual(before);
    });
    expect(await readdir(hardened)).toEqual([]);
  }finally{await rm(root,{recursive:true,force:true});}
});
