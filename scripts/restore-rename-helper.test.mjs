import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile, chmod, symlink, unlink, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { withActualRuntimeLockLease } from './actual-runtime-lock.mjs';

const native=process.platform==='linux'&&['x64','arm64'].includes(process.arch)&&Boolean(process.getuid?.())&&Boolean(process.getgid?.());
const moduleUrl=new URL('./restore-rename-helper.mjs',import.meta.url);
async function helper(){
  const api=await import(moduleUrl.href).catch(error=>{
    if(error?.code==='ERR_MODULE_NOT_FOUND'&&error.url===moduleUrl.href)return null;
    throw error;
  });
  assert.ok(api,'Fixed native helper provenance verifier is not implemented.');
  return api;
}
async function fixture(t){
  const root=await mkdtemp(join(await realpath(tmpdir()),'pb-owner-kernel-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const local=join(root,'.local'),hardened=join(local,'hardened');
  await mkdir(local,{mode:0o700});await mkdir(hardened,{mode:0o700});
  await writeFile(join(hardened,'.runtime-owner-kernel-fixture'),'personal-budget-synthetic-owner-kernel-v2\n',{mode:0o600});
  return {root,local,hardened};
}
async function artifact(f){
  const names=(await readdir(f.local)).filter(name=>name.startsWith('.restore-native-helper-'));
  assert.equal(names.length,1);
  const dir=join(f.local,names[0]);
  assert.equal((await lstat(dir)).mode&0o777,0o700);
  const binary=join(dir,'restore-rename-noreplace');
  const stat=await lstat(binary);
  assert.ok(stat.isFile()&&!stat.isSymbolicLink());
  assert.equal(stat.mode&0o777,0o500);
  assert.equal(stat.nlink,1);
  return {dir,binary};
}
test('production compiler prerequisite rejects mapped system ownership and positively checks native package ownership',{skip:!native,timeout:30_000},async()=>{
  const api=await helper(),gcc=await lstat(await realpath('/usr/bin/gcc'));
  if(gcc.uid!==0)await assert.rejects(api.assertRestoreRenameCompilerPrerequisite(),/prerequisite/i);
  else await api.assertRestoreRenameCompilerPrerequisite();
});
test('synthetic compile is private, branded and cannot authorize production proof',{skip:!native,timeout:45_000},async t=>{
  const api=await helper(),f=await fixture(t);
  await assert.rejects(api.prepareSyntheticRestoreRenameHelper(f.root,{}));
  await withActualRuntimeLockLease(f.root,async lease=>{
    const token=await api.prepareSyntheticRestoreRenameHelper(f.root,lease);
    const files=await artifact(f);
    await api.verifySyntheticRestoreRenameHelper(f.root,lease,token);
    await assert.rejects(api.verifyApprovedRestoreRenameHelper(f.root,lease,token));
    await assert.rejects(api.verifySyntheticRestoreRenameHelper(f.root,lease,{}));
    await api.releaseSyntheticRestoreRenameHelper(f.root,lease,token);
    await assert.rejects(lstat(files.dir),{code:'ENOENT'});
    await assert.rejects(api.verifySyntheticRestoreRenameHelper(f.root,lease,token));
  });
});
for(const change of ['changed-bytes','symlink','missing']){
  test('native helper proof rejects '+change+' and preserves uncertain artifact',{skip:!native,timeout:45_000},async t=>{
    const api=await helper(),f=await fixture(t);
    await withActualRuntimeLockLease(f.root,async lease=>{
      const token=await api.prepareSyntheticRestoreRenameHelper(f.root,lease);
      const {binary}=await artifact(f);
      if(change==='changed-bytes'){
        await chmod(binary,0o700);
        await writeFile(binary,'synthetic replacement',{mode:0o700});
        await chmod(binary,0o500);
      }else{
        await unlink(binary);
        if(change==='symlink')await symlink('/usr/bin/gcc',binary);
      }
      await assert.rejects(api.verifySyntheticRestoreRenameHelper(f.root,lease,token));
      await assert.rejects(api.releaseSyntheticRestoreRenameHelper(f.root,lease,token));
      if(change==='missing')await assert.rejects(lstat(binary),{code:'ENOENT'});
      else await lstat(binary);
    });
  });
}
test('synthetic compiler entry requires exact private fixture marker and live lease before creating any artifact',{skip:!native,timeout:45_000},async t=>{
  const api=await helper(),f=await fixture(t);
  await unlink(join(f.hardened,'.runtime-owner-kernel-fixture'));
  await withActualRuntimeLockLease(f.root,async lease=>{
    await assert.rejects(api.prepareSyntheticRestoreRenameHelper(f.root,lease));
    assert.deepEqual(await readdir(f.local),['hardened']);
  });
});

async function moveFixture(f){
  const operationId=randomUUID();
  const review=join(f.hardened,'.full-restore-review-'+operationId),preserved=join(f.hardened,'.full-restore-preserved-'+operationId);
  const old=join(f.hardened,'actual-server-data'),staged=join(review,'staged-actual'),retained=join(preserved,'actual-server-data');
  for(const path of [review,preserved,old,staged])await mkdir(path,{mode:0o700});
  await writeFile(join(old,'sentinel'),'old synthetic',{mode:0o600});
  await writeFile(join(staged,'sentinel'),'new synthetic',{mode:0o600});
  return {operationId,old,staged,retained};
}
async function identity(path){
  const info=await lstat(path,{bigint:true});
  return {dev:String(info.dev),ino:String(info.ino)};
}
test('held branded helper executes only exact synthetic staged and preserved roots',{skip:!native,timeout:45_000},async t=>{
  const api=await helper(),f=await fixture(t);
  assert.equal(typeof api.executeSyntheticRestoreRenameHelper,'function','Held descriptor execution is not implemented.');
  await withActualRuntimeLockLease(f.root,async lease=>{
    const token=await api.prepareSyntheticRestoreRenameHelper(f.root,lease);
    const dirs=await moveFixture(f);
    const old=await identity(dirs.old),fresh=await identity(dirs.staged);
    const request={operationId:dirs.operationId,kind:'actual',transition:'preserve',source:old};
    await assert.rejects(api.executeSyntheticRestoreRenameHelper(f.root,lease,{},request));
    await assert.rejects(api.executeSyntheticRestoreRenameHelper(f.root,lease,token,{...request,path:'other'}));
    assert.deepEqual(await identity(dirs.old),old);
    assert.equal(await api.executeSyntheticRestoreRenameHelper(f.root,lease,token,request),0);
    assert.deepEqual(await identity(dirs.retained),old);
    assert.equal(await api.executeSyntheticRestoreRenameHelper(f.root,lease,token,{...request,transition:'install',source:fresh}),0);
    assert.deepEqual(await identity(dirs.old),fresh);
    await assert.rejects(lstat(dirs.staged),{code:'ENOENT'});
    assert.equal(await readFile(join(dirs.retained,'sentinel'),'utf8'),'old synthetic');
    assert.equal(await readFile(join(dirs.old,'sentinel'),'utf8'),'new synthetic');
    await api.releaseSyntheticRestoreRenameHelper(f.root,lease,token);
  });
});
test('held helper collision never overwrites current live root or loses stage',{skip:!native,timeout:45_000},async t=>{
  const api=await helper(),f=await fixture(t);
  assert.equal(typeof api.executeSyntheticRestoreRenameHelper,'function','Held descriptor execution is not implemented.');
  await withActualRuntimeLockLease(f.root,async lease=>{
    const token=await api.prepareSyntheticRestoreRenameHelper(f.root,lease);
    const dirs=await moveFixture(f);
    const old=await identity(dirs.old),fresh=await identity(dirs.staged);
    const request={operationId:dirs.operationId,kind:'actual',transition:'install',source:fresh};
    assert.equal(await api.executeSyntheticRestoreRenameHelper(f.root,lease,token,request),10);
    assert.deepEqual(await identity(dirs.old),old);
    assert.deepEqual(await identity(dirs.staged),fresh);
    assert.equal(await readFile(join(dirs.old,'sentinel'),'utf8'),'old synthetic');
    await api.releaseSyntheticRestoreRenameHelper(f.root,lease,token);
  });
});

test('release preserves an unexpected replacement appearing between two verified artifact removals',{skip:!native,timeout:45_000},async t=>{
  const api=await helper(),f=await fixture(t);
  await withActualRuntimeLockLease(f.root,async lease=>{
    const token=await api.prepareSyntheticRestoreRenameHelper(f.root,lease);
    const {dir,binary}=await artifact(f),originalUnlink=fsPromises.unlink;
    let replaced=false;
    fsPromises.unlink=async path=>{
      await originalUnlink(path);
      if(!replaced&&basename(String(path))==='restore-rename-noreplace.c'){
        replaced=true;
        await originalUnlink(binary);
        await writeFile(binary,'foreign synthetic artifact',{flag:'wx',mode:0o600});
      }
    };
    syncBuiltinESMExports();
    try{await assert.rejects(api.releaseSyntheticRestoreRenameHelper(f.root,lease,token));}
    finally{fsPromises.unlink=originalUnlink;syncBuiltinESMExports();}
    assert.equal(replaced,true);
    assert.equal(await readFile(binary,'utf8'),'foreign synthetic artifact');
    assert.ok((await lstat(dir)).isDirectory());
    await assert.rejects(api.verifySyntheticRestoreRenameHelper(f.root,lease,token));
  });
});

async function fullDirectoryIdentity(path){
  const info=await lstat(path,{bigint:true});
  return {dev:String(info.dev),ino:String(info.ino),uid:String(info.uid),gid:String(info.gid),mode:String(info.mode)};
}
async function fixtureReceipt(f,dirs,action){
  return Object.freeze({operationId:dirs.operationId,action,root:'actual',
    source:await identity(action==='preserve'?dirs.old:dirs.staged),
    hardenedRootIdentity:await fullDirectoryIdentity(f.hardened),
    stageRootIdentity:await fullDirectoryIdentity(dirname(dirs.staged)),
    preservedRootIdentity:await fullDirectoryIdentity(dirname(dirs.retained))});
}
test('approved native execution accepts neither synthetic artifact nor invented result authority',{skip:!native,timeout:45_000},async t=>{
  const api=await helper(),f=await fixture(t);
  assert.equal(typeof api.executeApprovedRestoreRenameHelper,'function','Approved native execution boundary is not implemented.');
  assert.equal(typeof api.assertApprovedRestoreRenameResult,'function');
  await withActualRuntimeLockLease(f.root,async lease=>{
    const token=await api.prepareSyntheticRestoreRenameHelper(f.root,lease),dirs=await moveFixture(f);
    const receipt=await fixtureReceipt(f,dirs,'preserve'),old=await identity(dirs.old);
    const permit=Object.freeze({}),journal=Object.freeze({}),intent=Object.freeze({});
    await assert.rejects(api.executeApprovedRestoreRenameHelper(f.root,lease,token,permit,journal,intent));
    await assert.rejects(api.executeApprovedRestoreRenameHelper(f.root,lease,{},permit,journal,receipt));
    await assert.rejects(api.assertApprovedRestoreRenameResult(f.root,lease,token,permit,journal,intent,{}));
    assert.deepEqual(await identity(dirs.old),old);
    await assert.rejects(lstat(dirs.retained),{code:'ENOENT'});
    await api.releaseSyntheticRestoreRenameHelper(f.root,lease,token);
  });
});
test('synthetic receipt exercises exact projected parent identities and native staged mapping without production authority',{skip:!native,timeout:45_000},async t=>{
  const api=await helper(),f=await fixture(t);
  assert.equal(typeof api.executeSyntheticRestoreRenameReceipt,'function','Synthetic projected receipt seam is not implemented.');
  await withActualRuntimeLockLease(f.root,async lease=>{
    const token=await api.prepareSyntheticRestoreRenameHelper(f.root,lease),dirs=await moveFixture(f);
    const old=await identity(dirs.old),fresh=await identity(dirs.staged),receipt=await fixtureReceipt(f,dirs,'preserve');
    // Explicit fixture-only mock of the immutable journal projection, not
    // a production issuer or permission to write an installed budget.
    await assert.rejects(api.executeSyntheticRestoreRenameReceipt(f.root,lease,token,{...receipt,path:'other'}));
    await assert.rejects(api.executeSyntheticRestoreRenameReceipt(f.root,lease,token,{...receipt,
      preservedRootIdentity:{...receipt.preservedRootIdentity,ino:'1'}}));
    assert.deepEqual(await identity(dirs.old),old);
    await assert.rejects(lstat(dirs.retained),{code:'ENOENT'});
    assert.equal(await api.executeSyntheticRestoreRenameReceipt(f.root,lease,token,receipt),0);
    assert.deepEqual(await identity(dirs.retained),old);
    assert.equal(await api.executeSyntheticRestoreRenameReceipt(f.root,lease,token,await fixtureReceipt(f,dirs,'install')),0);
    assert.deepEqual(await identity(dirs.old),fresh);
    await assert.rejects(lstat(dirs.staged),{code:'ENOENT'});
    assert.equal(await readFile(join(dirs.retained,'sentinel'),'utf8'),'old synthetic');
    assert.equal(await readFile(join(dirs.old,'sentinel'),'utf8'),'new synthetic');
    await api.releaseSyntheticRestoreRenameHelper(f.root,lease,token);
  });
});

test('held synthetic history receipt uses fixed private operation and exact parent/source identities',{skip:!native,timeout:45_000},async t=>{
  const api=await helper(),f=await fixture(t);
  await withActualRuntimeLockLease(f.root,async lease=>{
    const token=await api.prepareSyntheticRestoreRenameHelper(f.root,lease),operationId=randomUUID();
    const old=join(f.hardened,'.full-restore-preserved-'+operationId),history=join(f.hardened,'.full-restore-history'),op=join(history,operationId);
    for(const dir of [old,history,op])await mkdir(dir,{mode:0o700});await writeFile(join(old,'sentinel'),'old private synthetic',{mode:0o600});
    async function full(path){const info=await lstat(path,{bigint:true});return Object.fromEntries(['dev','ino','uid','gid','mode'].map(k=>[k,String(info[k])]));}
    const request={operationId,action:'retire-preservation',source:await full(old),hardenedRootIdentity:await full(f.hardened),historyRootIdentity:await full(history),historyOperationIdentity:await full(op)};
    await assert.rejects(api.executeSyntheticRestoreHistoryReceipt(f.root,lease,token,{...request,action:'install'}));
    await assert.rejects(api.executeSyntheticRestoreHistoryReceipt(f.root,lease,token,{...request,historyRootIdentity:request.historyOperationIdentity}));
    await mkdir(join(op,'preserved'),{mode:0o700});assert.equal(await api.executeSyntheticRestoreHistoryReceipt(f.root,lease,token,request),10);await rm(join(op,'preserved'),{recursive:true});
    assert.equal(await api.executeSyntheticRestoreHistoryReceipt(f.root,lease,token,request),0);
    await assert.rejects(lstat(old),{code:'ENOENT'});assert.deepEqual(await full(join(op,'preserved')),request.source);
    assert.equal(await readFile(join(op,'preserved','sentinel'),'utf8'),'old private synthetic');await api.releaseSyntheticRestoreRenameHelper(f.root,lease,token);
  });
});
