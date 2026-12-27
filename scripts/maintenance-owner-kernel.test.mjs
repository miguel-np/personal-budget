import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { lstat, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import {withRestoreProofDiagnostics,observeRestoreProofStep} from './restore-proof-diagnostics.mjs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  acquireOwnerKernelGuard, acquireSyntheticOwnerKernelGuard, assertOwnerKernelPrerequisite, ownerKernelDescriptor, releaseOwnerKernelGuard,

} from './maintenance-owner-kernel-lease.mjs';
import {
  withActualRuntimeLockLease, withActualRuntimeLock, inspectRuntimeOwnerPresence, claimSyntheticKernelRuntimeOwner, assertApprovedRuntimeOwnerLease,
  withSyntheticKernelOwnedRuntimeLockLease, abandonKernelRuntimeOwner,
  prepareSyntheticKernelRuntimeOwnerRecovery, recoverSyntheticKernelRuntimeOwner,
} from './actual-runtime-lock.mjs';

const linux=process.platform==='linux';
const markerName='.runtime-owner.json',guardName='.runtime-owner-guard';
const intentName='.runtime-owner-recovery.json';
const identity={imageId:'sha256:'+'b'.repeat(64),platform:'linux/amd64'};
const kernelUrl=new URL('./maintenance-owner-kernel-lease.mjs',import.meta.url).href;
const markerUrl=new URL('./maintenance-approved-owner-marker.mjs',import.meta.url).href;
const worker=`
import {createServer} from 'node:net';
import {verifyInheritedSyntheticOwnerKernelGuard} from ${JSON.stringify(kernelUrl)};
import {assertSyntheticKernelOwnerMarker} from ${JSON.stringify(markerUrl)};
const [root,expected,ownerBootId,identity]=process.argv.slice(1);
try{
  await verifyInheritedSyntheticOwnerKernelGuard(root,JSON.parse(expected));
  await assertSyntheticKernelOwnerMarker(root,ownerBootId,JSON.parse(identity));
  if(!process.connected)throw Error('parent gone');
  const server=createServer(socket=>socket.destroy());
  server.listen({host:'127.0.0.1',port:0},()=>process.send({kind:'ready',port:server.address().port}));
  process.on('message',message=>{if(message?.kind==='close')server.close(()=>process.disconnect());});
  process.on('disconnect',()=>server.close());
}catch{if(process.connected)process.send({kind:'rejected'},()=>process.disconnect());process.exitCode=1;}
`;
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'pb-owner-kernel-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const hardened=join(root,'.local','hardened');
  await mkdir(join(root,'.local'),{mode:0o700});await mkdir(hardened,{mode:0o700});
  await mkdir(join(hardened,'backups'),{mode:0o700});
  await writeFile(join(hardened,'.runtime-owner-kernel-fixture'),'personal-budget-synthetic-owner-kernel-v2\n',{mode:0o600});
  return{root,hardened,marker:join(hardened,markerName),guard:join(hardened,guardName),intent:join(hardened,intentName),lock:join(hardened,'.runtime-operation.lock')};
}
function request(ownerBootId){return {version:1,kind:'reconcile-abandoned-owner',ownerBootId};}
async function recover(f,ownerBootId){return recoverSyntheticKernelRuntimeOwner(f.root,await prepareSyntheticKernelRuntimeOwnerRecovery(f.root,request(ownerBootId)));}
async function reservePrivate(){
  const s=createServer(socket=>socket.destroy());s.listen(0,'127.0.0.1');await once(s,'listening');
  const port=s.address().port;await new Promise(r=>s.close(r));return port;
}
async function claim(f,privatePort=undefined){
  const parent={},ownerBootId=randomUUID(),ports={api:3000,frontend:4173,private:privatePort??await reservePrivate()};
  let guard;
  const owner=await withActualRuntimeLockLease(f.root,async lease=>{
    guard=await acquireSyntheticOwnerKernelGuard(f.root,lease);
    return claimSyntheticKernelRuntimeOwner(f.root,lease,parent,guard,{ownerBootId,...identity,ports});
  });
  return {owner,parent,guard,ownerBootId,ports};
}
async function child(t,f,binding,fd){
  const descriptor=await ownerKernelDescriptor(f.root,binding.guard);
  const c=spawn(process.execPath,['--input-type=module','-e',worker,f.root,JSON.stringify(descriptor.identity),binding.ownerBootId,JSON.stringify(identity)],
    {stdio:['ignore','ignore','ignore','ipc',fd??descriptor.fd],shell:false,env:{PATH:'/usr/bin:/bin'}});
  t.after(async()=>{if(c.exitCode===null&&c.signalCode===null){const exited=once(c,'exit');c.kill('SIGTERM');await exited;}});
  const [message]=await once(c,'message');
  return{c,message};
}
async function closeChild(c){const exited=once(c,'exit');c.send({kind:'close'});assert.deepEqual(await exited,[0,null]);}
async function absent(path){await assert.rejects(lstat(path),{code:'ENOENT'});}
test('strict production prerequisite does not silently use mapped executable ownership or create a guard', {skip:!linux},async t=>{
  const f=await fixture(t);
  const mapped=(await lstat('/usr/bin/flock')).uid!==0;
  if(mapped){
    await assert.rejects(assertOwnerKernelPrerequisite(),/prerequisite/i);
    await assert.rejects(withActualRuntimeLockLease(f.root,lease=>acquireOwnerKernelGuard(f.root,lease)),/prerequisite|unconfirmed/i);
    await absent(f.guard);
  }else{
    // On native Linux CI the production prerequisite itself must pass. A
    // mapped cloud fixture only establishes OFD behavior, not package trust.
    await assertOwnerKernelPrerequisite();
    const observations=[];
    await withRestoreProofDiagnostics(()=>observeRestoreProofStep('review-ready-owner',()=>withActualRuntimeLockLease(f.root,async lease=>{
      for(let generation=0;generation<2;generation++){
        const guard=await acquireOwnerKernelGuard(f.root,lease);
        try{
          for(let i=0;i<5;i++){
            const descriptor=await ownerKernelDescriptor(f.root,guard);
            assert.match(await readFile('/proc/self/fdinfo/'+descriptor.fd,'utf8'),/^lock:\s+\d+: FLOCK\s+ADVISORY\s+WRITE/mu);
          }
        }finally{await releaseOwnerKernelGuard(f.root,guard);}
      }
    })),event=>observations.push(event));
    const metrics=observations.find(event=>event.edge==='done')?.metrics;
    assert.equal(metrics?.['package-query']?.count,2); // one real installed package lookup per distinct guard
    assert.equal(metrics?.['kernel-prerequisite']?.count,14); // each initial + held acquisition + five dynamic proofs
  }
  await withActualRuntimeLock(f.root,async()=>{}); // healthy standalone path does not require flock.
});
test('release waits for the exact in-flight kernel proof and denies new or pending success',{skip:!linux,timeout:15000},async t=>{
  const f=await fixture(t);
  await withActualRuntimeLockLease(f.root,async lease=>{
    const guard=await acquireSyntheticOwnerKernelGuard(f.root,lease),realpath=fsPromises.realpath;
    let entered,unblock,rootReads=0;
    const held=new Promise(resolve=>{unblock=resolve;}),started=new Promise(resolve=>{entered=resolve;});
    fsPromises.realpath=async path=>{if(path===f.root&&++rootReads===1){entered();await held;}return realpath(path);};syncBuiltinESMExports();
    const pending=ownerKernelDescriptor(f.root,guard);await started;
    const queued=ownerKernelDescriptor(f.root,guard),closing=releaseOwnerKernelGuard(f.root,guard),outcomes=Promise.allSettled([pending,queued,closing]);
    try{
      assert.equal(rootReads,1); // no release-side path/FD operation before in-flight proof settles
      await assert.rejects(ownerKernelDescriptor(f.root,guard));
    }finally{unblock();await outcomes;fsPromises.realpath=realpath;syncBuiltinESMExports();}
    const [proofResult,queuedResult,closeResult]=await outcomes;assert.equal(proofResult.status,'rejected');assert.equal(queuedResult.status,'rejected');assert.equal(closeResult.status,'fulfilled');
    await assert.rejects(ownerKernelDescriptor(f.root,guard));
  });
});
test('failed exact dynamic kernel proof permanently poisons only that guard, not a fresh distinct acquisition',{skip:!linux,timeout:15000},async t=>{
  const f=await fixture(t);
  await withActualRuntimeLockLease(f.root,async lease=>{
    const guard=await acquireSyntheticOwnerKernelGuard(f.root,lease),realpath=fsPromises.realpath;
    let injected=false;fsPromises.realpath=async path=>{if(path===f.root&&!injected){injected=true;throw Error('synthetic proof read failure');}return realpath(path);};syncBuiltinESMExports();
    try{await assert.rejects(ownerKernelDescriptor(f.root,guard));}finally{fsPromises.realpath=realpath;syncBuiltinESMExports();}
    assert.equal(injected,true);try{await assert.rejects(ownerKernelDescriptor(f.root,guard));}finally{await releaseOwnerKernelGuard(f.root,guard);}
    const fresh=await acquireSyntheticOwnerKernelGuard(f.root,lease);try{await ownerKernelDescriptor(f.root,fresh);}finally{await releaseOwnerKernelGuard(f.root,fresh);}
  });
});
test('a queued exact kernel proof cannot enter after the preceding proof fails',{skip:!linux,timeout:15000},async t=>{
  const f=await fixture(t);
  await withActualRuntimeLockLease(f.root,async lease=>{
    const guard=await acquireSyntheticOwnerKernelGuard(f.root,lease),realpath=fsPromises.realpath;
    let entered,unblock,rootReads=0;
    const held=new Promise(resolve=>{unblock=resolve;}),started=new Promise(resolve=>{entered=resolve;});
    fsPromises.realpath=async path=>{if(path===f.root&&++rootReads===1){entered();await held;throw Error('synthetic proof failure');}return realpath(path);};syncBuiltinESMExports();
    const pending=ownerKernelDescriptor(f.root,guard);await started;const queued=ownerKernelDescriptor(f.root,guard),outcomes=Promise.allSettled([pending,queued]);
    try{unblock();assert.deepEqual((await outcomes).map(result=>result.status),['rejected','rejected']);assert.equal(rootReads,1);}
    finally{unblock();await outcomes;fsPromises.realpath=realpath;syncBuiltinESMExports();await releaseOwnerKernelGuard(f.root,guard);}
  });
});
test('an inherited guard alone cannot authorize a child before durable v2 owner marker', {skip:!linux,timeout:15000},async t=>{
  const f=await fixture(t);
  await withActualRuntimeLockLease(f.root,async lease=>{
    const guard=await acquireSyntheticOwnerKernelGuard(f.root,lease);
    try{
      const premature=await child(t,f,{guard,ownerBootId:randomUUID()});
      assert.equal(premature.message.kind,'rejected');assert.deepEqual(await once(premature.c,'exit'),[1,null]);
      await absent(f.marker);
    }finally{await releaseOwnerKernelGuard(f.root,guard);}
  });
});
test('exact child FD4 survives parent descriptor loss and only an explicit recovery after both exits clears v2 marker', {skip:!linux,timeout:25000},async t=>{
  const f=await fixture(t),b=await claim(f);
  const bytes=await readFile(f.marker,'utf8'),record=JSON.parse(bytes);
  assert.deepEqual(record,{version:2,ownerBootId:b.ownerBootId,...identity,guard:(await ownerKernelDescriptor(f.root,b.guard)).identity,ports:b.ports});
  assert.equal((await lstat(f.marker)).mode&0o777,0o600);
  await assert.rejects(withActualRuntimeLock(f.root,async()=>{}));
  await withSyntheticKernelOwnedRuntimeLockLease(f.root,b.owner,b.parent,async lease=>{
    await assert.rejects(assertApprovedRuntimeOwnerLease(f.root,lease,b.ownerBootId));
  });
  const first=await child(t,f,b),second=await child(t,f,b);
  assert.equal(first.message.kind,'ready');assert.equal(second.message.kind,'ready');
  await abandonKernelRuntimeOwner(f.root,b.owner,b.parent);
  await assert.rejects(recover(f,b.ownerBootId));
  assert.equal(await readFile(f.marker,'utf8'),bytes);
  await closeChild(first.c);
  await assert.rejects(recover(f,b.ownerBootId));
  await closeChild(second.c);
  assert.deepEqual(await recover(f,b.ownerBootId),{kind:'owner-reconciled'});
  await absent(f.marker);await absent(f.intent);await absent(f.lock);
  assert.equal((await lstat(f.guard)).ino>0,true); // fixed guard inode preserved.
  await withActualRuntimeLock(f.root,async()=>{});
});
test('unresolved full-restore journal fences owned operations and abandoned-owner recovery', {skip:!linux,timeout:15000},async t=>{
  const f=await fixture(t),b=await claim(f),marker=await readFile(f.marker);
  const journal=join(f.hardened,'.full-restore-journal');
  await mkdir(journal,{mode:0o700});
  await writeFile(join(journal,'partial.json'),'partial synthetic restore',{mode:0o600});
  let entered=false;
  try{
    await assert.rejects(withSyntheticKernelOwnedRuntimeLockLease(f.root,b.owner,b.parent,async()=>{entered=true;}),/unconfirmed full restore/i);
    assert.equal(entered,false);
  }finally{await abandonKernelRuntimeOwner(f.root,b.owner,b.parent);}
  await assert.rejects(recover(f,b.ownerBootId));
  assert.deepEqual(await readFile(f.marker),marker);
  assert.equal(await readFile(join(journal,'partial.json'),'utf8'),'partial synthetic restore');
  await absent(f.intent);await absent(f.lock);
});
test('independent FD of same inode and guard path replacement are rejected before child bind', {skip:!linux,timeout:15000},async t=>{
  const f=await fixture(t),b=await claim(f);
  const independent=await open(f.guard,constants.O_RDWR|constants.O_NOFOLLOW);
  try{
    const descriptor=await ownerKernelDescriptor(f.root,b.guard);
    assert.match(await readFile('/proc/self/fdinfo/'+descriptor.fd,'utf8'),/^lock:\s+\d+: FLOCK\s+ADVISORY\s+WRITE/mu);
    assert.doesNotMatch(await readFile('/proc/self/fdinfo/'+independent.fd,'utf8'),/^lock:/mu);
    const wrong=await child(t,f,b,independent.fd);
    assert.equal(wrong.message.kind,'rejected');assert.deepEqual(await once(wrong.c,'exit'),[1,null]);
  }finally{await independent.close();}
  const descriptor=await ownerKernelDescriptor(f.root,b.guard);
  await rename(f.guard,f.guard+'.preserved');await writeFile(f.guard,'replacement',{mode:0o600});
  await assert.rejects(ownerKernelDescriptor(f.root,b.guard));
  await assert.rejects(recover(f,b.ownerBootId));
  assert.equal((await lstat(f.marker)).isFile(),true);
  // Close exact owned local descriptor only after restoring the test's own original path.
  await rm(f.guard);await rename(f.guard+'.preserved',f.guard);
  await abandonKernelRuntimeOwner(f.root,b.owner,b.parent);
  assert.equal(descriptor.identity.ino,(await lstat(f.guard,{bigint:true})).ino.toString());
});
test('foreign listener, journal, stage, recovery intent and stale legacy lock block recovery without touching marker', {skip:!linux,timeout:20000},async t=>{
  const f=await fixture(t);
  let bytesSeen=0;
  const foreign=createServer(socket=>{socket.on('data',bytes=>{bytesSeen+=bytes.length;});socket.on('end',()=>socket.destroy());});
  foreign.listen(0,'127.0.0.1');await once(foreign,'listening');
  const b=await claim(f,foreign.address().port),original=await readFile(f.marker,'utf8');
  await abandonKernelRuntimeOwner(f.root,b.owner,b.parent);
  try{await assert.rejects(recover(f,b.ownerBootId));assert.equal(bytesSeen,0);}
  finally{await new Promise(r=>foreign.close(r));}
  for(const name of ['.maintenance-journal','backups/.backup-stage-abcdef',intentName,'.runtime-operation.lock']){
    const path=join(f.hardened,name);await writeFile(path,'unresolved synthetic',{mode:0o600});
    await assert.rejects(recover(f,b.ownerBootId));
    assert.equal(await readFile(f.marker,'utf8'),original);assert.equal(await readFile(path,'utf8'),'unresolved synthetic');
    await rm(path); // exact synthetic witness only.
  }
  await assert.rejects(recover(f,randomUUID()));
  assert.equal(await readFile(f.marker,'utf8'),original);
  await recover(f,b.ownerBootId);
  await absent(f.marker);
});

