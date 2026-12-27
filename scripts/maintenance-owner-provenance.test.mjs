import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readdirSync,readlinkSync} from 'node:fs';
import {chmod,copyFile,mkdir,mkdtemp,realpath,readFile,rename,rm,stat,symlink,unlink,utimes,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openOwnerPackageProvenance} from './maintenance-owner-provenance.mjs';

const linux=process.platform==='linux';
const childEnv={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const status=(name='util-linux')=>`Package: ${name}\nStatus: install ok installed\nArchitecture: ${process.arch==='arm64'?'arm64':'amd64'}\nVersion: 1.0\nMaintainer: Synthetic Fixture <synthetic@example.invalid>\nDescription: Synthetic only\n\n`;
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'pb-owner-package-')));t.after(()=>rm(root,{recursive:true,force:true}));
  const db=join(root,'var','lib','dpkg'),info=join(db,'info'),programs=join(root,'usr','bin');
  await mkdir(join(db,'updates'),{recursive:true,mode:0o700});await mkdir(info,{mode:0o700});await mkdir(programs,{recursive:true,mode:0o700});
  const flock=join(programs,'flock'),dpkg=join(programs,'dpkg-query'),list=join(info,'util-linux.list'),other=join(info,'other.list');
  await copyFile('/usr/bin/flock',flock);await chmod(flock,0o700);await copyFile('/usr/bin/dpkg-query',dpkg);await chmod(dpkg,0o700);
  await writeFile(join(db,'status'),status()+status('other'),{mode:0o600});await writeFile(list,'/usr/bin/flock\n',{mode:0o600});await writeFile(other,'/usr/bin/other\n',{mode:0o600});
  const query=(args)=>execFileSync(dpkg,['--admindir='+db,...args],{env:childEnv,encoding:'utf8',timeout:20_000});
  const open=()=>openOwnerPackageProvenance(root,process.getuid());
  return {root,db,info,flock,dpkg,list,other,query,open};
}
function proof(t,f){const current=f.open();t.after(()=>current.close());return current;}

