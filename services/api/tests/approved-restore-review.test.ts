import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withActualRuntimeLockLease, claimSyntheticKernelRuntimeOwner, withSyntheticKernelOwnedRuntimeLockLease, abandonKernelRuntimeOwner, type ApprovedRuntimeOwner } from '../../../scripts/actual-runtime-lock.mjs';
import { acquireSyntheticOwnerKernelGuard } from '../../../scripts/maintenance-owner-kernel-lease.mjs';
import { assertOwnedApiRestoreReviewIdentity, type OwnedApiController, type OwnedFrontendController } from '../../../scripts/maintenance-owned-children.mjs';
import { createApprovedRestoreReviewLedger, assertApprovedRestoreOperationAuthority } from '../../../scripts/approved-restore-review.js';

describe.skipIf(process.platform!=='linux')('dormant actual restore review authority refuses ordinary locks and forged controller evidence',()=>{
  it('cannot issue selections or operation authority with a structural API controller or ordinary lease',async()=>{
    const root=await mkdtemp(join(tmpdir(),'pb-restore-parent-review-'));
    try{
      const backups=join(root,'.local','hardened','backups');await mkdir(backups,{recursive:true,mode:0o700});
      const archive='personal-budget-20261226T120000Z-'+randomUUID()+'.tar.gz.enc';
      await writeFile(join(backups,archive),'synthetic bytes',{mode:0o600});
      const ownerBootId=randomUUID(),apiBootId=randomUUID();
      const api=Object.freeze({state:'ready',capability:{bootId:apiBootId}}) as unknown as OwnedApiController;
      const frontend=Object.freeze({state:'open'}) as unknown as OwnedFrontendController;
      const ledger=createApprovedRestoreReviewLedger(root,ownerBootId,api,frontend);
      expect(()=>assertOwnedApiRestoreReviewIdentity(api,ownerBootId)).toThrow();
      await withActualRuntimeLockLease(root,async lease=>{
        await expect(ledger.listSelections(lease)).rejects.toThrow();
        await expect(ledger.prepareReview(lease,{kind:'restore-full',operationId:randomUUID(),archiveSelectionId:randomUUID(),
          contextKey:'a'.repeat(64),expectedMovementContext:'b'.repeat(64)},{})).rejects.toThrow();
        await expect(assertApprovedRestoreOperationAuthority(root,lease,{})).rejects.toThrow();
      });
      expect(await readdir(backups)).toEqual([archive]);expect(await readFile(join(backups,archive),'utf8')).toBe('synthetic bytes');
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it('refuses the genuine synthetic kernel-owned lease and cannot convert it to a production restore permit',async()=>{
    const root=await mkdtemp(join(tmpdir(),'pb-owner-kernel-'));
    const parent={},ownerBootId=randomUUID(),apiBootId=randomUUID();
    let owner:ApprovedRuntimeOwner|undefined;
    try{
      const hardened=join(root,'.local','hardened');
      await mkdir(join(hardened,'backups'),{recursive:true,mode:0o700});
      await writeFile(join(hardened,'.runtime-owner-kernel-fixture'),'personal-budget-synthetic-owner-kernel-v2\n',{mode:0o600});
      owner=await withActualRuntimeLockLease(root,async lease=>{
        const guard=await acquireSyntheticOwnerKernelGuard(root,lease);
        return claimSyntheticKernelRuntimeOwner(root,lease,parent,guard,{ownerBootId,imageId:'sha256:'+'1'.repeat(64),platform:'linux/amd64',ports:{api:3000,frontend:4173,private:46231}});
      });
      const api=Object.freeze({state:'ready',capability:{bootId:apiBootId}}) as unknown as OwnedApiController;
      const frontend=Object.freeze({state:'open'}) as unknown as OwnedFrontendController;
      const ledger=createApprovedRestoreReviewLedger(root,ownerBootId,api,frontend);
      await withSyntheticKernelOwnedRuntimeLockLease(root,owner,parent,async lease=>{
        await expect(ledger.listSelections(lease)).rejects.toThrow();
        await expect(ledger.acceptUnderFreshLease(lease,{} as never,{} as never,{})).rejects.toThrow();
        await expect(assertApprovedRestoreOperationAuthority(root,lease,{})).rejects.toThrow();
      });
      expect(await readdir(join(hardened,'backups'))).toEqual([]);
    }finally{
      if(owner)await abandonKernelRuntimeOwner(root,owner,parent);
      await rm(root,{recursive:true,force:true});
    }
  });

});