test('recovery review binds the original marker inode and rejects copied, replayed and v1 evidence', {skip:!linux,timeout:15000},async t=>{
  const f=await fixture(t),b=await claim(f);
  await abandonKernelRuntimeOwner(f.root,b.owner,b.parent);
  const reviewed=await prepareSyntheticKernelRuntimeOwnerRecovery(f.root,request(b.ownerBootId));
  const original=await readFile(f.marker);
  await assert.rejects(recoverSyntheticKernelRuntimeOwner(f.root,{}));
  await rename(f.marker,f.marker+'.preserved');
  await writeFile(f.marker,original,{mode:0o600});
  await assert.rejects(recoverSyntheticKernelRuntimeOwner(f.root,reviewed));
  await assert.rejects(recoverSyntheticKernelRuntimeOwner(f.root,reviewed));
  assert.deepEqual(await readFile(f.marker),original);
  assert.deepEqual(await readFile(f.marker+'.preserved'),original);
  // Restore only the exact disposable test marker, then exercise legacy rejection.
  await rm(f.marker);await rename(f.marker+'.preserved',f.marker);
  await rm(f.marker);await writeFile(f.marker,JSON.stringify({version:1,bootId:b.ownerBootId,...identity})+'\n',{mode:0o600});
  await assert.rejects(prepareSyntheticKernelRuntimeOwnerRecovery(f.root,request(b.ownerBootId)));
  assert.equal((await lstat(f.marker)).isFile(),true);
});

