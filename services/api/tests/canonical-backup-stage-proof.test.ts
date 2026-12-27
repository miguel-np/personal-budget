import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { prepareCanonicalBackupStage, assertCanonicalBackupStage } from '../../../scripts/actual-backup-work.js';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';

async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'pb-canonical-stage-proof-'));
  const hardened=join(root,'.local','hardened'),backups=join(hardened,'backups');
  await mkdir(backups,{recursive:true,mode:0o700});
  return {root,hardened,backups,cleanup:()=>rm(root,{recursive:true,force:true})};
}
describe.skipIf(process.platform!=='linux')('canonical owned backup-stage proof',()=>{
  it('proves only the exact stage and work identities, then only the retained stage after own cleanup',async()=>{
    const f=await fixture();let escaped:unknown;
    try{
      await withActualRuntimeLockLease(f.root,async lease=>{
        const result=await prepareCanonicalBackupStage(f.root,lease,f.backups,async(work,stage,proof)=>{
          expect(JSON.stringify(proof)).toBe('{}');
          await expect(assertCanonicalBackupStage(f.root,lease,proof)).resolves.toBeUndefined();
          await expect(assertCanonicalBackupStage(f.root,lease,{...proof})).rejects.toThrow();
          expect(basename(work)).toMatch(/^\.backup-work-/u);
          return basename(stage);
        });
        expect(result.stageName).toBe(result.value);
        escaped=result.stageProof;
        await expect(assertCanonicalBackupStage(f.root,lease,result.stageProof)).resolves.toBeUndefined();
        expect(await readdir(f.backups)).toEqual([result.stageName]);
        await mkdir(join(f.hardened,'.full-restore-review-foreign'),{mode:0o700});
        await expect(assertCanonicalBackupStage(f.root,lease,result.stageProof)).rejects.toThrow();
        await rm(join(f.hardened,'.full-restore-review-foreign'),{recursive:true});
        await expect(assertCanonicalBackupStage(f.root,lease,result.stageProof)).rejects.toThrow();
      });
      await expect(assertCanonicalBackupStage(f.root,{},escaped)).rejects.toThrow();
    }finally{await f.cleanup();}
  });
  it('fails closed on a copied/replaced stage directory identity and never removes it',async()=>{
    const f=await fixture();
    try{
      await withActualRuntimeLockLease(f.root,async lease=>{
        const result=await prepareCanonicalBackupStage(f.root,lease,f.backups,async()=>undefined);
        const stage=join(f.backups,result.stageName);
        await rename(stage,stage+'.preserved');
        await mkdir(stage,{mode:0o700});
        await expect(assertCanonicalBackupStage(f.root,lease,result.stageProof)).rejects.toThrow();
        expect((await readdir(f.backups)).sort()).toEqual([result.stageName,result.stageName+'.preserved'].sort());
      });
    }finally{await f.cleanup();}
  });
});
