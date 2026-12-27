import { mkdtemp,mkdir,rm,readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe,it,expect } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { observeApprovedRetentionForAcceptance } from '../../../scripts/approved-retention-acceptance.js';

const owner='12345678-1234-4234-8234-123456789abc',api='22345678-1234-4234-8234-123456789abc';
const candidate='personal-budget-20261226T120000Z-32345678-1234-4234-8234-123456789abc.tar.gz.enc';
const survivor='personal-budget-20261226T120100Z-42345678-1234-4234-8234-123456789abc.tar.gz.enc';
describe.skipIf(process.platform!=='linux')('approved retention acceptance guard',()=>{
  it('refuses an ordinary exact central lease and a forged lease before opening any archive',async()=>{
    const root=await mkdtemp(join(tmpdir(),'pb-retention-ordinary-'));
    try{
      const hard=join(root,'.local','hardened');await mkdir(join(hard,'backups'),{recursive:true,mode:0o700});
      await expect(observeApprovedRetentionForAcceptance(root,{},owner,api,candidate,survivor)).rejects.toThrow();
      await withActualRuntimeLockLease(root,async lease=>{
        await expect(observeApprovedRetentionForAcceptance(root,lease,owner,api,candidate,survivor)).rejects.toThrow();
      });
      expect(await readdir(join(hard,'backups'))).toEqual([]);
      expect(await readdir(hard)).toEqual(['backups']);
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