test('owner recovery review expires without mutation and a retained intent alone fences standalone', {skip:!linux},async t=>{
  const f=await fixture(t),b=await claim(f);
  await abandonKernelRuntimeOwner(f.root,b.owner,b.parent);
  const old=await readFile(f.marker);
  let now=1000;
  mock.method(performance,'now',()=>now);
  try{
    const token=await prepareSyntheticKernelRuntimeOwnerRecovery(f.root,request(b.ownerBootId));
    now=62_000;
    await assert.rejects(recoverSyntheticKernelRuntimeOwner(f.root,token));
    assert.deepEqual(await readFile(f.marker),old);
  }finally{mock.restoreAll();}
  await rm(f.marker); // exact disposable marker only; simulate crash after unlink.
  await writeFile(f.intent,'retained synthetic intent',{mode:0o600});
  await assert.rejects(withActualRuntimeLock(f.root,async()=>{}));
  assert.equal(await inspectRuntimeOwnerPresence(f.root),'unresolved');
  assert.equal(await readFile(f.intent,'utf8'),'retained synthetic intent');
});
test('durable private intent precedes marker unlink and a fault preserves the fence', {skip:!linux},async t=>{
  const f=await fixture(t),b=await claim(f);
  await abandonKernelRuntimeOwner(f.root,b.owner,b.parent);
  const original=await readFile(f.marker),unlink=fsPromises.unlink;
  let observed=false;
  fsPromises.unlink=async path=>{
    if(typeof path==='string'&&basename(path)===markerName&&await fsPromises.realpath(dirname(path))===f.hardened){
      const intent=JSON.parse(await readFile(f.intent,'utf8'));
      assert.equal(intent.kind,'reconcile-abandoned-owner');assert.equal(intent.ownerBootId,b.ownerBootId);
      assert.equal((await lstat(f.intent)).mode&0o777,0o600);assert.equal((await lstat(f.lock)).isFile(),true);
      observed=true;throw Error('synthetic marker unlink failure');
    }
    return unlink(path);
  };
  syncBuiltinESMExports();
  try{await assert.rejects(recover(f,b.ownerBootId));}
  finally{fsPromises.unlink=unlink;syncBuiltinESMExports();}
  assert.equal(observed,true);
  assert.deepEqual(await readFile(f.marker),original);
  assert.equal((await lstat(f.intent)).isFile(),true);assert.equal((await lstat(f.lock)).isFile(),true);
  await assert.rejects(withActualRuntimeLock(f.root,async()=>{}));
});
