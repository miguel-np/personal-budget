import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const native=process.platform==='linux'&&['x64','arm64'].includes(process.arch)&&Boolean(process.getuid?.())&&Boolean(process.getgid?.());
const exec=promisify(execFile);
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const source=fileURLToPath(new URL('./native/restore-rename-noreplace.c',import.meta.url));
const rootName='actual-server-data', stageName='staged-actual';
async function fixture(t,liveName=rootName,stagedName=stageName){
  const root=await mkdtemp(join(await realpath(tmpdir()),'pb-native-noreplace-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const operation=randomUUID();
  const hardened=join(root,'hardened');
  const review=join(hardened,'.full-restore-review-'+operation);
  const preserved=join(hardened,'.full-restore-preserved-'+operation);
  for(const path of [hardened,review,preserved,join(hardened,liveName),join(review,stagedName)])await mkdir(path,{mode:0o700});
  await writeFile(join(hardened,liveName,'sentinel'),'old synthetic',{mode:0o600});
  await writeFile(join(review,stagedName,'sentinel'),'new synthetic',{mode:0o600});
  return {root,operation,hardened,review,preserved,liveName,stagedName};
}
async function compile(f,fault){
  const target=join(f.root,'helper');
  const extra=[];
  if(fault){
    const injected=join(f.root,'synthetic-fault.c');
    const code=fault==='unsupported'?'#include <errno.h>\nlong fixture_syscall(long number,...){(void)number;errno=ENOSYS;return -1;}\n':
      '#include <errno.h>\nint fixture_fsync(int fd){(void)fd;errno=EIO;return -1;}\n';
    await writeFile(injected,code,{mode:0o600});
    extra.push(fault==='unsupported'?'-Dsyscall=fixture_syscall':'-Dfsync=fixture_fsync',injected);
  }
  // Test-only compilation of the checked-in source into a disposable fixture.
  // This is not a production toolchain/provenance admission.
  await exec('/usr/bin/gcc',['-std=c17','-O2','-Wall','-Wextra','-Werror','-fstack-protector-strong','-D_FORTIFY_SOURCE=2','-fPIE','-pie','-Wl,-z,relro,-z,now','-Wl,-z,noexecstack','-o',target,source,...extra],{env,timeout:30_000,maxBuffer:8192});
  return target;
}
async function identity(path){
  const stat=await lstat(path,{bigint:true});
  return [String(stat.dev),String(stat.ino)];
}
async function invoke(f,helper,transition,options={}){
  const parents=options.parents??[f.hardened,f.review,f.preserved];
  const handles=[];
  try{
    for(const parent of parents)handles.push(await open(parent,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW));
    const binary=await open(helper,constants.O_RDONLY|constants.O_NOFOLLOW);handles.push(binary);
    const from=transition==='preserve'?f.hardened:f.review;
    const ids=(await Promise.all([...parents,join(from,transition==='preserve'?f.liveName:f.stagedName)].map(identity))).flat();
    if(options.drift)ids[7]='1';
    const args=[transition,options.operation??f.operation,options.rootName??f.liveName,...ids];
    const code=await new Promise((resolve,reject)=>{
      const child=spawn('/proc/self/fd/6',args,{env,shell:false,stdio:['ignore','ignore','ignore',...handles.map(handle=>handle.fd)]});
      const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('Synthetic helper timed out.'));},5_000);
      child.once('error',error=>{clearTimeout(timer);reject(error);});
      child.once('exit',(status,signal)=>{clearTimeout(timer);if(signal!==null)reject(Error('Synthetic helper interrupted.'));else resolve(status);});
    });
    return code;
  }finally{await Promise.all(handles.reverse().map(handle=>handle.close()));}
}
async function absent(path){await assert.rejects(lstat(path),{code:'ENOENT'});}
test('ordinary rename can replace an empty destination directory: not an acceptable restore primitive',{skip:!native},async t=>{
  const f=await fixture(t);
  const dest=join(f.preserved,rootName);
  await mkdir(dest,{mode:0o700});
  const old=await identity(dest);
  await rename(join(f.hardened,rootName),dest);
  assert.notDeepEqual(await identity(dest),old);
  assert.equal(await readFile(join(dest,'sentinel'),'utf8'),'old synthetic');
});
test('native helper preserves and installs fixed roots without changing either source inode',{skip:!native,timeout:45_000},async t=>{
  const f=await fixture(t),helper=await compile(f);
  const old=await identity(join(f.hardened,rootName)),fresh=await identity(join(f.review,stageName));
  assert.equal(await invoke(f,helper,'preserve'),0);
  assert.deepEqual(await identity(join(f.preserved,rootName)),old);
  await absent(join(f.hardened,rootName));
  assert.equal(await invoke(f,helper,'install'),0);
  assert.deepEqual(await identity(join(f.hardened,rootName)),fresh);
  await absent(join(f.review,stageName));
  assert.equal(await readFile(join(f.preserved,rootName,'sentinel'),'utf8'),'old synthetic');
  assert.equal(await readFile(join(f.hardened,rootName,'sentinel'),'utf8'),'new synthetic');
});
for(const kind of ['empty-dir','nonempty-dir','file','symlink']){
  test('native helper refuses '+kind+' collision without changing either entry',{skip:!native,timeout:45_000},async t=>{
    const f=await fixture(t),helper=await compile(f),dst=join(f.preserved,rootName);
    if(kind.endsWith('dir')){
      await mkdir(dst,{mode:0o700});
      if(kind==='nonempty-dir')await writeFile(join(dst,'sentinel'),'occupied synthetic',{mode:0o600});
    }else if(kind==='file')await writeFile(dst,'occupied synthetic',{mode:0o600});
    else await symlink(join(f.review,stageName),dst);
    const old=await identity(join(f.hardened,rootName)),collision=await identity(dst);
    assert.equal(await invoke(f,helper,'preserve'),10);
    assert.deepEqual(await identity(join(f.hardened,rootName)),old);
    assert.deepEqual(await identity(dst),collision);
    assert.equal(await readFile(join(f.hardened,rootName,'sentinel'),'utf8'),'old synthetic');
    assert.equal(await readFile(join(f.review,stageName,'sentinel'),'utf8'),'new synthetic');
  });
}
test('native helper rejects invalid transition, root, operation, drift and unrelated parent descriptors',{skip:!native,timeout:45_000},async t=>{
  const f=await fixture(t),helper=await compile(f);
  const old=await identity(join(f.hardened,rootName));
  assert.equal(await invoke(f,helper,'unknown'),12);
  assert.equal(await invoke(f,helper,'preserve',{rootName:'../outside'}),12);
  assert.equal(await invoke(f,helper,'preserve',{operation:randomUUID()}),12);
  assert.equal(await invoke(f,helper,'preserve',{drift:true}),12);
  assert.equal(await invoke(f,helper,'preserve',{parents:[f.hardened,f.preserved,f.review]}),12);
  assert.deepEqual(await identity(join(f.hardened,rootName)),old);
  await absent(join(f.preserved,rootName));
});

