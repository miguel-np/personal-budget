import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { withActualRuntimeLockLease } from '../../../scripts/actual-runtime-lock.mjs';
import { readBackupCreationFilesystem,readBackupCreationFilesystemUnderOwnerLease } from '../src/backup-creation-filesystem.js';

const roots:string[]=[];
const name='personal-budget-20261226T120000Z-c0d3d5c1-c734-41aa-b098-0f76e3888c03.tar.gz.enc';
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'pb-backup-creation-preflight-'));roots.push(root);
  const hardened=join(root,'.local','hardened'),backups=join(hardened,'backups'),actual=join(hardened,'actual-server-data');
  await mkdir(backups,{recursive:true,mode:0o700});
  for(const path of [actual,join(hardened,'app-state'),join(hardened,'actual-api')])await mkdir(path,{mode:0o700});
  await writeFile(join(actual,'synthetic-volume'),'private synthetic fixture only',{mode:0o600});
  return{root,hardened,backups,actual,key:join(hardened,'backup-key.bin')};
}
afterEach(async()=>await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true}))));
describe.skipIf(process.platform!=='linux')('read-only backup creation filesystem preflight',()=>{
  it('positively identifies missing key only in an empty private directory; creates no key or files',async()=>{
    const f=await fixture();const before=await readdir(f.hardened);
    const result=await readBackupCreationFilesystem(f.root);
    expect(result).toMatchObject({available:true,key:'will_create',keyExpectation:{kind:'absent',empty:true,backupDirectory:{dev:expect.any(String),ino:expect.any(String)}}});
    expect(await readdir(f.hardened)).toEqual(before);expect(await readdir(f.backups)).toEqual([]);
    await expect(readFile(f.key)).rejects.toMatchObject({code:'ENOENT'});
    expect(JSON.stringify(result)).not.toContain(f.root);
    await writeFile(join(f.backups,'unknown-private-file'),'synthetic',{mode:0o600});
    expect(await readBackupCreationFilesystem(f.root)).toEqual({available:false,reason:'key_unavailable'});
    await expect(readFile(f.key)).rejects.toMatchObject({code:'ENOENT'});
  });
  it('accepts a structurally private existing key and complete named pair without reading contents into evidence',async()=>{
    const f=await fixture(),secret=Buffer.alloc(32,7);
    await writeFile(f.key,secret,{mode:0o600});
    await writeFile(join(f.backups,name),'synthetic encrypted fixture',{mode:0o600});
    await writeFile(join(f.backups,name+'.sha256'),'synthetic sidecar fixture',{mode:0o600});
    expect(await readBackupCreationFilesystem(f.root)).toMatchObject({available:true,key:'existing',keyExpectation:{kind:'existing',identity:{size:'32',nlink:'1',dev:expect.any(String),ino:expect.any(String),mtimeNs:expect.any(String),ctimeNs:expect.any(String)}}});
    expect(await readFile(f.key)).toEqual(secret);
    await rm(join(f.backups,name+'.sha256'));
    expect(await readBackupCreationFilesystem(f.root)).toEqual({available:false,reason:'maintenance_pending'});
  });
  it('only a real approved owned lease may inspect under the exact runtime lock; ordinary lease cannot bypass',async()=>{
    const f=await fixture();
    await withActualRuntimeLockLease(f.root,async lease=>{
      expect(await readBackupCreationFilesystem(f.root)).toEqual({available:false,reason:'maintenance_pending'});
      expect(await readBackupCreationFilesystemUnderOwnerLease(f.root,lease,randomUUID())).toEqual({available:false,reason:'owner_unverified'});
    });
    expect(await readBackupCreationFilesystemUnderOwnerLease(f.root,{},randomUUID())).toEqual({available:false,reason:'owner_unverified'});
  });
  it.each(['mode','length','symlink','stage','lock','recovery','restore-journal','preserved-root','space','directory'])('fails closed on %s and leaves contents untouched',async kind=>{
    const f=await fixture();
    if(kind==='mode'){await writeFile(f.key,Buffer.alloc(32),{mode:0o600});await chmod(f.key,0o644);}
    if(kind==='length')await writeFile(f.key,Buffer.alloc(31),{mode:0o600});
    if(kind==='symlink'){await writeFile(join(f.hardened,'foreign'),Buffer.alloc(32),{mode:0o600});await symlink(join(f.hardened,'foreign'),f.key);}
    if(kind==='stage')await mkdir(join(f.backups,'.backup-stage-abcdef'),{mode:0o700});
    if(kind==='lock')await writeFile(join(f.hardened,'.runtime-operation.lock'),'synthetic',{mode:0o600});
    if(kind==='recovery')await writeFile(join(f.hardened,'.runtime-owner-recovery.json'),'synthetic',{mode:0o600});
    if(kind==='restore-journal')await mkdir(join(f.hardened,'.full-restore-journal'),{mode:0o700});
    if(kind==='preserved-root')await mkdir(join(f.hardened,'.full-restore-preserved-synthetic'),{mode:0o700});
    if(kind==='space')await truncate(join(f.actual,'synthetic-volume'),1024*1024*1024*1024);
    if(kind==='directory')await chmod(f.backups,0o755);
    const reason=['mode','length','symlink'].includes(kind)?'key_unavailable':['stage','lock','recovery','restore-journal','preserved-root'].includes(kind)?'maintenance_pending':kind==='space'?'space_unavailable':'unsupported';
    expect(await readBackupCreationFilesystem(f.root)).toEqual({available:false,reason});
  });
});
