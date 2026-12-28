import { expect, test, vi } from 'vitest';
import { chmod, link, lstat, mkdtemp, open, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { finishRestoreFixtureEnvironment, holdRestoreFixtureEnvironment, type HeldRestoreFixtureEnvironment } from '../../../scripts/owned-restore-fixture-file.js';

const original='APP_ACCESS_TOKEN=\nACTUAL_SERVER_PASSWORD=\n',configured='APP_ACCESS_TOKEN=synthetic\nACTUAL_SERVER_PASSWORD=synthetic\n';
const linux=process.platform==='linux'&&typeof process.getuid==='function'&&typeof process.getgid==='function';
const absent=async()=>true;
async function fixture(action:(root:string,path:string,held:HeldRestoreFixtureEnvironment)=>Promise<void>){
  const root=await realpath(await mkdtemp(join(tmpdir(),'pb-fixture-env-'))),path=join(root,'.env');
  let held:HeldRestoreFixtureEnvironment|undefined;
  try {
    await writeFile(path,original,{mode:0o600,flag:'wx'});
    if(!linux){
      await expect(holdRestoreFixtureEnvironment(root,original,configured)).rejects.toThrow();
      expect(await readFile(path,'utf8')).toBe(original);return;
    }
    held=await holdRestoreFixtureEnvironment(root,original,configured);
    await action(root,path,held);
  }finally{await held?.close();await rm(root,{recursive:true,force:true});}
}

test('retains the original inode and restores only after positive owner absence',async()=>fixture(async(_root,path,held)=>{
  const before=await lstat(path,{bigint:true});
  await held.install();await held.verifyInstalled();
  expect(await readFile(path,'utf8')).toBe(configured);
  expect((await lstat(path,{bigint:true})).ino).toBe(before.ino);
  expect(await held.restoreWhenOwnerAbsent(async()=>false)).toBe(false);
  expect(await readFile(path,'utf8')).toBe(configured);
  const owner=vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect(await held.restoreWhenOwnerAbsent(owner)).toBe(false);
  expect(await readFile(path,'utf8')).toBe(configured);
  expect(await held.restoreWhenOwnerAbsent(absent)).toBe(true);
  expect(await readFile(path,'utf8')).toBe(original);
  expect((await lstat(path,{bigint:true})).ino).toBe(before.ino);
}));

test('refuses original byte drift before install and does not restore uncertain state',async()=>fixture(async(_root,path,held)=>{
  await writeFile(path,'foreign bytes');
  await expect(held.install()).rejects.toThrow();
  expect(await held.restoreWhenOwnerAbsent(absent)).toBe(false);
  expect(await readFile(path,'utf8')).toBe('foreign bytes');
}));

test('refuses named inode replacement or symlink before install without modifying either inode',async()=>fixture(async(root,path,held)=>{
  const old=join(root,'old'),foreign=join(root,'foreign');
  await rename(path,old);await writeFile(foreign,'foreign',{mode:0o600});await symlink(foreign,path);
  await expect(held.install()).rejects.toThrow();
  expect(await held.restoreWhenOwnerAbsent(absent)).toBe(false);
  expect(await readFile(old,'utf8')).toBe(original);expect(await readFile(foreign,'utf8')).toBe('foreign');
}));

test('refuses replacement after installation and preserves both the old configured inode and new named bytes',async()=>fixture(async(root,path,held)=>{
  await held.install();const old=join(root,'old');
  await rename(path,old);await writeFile(path,'replacement',{mode:0o600});
  await expect(held.restoreWhenOwnerAbsent(absent)).rejects.toThrow();
  expect(await held.restoreWhenOwnerAbsent(absent)).toBe(false);
  expect(await readFile(old,'utf8')).toBe(configured);expect(await readFile(path,'utf8')).toBe('replacement');
}));

test('refuses changed installed bytes and never rewrites after uncertain verification',async()=>fixture(async(_root,path,held)=>{
  await held.install();await writeFile(path,'drift after install');
  await expect(held.verifyInstalled()).rejects.toThrow();
  expect(await held.restoreWhenOwnerAbsent(absent)).toBe(false);
  expect(await readFile(path,'utf8')).toBe('drift after install');
}));

test('requires a single-link private ordinary file at initial admission',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'pb-fixture-env-unsafe-'))),path=join(root,'.env');
  try{
    await writeFile(path,original,{mode:0o600,flag:'wx'});
    if(!linux){
      await expect(holdRestoreFixtureEnvironment(root,original,configured)).rejects.toThrow();
      expect(await readFile(path,'utf8')).toBe(original);return;
    }
    const alias=join(root,'alias');await link(path,alias);
    await expect(holdRestoreFixtureEnvironment(root,original,configured)).rejects.toThrow();
    expect(await readFile(alias,'utf8')).toBe(original);await rm(alias);
    await chmod(path,0o644);
    await expect(holdRestoreFixtureEnvironment(root,original,configured)).rejects.toThrow();
    expect(await readFile(path,'utf8')).toBe(original);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('short held write remains uncertain and is never automatically restored or retried',async()=>fixture(async(_root,path,held)=>{
  const probe=await open(path,'r');
  const prototype=Object.getPrototypeOf(probe) as {write: (buffer: Buffer, offset: number, length: number, position: number) => Promise<{bytesWritten:number;buffer:Buffer}>};
  const realWrite=prototype.write;await probe.close();
  const written=Math.floor(Buffer.byteLength(configured)/2);
  const partial=vi.spyOn(prototype,'write').mockImplementationOnce(function(this: typeof probe,buffer,offset,length,position){
    return realWrite.call(this,buffer,offset,Math.min(length,written),position);
  });
  try{await expect(held.install()).rejects.toThrow();}finally{partial.mockRestore();}
  expect(await held.restoreWhenOwnerAbsent(absent)).toBe(false);
  const expected=Buffer.concat([Buffer.from(configured).subarray(0,written),Buffer.from(original).subarray(written)]);
  expect(await readFile(path)).toEqual(expected);
}));

test('successful native marker requires positive cleanup, owner drift fails and preserves configured bytes',async()=>fixture(async(_root,path,held)=>{
  await held.install();
  const owner=vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(finishRestoreFixtureEnvironment(held,owner,true)).rejects.toThrow();
  expect(await readFile(path,'utf8')).toBe(configured);
}));
test('failure path can preserve fixture without rewriting it or claiming success',async()=>fixture(async(_root,path,held)=>{
  await held.install();
  await expect(finishRestoreFixtureEnvironment(held,async()=>false,false)).resolves.toBeUndefined();
  expect(await readFile(path,'utf8')).toBe(configured);
}));
test('successful native path restores original bytes and closes held fixture',async()=>fixture(async(_root,path,held)=>{
  await held.install();
  await expect(finishRestoreFixtureEnvironment(held,absent,true)).resolves.toBeUndefined();
  expect(await readFile(path,'utf8')).toBe(original);
}));