for(const [liveName,stagedName] of [['app-state','staged-app'],['actual-api','staged-legacy']]){
  test('native helper installs exact fixed '+stagedName+' as '+liveName,{skip:!native,timeout:45_000},async t=>{
    const f=await fixture(t,liveName,stagedName),helper=await compile(f);
    const old=await identity(join(f.hardened,liveName)),fresh=await identity(join(f.review,stagedName));
    assert.equal(await invoke(f,helper,'preserve'),0);
    assert.equal(await invoke(f,helper,'install'),0);
    assert.deepEqual(await identity(join(f.hardened,liveName)),fresh);
    assert.deepEqual(await identity(join(f.preserved,liveName)),old);
    await absent(join(f.review,stagedName));
    assert.equal(await readFile(join(f.hardened,liveName,'sentinel'),'utf8'),'new synthetic');
    assert.equal(await readFile(join(f.preserved,liveName,'sentinel'),'utf8'),'old synthetic');
  });
}
for(const empty of [true,false]){
  test('install refuses '+(empty?'empty':'nonempty')+' live collision without changing stage or destination',{skip:!native,timeout:45_000},async t=>{
    const f=await fixture(t),helper=await compile(f);
    const dest=join(f.hardened,rootName),source=join(f.review,stageName);
    if(empty)await rm(join(dest,'sentinel'));
    const live=await identity(dest),staged=await identity(source);
    assert.equal(await invoke(f,helper,'install'),10);
    assert.deepEqual(await identity(dest),live);
    assert.deepEqual(await identity(source),staged);
    assert.equal(await readFile(join(source,'sentinel'),'utf8'),'new synthetic');
    if(!empty)assert.equal(await readFile(join(dest,'sentinel'),'utf8'),'old synthetic');
    await absent(join(f.preserved,rootName));
  });
}

