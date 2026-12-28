import { readFile,mkdir,rm,writeFile,rename,readdir,lstat,symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { checksumSidecarContents } from '../../../scripts/backup-restore.js';
import { encryptBackupFile } from '../../../scripts/backup-encryption.js';
import { rehearseSyntheticRetentionAgeReview } from '../../../scripts/backup-retention-review.js';
import { archiveName,fixture,roots,execute,hash,noScratch } from './full-restore-fixture.js';

const candidate='personal-budget-20270201T120000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c13.tar.gz.enc';
const survivor='personal-budget-20261001T120000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c14.tar.gz.enc';
const now=Date.parse('2027-01-10T12:00:00.000Z');
async function pair(){
  const f=await fixture();
  const old=join(f.backups,candidate),fresh=join(f.backups,survivor);
  await rename(f.archive,old);await rename(f.archive+'.sha256',old+'.sha256');
  await writeFile(old+'.sha256',checksumSidecarContents(candidate,hash(await readFile(old))));
  const source=join(f.root,'fixture-source'),manifest=join(source,'personal-budget-backup','backup-manifest.json');
  const payload=JSON.parse(await readFile(manifest,'utf8')) as Record<string,unknown>;
  payload.createdAt='2027-01-09T12:00:00.000Z';
  await writeFile(manifest,JSON.stringify(payload)+'\n');
  const tar=join(source,'survivor.tar.gz');
  await execute('tar',['-czf',tar,'-C',source,'personal-budget-backup']);
  const key=await readFile(f.keyFile);try{await encryptBackupFile(tar,fresh,key);}finally{key.fill(0);}
  await writeFile(fresh+'.sha256',checksumSidecarContents(survivor,hash(await readFile(fresh))),{mode:0o600});
  return {...f,old,fresh};
}
async function bytes(f:Awaited<ReturnType<typeof pair>>){return Promise.all([f.old,f.old+'.sha256',f.fresh,f.fresh+'.sha256',f.keyFile].map(path=>readFile(path)));}
beforeEach(()=>{vi.stubEnv('DOCKER_HTTP_PROXY',undefined);vi.stubEnv('DOCKER_HTTPS_PROXY',undefined);});
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
describe.skipIf(process.platform!=='linux')('synthetic-only retention age review',()=>{
  it('uses authenticated creation dates rather than contradictory filenames and preserves both encrypted copies',async()=>{
    const f=await pair(),before=await bytes(f);
    await withActualRuntimeLockLease(f.root,async lease=>{
      expect(await rehearseSyntheticRetentionAgeReview(f.root,lease,candidate,survivor,now)).toEqual({kind:'synthetic-age-observed',candidateAge:'at-least-15-days',compatibleDistinctSurvivor:'authenticated',deletion:'not-authorized'});
      expect(await rehearseSyntheticRetentionAgeReview(f.root,lease,candidate,survivor,now-1)).toMatchObject({candidateAge:'under-15-days',deletion:'not-authorized'});
    });
    expect(await bytes(f)).toEqual(before);await noScratch(f);
  });
  it.each(['unknown','.deleting','pending','restore-history','last','tamper','same-name','wrong-key','future','symlink'] as const)('refuses %s without authorizing removal',async kind=>{
    const f=await pair();
    if(kind==='unknown')await writeFile(join(f.backups,'unknown'), 'synthetic',{mode:0o600});
    if(kind==='.deleting')await rename(f.old,f.old+'.deleting');
    if(kind==='pending')await mkdir(join(f.hardened,'.maintenance-journal'),{mode:0o700});
    if(kind==='restore-history')await mkdir(join(f.hardened,'.full-restore-history'),{mode:0o700});
    if(kind==='last')await rm(f.fresh);
    if(kind==='tamper'){const cipher=await readFile(f.fresh);cipher[32]=cipher[32]!^1;await writeFile(f.fresh,cipher);await writeFile(f.fresh+'.sha256',checksumSidecarContents(survivor,hash(cipher)));}
    if(kind==='wrong-key')await writeFile(f.keyFile,Buffer.alloc(32,1));
    if(kind==='symlink'){const held=join(f.root,'owned-fixture-ciphertext');await rename(f.old,held);await symlink(held,f.old);}
    const names=(await readdir(f.backups)).sort(),identities=await Promise.all(names.map(async name=>{const stat=await lstat(join(f.backups,name),{bigint:true});return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs];}));
    const keyBefore=await readFile(f.keyFile);
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(rehearseSyntheticRetentionAgeReview(f.root,lease,candidate,kind==='same-name'?candidate:survivor,kind==='future'?now-20*86400000:now)).rejects.toThrow();
    });
    expect((await readdir(f.backups)).sort()).toEqual(names);
    expect(await Promise.all(names.map(async name=>{const stat=await lstat(join(f.backups,name),{bigint:true});return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs];}))).toEqual(identities);
    expect(await readFile(f.keyFile)).toEqual(keyBefore);
    await noScratch(f);
  });
  it('does not accept an ordinary root or lease or an arbitrary path',async()=>{
    const f=await fixture();
    await expect(rehearseSyntheticRetentionAgeReview(f.root,{},archiveName,survivor,now)).rejects.toThrow();
    await withActualRuntimeLockLease(f.root,async lease=>{
      await expect(rehearseSyntheticRetentionAgeReview(f.root,lease,'../'+archiveName,survivor,now)).rejects.toThrow();
    });
  });
});