test('exact root-owned-shape snapshot surrounds genuine dpkg ownership/status and fresh version, then stays current', {skip:!linux},async t=>{
  const f=await fixture(t),current=proof(t,f);
  assert.equal(f.query(['-S','/usr/bin/flock']),'util-linux: /usr/bin/flock\n');
  assert.equal(f.query(['-W','-f=${db:Status-Abbrev} ${Package}\\n','util-linux']),'ii  util-linux\n');
  assert.match(execFileSync(f.flock,['--version'],{env:childEnv,encoding:'utf8'}),/^flock from util-linux \d+\.\d+(?:\.\d+)?\n$/u);
  current.verify();current.verify();
  current.close();assert.throws(()=>current.verify());
});
test('closing the exact observation releases only its held executable descriptors and never reuses it',{skip:!linux},async t=>{
  const f=await fixture(t);const named=()=>readdirSync('/proc/self/fd').flatMap(name=>{try{return [readlinkSync('/proc/self/fd/'+name)];}catch{return [];}}).filter(path=>path===f.flock||path===f.dpkg).sort();
  assert.deepEqual(named(),[]);const first=proof(t,f);assert.deepEqual(named(),[f.dpkg,f.flock].sort());
  first.close();assert.deepEqual(named(),[]);assert.throws(()=>first.verify());
  const second=proof(t,f);second.verify();assert.throws(()=>first.verify());assert.deepEqual(named(),[f.dpkg,f.flock].sort());second.close();
  assert.deepEqual(named(),[]);
});
test('unrelated package list in-place content changed to claim flock, restored mtime still poisons the receipt', {skip:!linux},async t=>{
  const f=await fixture(t),stamp=new Date('2020-01-01T00:00:00.000Z');await utimes(f.other,stamp,stamp);
  const current=proof(t,f),old=await stat(f.other,{bigint:true}),bytes=await readFile(f.other);
  await writeFile(f.other,'/usr/bin/flock\n');await utimes(f.other,stamp,stamp);
  const changed=await stat(f.other,{bigint:true});assert.equal(changed.ino,old.ino);assert.equal(changed.size,old.size);assert.equal(changed.mtimeNs,old.mtimeNs);assert.notEqual(changed.ctimeNs,old.ctimeNs);
  assert.match(f.query(['-S','/usr/bin/flock']),/other/u);
  assert.throws(()=>current.verify());await writeFile(f.other,bytes);await utimes(f.other,stamp,stamp);assert.throws(()=>current.verify());
});
test('actual dpkg ownership query refuses a corrupt existing index format; unchanged directory and restored mtime still invalidate receipt',{skip:!linux},async t=>{
  const f=await fixture(t),format=join(f.info,'format'),stamp=new Date('2020-01-01T00:00:00.000Z');
  await writeFile(format,'1\n',{mode:0o600});await utimes(format,stamp,stamp);const current=proof(t,f),old=await stat(format,{bigint:true}),dir=await stat(f.info,{bigint:true});
  assert.equal(f.query(['-S','/usr/bin/flock']),'util-linux: /usr/bin/flock\n');
  await writeFile(format,'2\n');await utimes(format,stamp,stamp);const changed=await stat(format,{bigint:true}),dirAfter=await stat(f.info,{bigint:true});
  assert.equal(changed.ino,old.ino);assert.equal(changed.size,old.size);assert.equal(changed.mtimeNs,old.mtimeNs);assert.equal(dirAfter.ctimeNs,dir.ctimeNs);
  assert.throws(()=>f.query(['-S','/usr/bin/flock']),/format/u);assert.throws(()=>current.verify());
});
test('an interrupted database format update is refused even before a receipt is issued',{skip:!linux},async t=>{
  const f=await fixture(t);await writeFile(join(f.info,'format.new'),'1\n',{mode:0o600});assert.throws(()=>f.open());
});
for(const name of ['File','Unincorp'])test(`actual dpkg queries reject corrupt ${name} trigger input; in-place change poisons prerequisite`,{skip:!linux},async t=>{
  const f=await fixture(t),triggers=join(f.db,'triggers');await mkdir(triggers,{mode:0o700});
  const file=join(triggers,name);await writeFile(join(triggers,'File'),'',{mode:0o600});await writeFile(join(triggers,'Unincorp'),'',{mode:0o600});
  const current=proof(t,f);assert.equal(f.query(['-S','/usr/bin/flock']),'util-linux: /usr/bin/flock\n');assert.equal(f.query(['-W','-f=${db:Status-Abbrev} ${Package}\\n','util-linux']),'ii  util-linux\n');
  await writeFile(file,'nonsense\n');assert.throws(()=>f.query(['-S','/usr/bin/flock']));assert.throws(()=>f.query(['-W','-f=${db:Status-Abbrev} ${Package}\\n','util-linux']));assert.throws(()=>current.verify());
});
test('individual executable bracket poisons on exact held bytes change and cannot return usability after restoration',{skip:!linux},async t=>{
  const f=await fixture(t),stamp=new Date('2020-01-01T00:00:00.000Z');await utimes(f.flock,stamp,stamp);const current=proof(t,f),original=await readFile(f.flock),changed=Buffer.from(original);changed[64]^=1;
  current.verifyPrograms();current.assertUsable();await writeFile(f.flock,changed);await utimes(f.flock,stamp,stamp);
  assert.throws(()=>current.verifyPrograms());assert.throws(()=>current.assertUsable());await writeFile(f.flock,original);await utimes(f.flock,stamp,stamp);assert.throws(()=>current.verifyPrograms());
});
const changes={
  'new package claim':f=>writeFile(join(f.info,'another.list'),'/usr/bin/flock\n',{mode:0o600}),
  'removed package list':f=>unlink(f.other),
  'renamed package list':f=>rename(f.other,join(f.info,'renamed.list')),
  'status replaced':f=>rename(join(f.db,'status'),join(f.db,'status.old')),
  'architecture appears':f=>writeFile(join(f.db,'arch'),'amd64\n',{mode:0o600}),
  'diversion appears':f=>writeFile(join(f.db,'diversions'),'/usr/bin/flock\n/usr/bin/flock.other\n:\n',{mode:0o600}),
  'pending update':f=>writeFile(join(f.db,'updates','0000'),'synthetic\n',{mode:0o600}),
  'symlinked package list':async f=>{await unlink(f.other);await symlink(f.list,f.other);},
  'writable package list':f=>chmod(f.other,0o666),
  'writable administrator parent':f=>chmod(join(f.root,'var','lib'),0o777),
  'symlinked administrator directory':async f=>{await rename(f.db,f.db+'.old');await symlink(f.db+'.old',f.db);},
  'named executable replacement':async f=>{await rename(f.flock,f.flock+'.old');await copyFile(f.flock+'.old',f.flock);},
  'same inode executable change':async f=>{const before=await stat(f.flock),bytes=await readFile(f.flock);bytes[64]^=1;await writeFile(f.flock,bytes);await utimes(f.flock,before.atime,before.mtime);},
  'dpkg named replacement':async f=>{await rename(f.dpkg,f.dpkg+'.old');await copyFile(f.dpkg+'.old',f.dpkg);},
};
for(const [name,change] of Object.entries(changes))test(`exact package provenance refuses ${name} without replacing the private baseline`,{skip:!linux},async t=>{
  const f=await fixture(t),current=proof(t,f);current.verify();await change(f);
  assert.throws(()=>current.verify());assert.throws(()=>current.verify());
});
test('unsafe initial metadata and pending dpkg updates never create a usable prerequisite observation', {skip:!linux},async t=>{
  const f=await fixture(t);await chmod(f.list,0o666);assert.throws(()=>f.open());await chmod(f.list,0o600);
  await writeFile(join(f.db,'updates','0001'),'pending',{mode:0o600});assert.throws(()=>f.open());await unlink(join(f.db,'updates','0001'));
  await unlink(f.other);await symlink(f.list,f.other);assert.throws(()=>f.open());
});