test('test-only unsupported syscall leaves both live and stage unchanged, with no fallback',{skip:!native,timeout:45_000},async t=>{
  const f=await fixture(t),helper=await compile(f,'unsupported');
  const old=await identity(join(f.hardened,rootName)),fresh=await identity(join(f.review,stageName));
  assert.equal(await invoke(f,helper,'preserve'),11);
  assert.deepEqual(await identity(join(f.hardened,rootName)),old);
  assert.deepEqual(await identity(join(f.review,stageName)),fresh);
  await absent(join(f.preserved,rootName));
});
test('test-only fsync failure after actual rename returns uncertain and retains moved identity',{skip:!native,timeout:45_000},async t=>{
  const f=await fixture(t),helper=await compile(f,'post-sync');
  const original=await identity(join(f.hardened,rootName));
  assert.equal(await invoke(f,helper,'preserve'),13);
  await absent(join(f.hardened,rootName));
  assert.deepEqual(await identity(join(f.preserved,rootName)),original);
  assert.equal(await readFile(join(f.preserved,rootName,'sentinel'),'utf8'),'old synthetic');
  assert.equal(await readFile(join(f.review,stageName,'sentinel'),'utf8'),'new synthetic');
});

async function historyFixture(t){
  const f=await fixture(t),history=join(f.hardened,'.full-restore-history'),operation=join(history,f.operation);
  await mkdir(history,{mode:0o700});await mkdir(operation,{mode:0o700});await writeFile(join(f.preserved,'sentinel'),'old preserved synthetic',{mode:0o600});
  return {...f,history,historyOperation:operation,destination:join(operation,'preserved')};
}
async function relocate(f,helper,options={}){
  const parents=options.parents??[f.hardened,f.history,f.historyOperation],handles=[];
  try{
    for(const parent of parents)handles.push(await open(parent,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW));
    handles.push(await open(helper,constants.O_RDONLY|constants.O_NOFOLLOW));
    const ids=(await Promise.all([...parents,f.preserved].map(identity))).flat();if(options.drift)ids[7]='1';
    const args=['retire-preservation',options.operation??f.operation,options.rootName??'preserved',...ids];
    return await new Promise((resolve,reject)=>{
      const child=spawn('/proc/self/fd/6',args,{env,shell:false,stdio:['ignore','ignore','ignore',...handles.map(handle=>handle.fd)]});
      const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('Synthetic history helper timed out.'));},5_000);
      child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',(code,signal)=>{clearTimeout(timer);if(signal!==null)reject(Error('Synthetic history helper interrupted.'));else resolve(code);});
    });
  }finally{await Promise.all(handles.reverse().map(handle=>handle.close()));}
}
test('retains the exact old preserved directory under fixed operation history without replacement',{skip:!native,timeout:45_000},async t=>{
  const f=await historyFixture(t),helper=await compile(f),before=await identity(f.preserved);
  assert.equal(await relocate(f,helper),0);await absent(f.preserved);assert.deepEqual(await identity(f.destination),before);
  assert.equal(await readFile(join(f.destination,'sentinel'),'utf8'),'old preserved synthetic');
});
test('history relocation rejects wrong operation, identity, root and parent without effect',{skip:!native,timeout:45_000},async t=>{
  const f=await historyFixture(t),helper=await compile(f),before=await identity(f.preserved);
  assert.equal(await relocate(f,helper,{operation:randomUUID()}),12);assert.equal(await relocate(f,helper,{drift:true}),12);
  assert.equal(await relocate(f,helper,{rootName:'../outside'}),12);assert.equal(await relocate(f,helper,{parents:[f.hardened,f.historyOperation,f.history]}),12);
  assert.deepEqual(await identity(f.preserved),before);await absent(f.destination);
});
test('history relocation refuses even empty destination and preserves both identities',{skip:!native,timeout:45_000},async t=>{
  const f=await historyFixture(t),helper=await compile(f);await mkdir(f.destination,{mode:0o700});
  const before=await identity(f.preserved),dest=await identity(f.destination);
  assert.equal(await relocate(f,helper),10);assert.deepEqual(await identity(f.preserved),before);assert.deepEqual(await identity(f.destination),dest);
});
for(const fault of ['unsupported','post-sync'])test('history relocation fails closed on '+fault,{skip:!native,timeout:45_000},async t=>{
  const f=await historyFixture(t),helper=await compile(f,fault),before=await identity(f.preserved);
  assert.equal(await relocate(f,helper),fault==='unsupported'?11:13);
  if(fault==='unsupported'){assert.deepEqual(await identity(f.preserved),before);await absent(f.destination);}
  else{await absent(f.preserved);assert.deepEqual(await identity(f.destination),before);}
});
