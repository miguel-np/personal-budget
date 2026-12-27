import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createConnection } from 'node:net';
import { observeSyntheticOwnedChildren } from './maintenance-owner-exit-proof.mjs';
import { acquireKernelRecoveryProbe, assertOwnerKernelGuard, assertSyntheticKernelRoot, releaseOwnerKernelGuard } from './maintenance-owner-kernel-lease.mjs';
import {recordRestoreProofMetric} from './restore-proof-diagnostics.mjs';
import { parseApprovedOwnerRecord, readApprovedOwnerMarkerSnapshot, recheckApprovedOwnerMarker } from './maintenance-approved-owner-marker.mjs';

const liveLeases = new WeakMap();
const liveOwners = new WeakMap();
const recoveryReviews = new WeakMap();
const ownerName = '.runtime-owner.json';
const recoveryName = '.runtime-owner-recovery.json';
const ownerUnavailable = () => new Error('Runtime owner is active or unconfirmed. Preserve the owner marker and existing data.');
const fdPath = handle => '/proc/self/fd/' + handle.fd;

async function assertLockDirectory(directory) {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || typeof process.getuid !== 'function' ||
      info.uid !== process.getuid() || (info.mode & 0o022) !== 0 || await realpath(directory) !== directory) {
    throw new Error('Unsafe runtime lock directory. Preserve the existing hardened directories and inspect their ownership and permissions.');
  }
}

async function acquireLock(path) {
  try {
    return await open(path, 'wx', 0o600);
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new Error('The hardened runtime operation lock already exists. Another operation may be active or a prior operation left a stale marker. Do not remove it automatically.');
    }
    throw error;
  }
}

async function releaseOwnedLock(path, identity) {
  const actual = await lstat(path, { bigint: true }).catch(() => null);
  if (!identity || !actual?.isFile() || actual.isSymbolicLink() || identity.ino === 0n ||
      actual.ino !== identity.ino || actual.dev !== identity.dev) {
    throw new Error('Runtime lock identity changed; no lock was removed. Inspect the preserved files before another operation.');
  }
  await unlink(path);
}

/** A new ordinary lease cannot reinterpret unfinished full-restore evidence.
 * The only future exception must be a separately branded restore recovery
 * authority; there is deliberately no flag or generic owner bypass. */
async function assertNoUnconfirmedFullRestore(hardened) {
  const unresolved=()=>new Error('Unconfirmed full restore journal, retained stage or preserved roots. Preserve all existing data and copies; no new runtime operation is authorized.');
  if(await metadata(join(hardened,'.full-restore-journal')))throw unresolved();
  const directory=await opendir(hardened,{bufferSize:1});
  try {
    for(let count=0;count<=10_000;count++){
      const entry=await directory.read();
      if(!entry)return;
      if(entry.name==='.full-restore-journal'||entry.name.startsWith('.full-restore-preserved-')||
         /^\.full-restore-review-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(entry.name))throw unresolved();
    }
    throw unresolved();
  }finally{await directory.close();}
}

async function runActualRuntimeLock(root, operation, owner, parent, recovery) {
  const local = join(root, '.local');
  const hardened = join(local, 'hardened');
  await assertLockDirectory(local);
  await assertLockDirectory(hardened);
  await assertNoUnconfirmedFullRestore(hardened);
  const path = join(hardened, '.runtime-operation.lock');
  const handle = await acquireLock(path);
  let identity;
  let operationError;
  let lease;
  try {
    identity = await handle.stat({ bigint: true });
    if (identity.ino === 0n) throw new Error('Cannot identify the exclusive runtime lock inode.');
    await handle.chmod(0o600);
    await handle.writeFile(JSON.stringify({ version: 1, pid: process.pid, createdAt: new Date().toISOString() }) + '\n');
    await handle.sync();
    lease = Object.freeze(Object.create(null));
    await assertOwnerAdmission(root, owner, parent, recovery);
    await assertNoUnconfirmedFullRestore(hardened);
    liveLeases.set(lease, { root, local, hardened, path, handle, identity, owner, parent, recovery, preserveLock: false });
    return await operation(lease);
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    const preserveLock = lease && liveLeases.get(lease)?.preserveLock;
    if (lease) liveLeases.delete(lease);
    try {
      await handle.close();
      if (!preserveLock) await releaseOwnedLock(path, identity);
    } catch (releaseError) {
      if (operationError !== undefined) {
        const reason = operationError instanceof Error ? operationError.message : 'Runtime operation failed.';
        throw new AggregateError([operationError, releaseError], reason + '; runtime lock could not be safely released.');
      }
      throw releaseError;
    }
  }
}

/** Preserve the original no-argument callback contract. */
export function withActualRuntimeLock(root, operation) {
  return runActualRuntimeLock(root, () => operation());
}

/** Trusted internal maintenance callers take exactly the same exclusive lock. */
export async function withActualRuntimeLockLease(root, operation) {
  if (typeof process.getuid !== 'function' || typeof process.getgid !== 'function' ||
      await realpath(root).catch(() => null) !== root) {
    throw new Error('A real canonical runtime root is required for a live lease.');
  }
  return runActualRuntimeLock(root, operation);
}

function samePrivateMarker(original, current) {
  return current?.isFile() && !current.isSymbolicLink() && original.ino !== 0n &&
    current.ino === original.ino && current.dev === original.dev &&
    current.uid === BigInt(process.getuid()) && current.gid === BigInt(process.getgid()) &&
    (current.mode & 0o777n) === 0o600n && current.nlink === 1n;
}

/** Internal same-process evidence, not an external permission or stale PID. */
export async function assertActualRuntimeLockHeld(root, lease) {
  const started=performance.now();
  const binding = lease && typeof lease === 'object' ? liveLeases.get(lease) : undefined;
  if (!binding || binding.root !== root) throw new Error('A live runtime lock lease for this root is required.');
  try {
    if (await realpath(root) !== root) throw new Error('Unconfirmed root.');
    await assertLockDirectory(binding.local);
    await assertLockDirectory(binding.hardened);
    const [descriptor, path] = await Promise.all([
      binding.handle.stat({ bigint: true }), lstat(binding.path, { bigint: true }),
    ]);
    await assertOwnerAdmission(root, binding.owner, binding.parent, binding.recovery);
    if (liveLeases.get(lease) !== binding ||
        !samePrivateMarker(binding.identity, descriptor) || !samePrivateMarker(binding.identity, path)) {
      throw new Error('Unconfirmed marker.');
    }
  } catch {
    throw new Error('Runtime lock identity changed or owner unconfirmed; preserve the lock and existing files.');
  }finally{recordRestoreProofMetric('owner-lock',performance.now()-started);}
}

async function metadata(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}

function sameOwnerIdentity(a, b) {
  return b && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino &&
    a.uid === b.uid && a.gid === b.gid && a.mode === b.mode;
}

function privateOwnerFile(info) {
  return info?.isFile() && info.uid === BigInt(process.getuid()) && info.gid === BigInt(process.getgid()) &&
    info.ino !== 0n && (info.mode & 0o777n) === 0o600n && info.nlink === 1n;
}
function sameOwnerFile(a, b) {
  return privateOwnerFile(b) && sameOwnerIdentity(a, b) && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

async function assertOwnerDirectory(directory, canonical, identity) {
  const descriptor = await directory.stat({ bigint: true });
  const current = await metadata(canonical);
  if (!descriptor.isDirectory() || descriptor.uid !== BigInt(process.getuid()) || descriptor.gid !== BigInt(process.getgid()) ||
      (descriptor.mode & 0o777n) !== 0o700n || !sameOwnerIdentity(identity, descriptor) ||
      !sameOwnerIdentity(identity, current) || await realpath(fdPath(directory)) !== canonical) throw ownerUnavailable();
}

function ownerBinding(root, owner, parent) {
  const binding = owner && typeof owner === 'object' ? liveOwners.get(owner) : undefined;
  if (!binding || binding.root !== root || binding.parent !== parent || binding.failed) throw ownerUnavailable();
  return binding;
}

async function assertOwnerAdmission(root, owner, parent, recovery) {
  const path = join(root, '.local', 'hardened', ownerName);
  if (recovery !== undefined) {
    await recheckApprovedOwnerMarker(root,recovery.snapshot);
    if (recovery.probe) await assertOwnerKernelGuard(root,recovery.probe,recovery.synthetic);
    if (recovery.intent) await verifyRecoveryIntent(recovery.intent);
    else if (await metadata(join(dirname(path),recoveryName))) throw ownerUnavailable();
    return;
  }
  if (await metadata(join(dirname(path),recoveryName))) throw ownerUnavailable();
  if (owner === undefined) {
    if (await metadata(path)) throw ownerUnavailable();
    return;
  }
  const binding = ownerBinding(root, owner, parent);
  if (binding.kernel) await assertOwnerKernelGuard(root,binding.probe??binding.guard,binding.synthetic);
  await assertOwnerDirectory(binding.directory, dirname(path), binding.directoryIdentity);
  const descriptor = await binding.handle.stat({ bigint: true });
  const current = await metadata(path);
  if (!sameOwnerFile(binding.identity, descriptor) || !sameOwnerFile(binding.identity, current)) throw ownerUnavailable();
  const content = Buffer.alloc(binding.bytes.length);
  const { bytesRead } = await binding.handle.read(content, 0, content.length, 0);
  if (bytesRead !== content.length || !content.equals(binding.bytes) ||
      !sameOwnerFile(binding.identity, await binding.handle.stat({ bigint: true })) ||
      !sameOwnerFile(binding.identity, await metadata(path))) throw ownerUnavailable();
  await assertOwnerDirectory(binding.directory, dirname(path), binding.directoryIdentity);
}

async function assertSyntheticOwnerRoot(root) {
  if (process.platform !== 'linux' || dirname(root) !== await realpath(tmpdir()) ||
      !/^pb-owner-marker-[A-Za-z0-9]{6}$/u.test(basename(root)) || await realpath(root) !== root) throw ownerUnavailable();
  const path = join(root, '.local', 'hardened', '.runtime-owner-fixture');
  const before = await metadata(path);
  if (!privateOwnerFile(before) || before.size !== 35n) throw ownerUnavailable();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const bytes = Buffer.alloc(Number(before.size));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== bytes.length || bytes.toString('utf8') !== 'personal-budget-synthetic-owner-v1\n' ||
        !sameOwnerFile(before, await handle.stat({ bigint: true })) || !sameOwnerFile(before, await metadata(path))) throw ownerUnavailable();
  } finally { await handle.close(); }
}

function ownerRecord(runtime) {
  if (!runtime || Object.getPrototypeOf(runtime) !== Object.prototype || Reflect.ownKeys(runtime).length !== 2) throw ownerUnavailable();
  const fields = Object.getOwnPropertyDescriptors(runtime);
  const imageId = fields.imageId?.value, platform = fields.platform?.value;
  if (typeof imageId !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(imageId) ||
      !['linux/amd64', 'linux/arm64'].includes(platform)) throw ownerUnavailable();
  return Object.freeze({ version: 1, bootId: randomUUID(), imageId, platform });
}

/** The only marker creation path is dormant synthetic acceptance on a marked temp root. */
export async function claimSyntheticRuntimeOwner(root, lease, parent, runtime) {
  await assertActualRuntimeLockHeld(root, lease);
  await assertSyntheticOwnerRoot(root);
  const lock = liveLeases.get(lease);
  if (lock.owner !== undefined || !parent || typeof parent !== 'object') throw ownerUnavailable();
  const record = ownerRecord(runtime);
  const bytes = Buffer.from(JSON.stringify(record) + '\n');
  const directory = await open(lock.hardened, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  let handle;
  let retained = false;
  try {
    const directoryIdentity = await directory.stat({ bigint: true });
    await assertOwnerDirectory(directory, lock.hardened, directoryIdentity);
    // Exclusive marker and durable directory publication, before either child can start.
    handle = await open(join(fdPath(directory), ownerName), constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await directory.sync();
    const identity = await handle.stat({ bigint: true });
    const owner = Object.freeze(Object.create(null));
    liveOwners.set(owner, { root, parent, directory, directoryIdentity, handle, identity, bytes, record, creationLease: lease, failed: false });
    lock.owner = owner; lock.parent = parent;
    try {
      await assertActualRuntimeLockHeld(root, lease);
      retained = true;
      return owner;
    } catch (error) { liveOwners.delete(owner); throw error; }
  } finally {
    if (!retained) { await handle?.close(); await directory.close(); }
  }
}

export async function withSyntheticOwnedRuntimeLockLease(root, owner, parent, operation) {
  await assertSyntheticOwnerRoot(root);
  ownerBinding(root, owner, parent);
  await assertOwnerAdmission(root, owner, parent);
  return runActualRuntimeLock(root, operation, owner, parent);
}

function ownedLeaseBinding(root, lease, owner, parent) {
  const lock = liveLeases.get(lease);
  if (!lock || lock.owner !== owner || lock.parent !== parent) throw ownerUnavailable();
  return ownerBinding(root, owner, parent);
}

export async function attachSyntheticRuntimeChildren(root, lease, owner, parent, children) {
  await assertActualRuntimeLockHeld(root, lease);
  const binding = ownedLeaseBinding(root, lease, owner, parent);
  if (binding.lifecycle) throw ownerUnavailable();
  try {
    binding.lifecycle = observeSyntheticOwnedChildren(children, binding.record.bootId);
    const ports = await binding.lifecycle.start();
    await assertActualRuntimeLockHeld(root, lease);
    return ports;
  } catch { binding.failed = true; throw ownerUnavailable(); }
}

export async function closeSyntheticRuntimeChildren(root, lease, owner, parent) {
  await assertActualRuntimeLockHeld(root, lease);
  const binding = ownedLeaseBinding(root, lease, owner, parent);
  if (!binding.lifecycle) throw ownerUnavailable();
  try {
    await binding.lifecycle.stop();
    await binding.lifecycle.assertClosed();
    await assertActualRuntimeLockHeld(root, lease);
  } catch { binding.failed = true; throw ownerUnavailable(); }
}

export async function retireSyntheticRuntimeOwner(root, lease, owner, parent) {
  await assertActualRuntimeLockHeld(root, lease);
  const binding = ownedLeaseBinding(root, lease, owner, parent);
  if (!binding.lifecycle || lease === binding.creationLease) throw ownerUnavailable();
  const lock = liveLeases.get(lease);
  try {
    await binding.lifecycle.assertClosed();
    await assertActualRuntimeLockHeld(root, lease);
    // A replacement or unexpected listener cannot authorize marker retirement.
    lock.preserveLock = true; // ambiguity leaves the existing operation lock fenced
    await unlink(join(fdPath(binding.directory), ownerName));
    await binding.directory.sync();
    if (await metadata(join(lock.hardened, ownerName))) { lock.preserveLock = true; throw ownerUnavailable(); }
    liveOwners.delete(owner);
    lock.owner = undefined; lock.parent = undefined;
    binding.lifecycle.detach();
    await binding.handle.close();
    await binding.directory.close();
    lock.preserveLock = false;
  } catch { binding.failed = true; throw ownerUnavailable(); }
}

/** Internal fallback on uncertainty: invalidate only memory, never remove marker or kill children. */
export async function abandonSyntheticRuntimeOwner(root, owner, parent) {
  const binding = owner && typeof owner === 'object' ? liveOwners.get(owner) : undefined;
  if (!binding || binding.root !== root || binding.parent !== parent) throw ownerUnavailable();
  liveOwners.delete(owner);
  binding.lifecycle?.detach();
  await Promise.allSettled([binding.handle.close(), binding.directory.close()]);
}

/** Read-only marker presence snapshot, never proof that an API or owner is stopped. */
export async function inspectRuntimeOwnerPresence(root) {
  try {
    await assertLockDirectory(join(root, '.local'));
    await assertLockDirectory(join(root, '.local', 'hardened'));
    return (await metadata(join(root, '.local', 'hardened', ownerName)) || await metadata(join(root,'.local','hardened',recoveryName))) ? 'unresolved' : 'absent';
  } catch { return 'unresolved'; }
}

async function verifyApprovedRuntimeIdentity(root, record, synthetic) {
  if (synthetic) { await assertSyntheticKernelRoot(root); return; }
  // Protected source policy and host platform only; no Docker operation.
  const { resolveApprovedRuntimeForHost } = await import('./actual-runtime-preflight.ts');
  const current = (await resolveApprovedRuntimeForHost(root)).identity;
  if (current.imageId!==record.imageId || current.platform!==record.platform) throw ownerUnavailable();
}

async function claimKernelOwner(root, lease, parent, guard, input, synthetic) {
  await assertActualRuntimeLockHeld(root,lease);
  const lock=liveLeases.get(lease);
  if (lock.owner!==undefined || lock.recovery || !parent || typeof parent!=='object' ||
      !input || Object.getPrototypeOf(input)!==Object.prototype || Reflect.ownKeys(input).length!==4) throw ownerUnavailable();
  const fields=Object.getOwnPropertyDescriptors(input);
  const keys=['ownerBootId','imageId','platform','ports'];
  if(!keys.every(key=>Object.hasOwn(fields[key]??{},'value')))throw ownerUnavailable();
  const identity=await assertOwnerKernelGuard(root,guard,synthetic,lease);
  const record=parseApprovedOwnerRecord({version:2,...Object.fromEntries(keys.map(key=>[key,fields[key].value])),guard:identity});
  await verifyApprovedRuntimeIdentity(root,record,synthetic);
  const bytes=Buffer.from(JSON.stringify(record)+'\n');
  const directory=await open(lock.hardened,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  let handle, retained=false;
  try {
    const directoryIdentity=await directory.stat({bigint:true});
    await assertOwnerDirectory(directory,lock.hardened,directoryIdentity);
    handle=await open(join(fdPath(directory),ownerName),constants.O_RDWR|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    await handle.writeFile(bytes);await handle.sync();await directory.sync();
    const identity=await handle.stat({bigint:true}),owner=Object.freeze(Object.create(null));
    liveOwners.set(owner,{root,parent,directory,directoryIdentity,handle,identity,bytes,record,guard,synthetic,kernel:true,creationLease:lease,failed:false});
    lock.owner=owner;lock.parent=parent;
    try{await assertActualRuntimeLockHeld(root,lease);retained=true;return owner;}
    catch(error){liveOwners.delete(owner);throw error;}
  }finally{if(!retained){await handle?.close();await directory.close();}}
}
export const claimApprovedRuntimeOwner=(root,lease,parent,guard,input)=>claimKernelOwner(root,lease,parent,guard,input,false);
export const claimSyntheticKernelRuntimeOwner=(root,lease,parent,guard,input)=>claimKernelOwner(root,lease,parent,guard,input,true);

async function withKernelOwnedLease(root,owner,parent,operation,synthetic) {
  const binding=ownerBinding(root,owner,parent);
  if(!binding.kernel||binding.synthetic!==synthetic)throw ownerUnavailable();
  await assertOwnerAdmission(root,owner,parent);
  return runActualRuntimeLock(root,operation,owner,parent);
}
export const withApprovedOwnedRuntimeLockLease=(root,owner,parent,operation)=>withKernelOwnedLease(root,owner,parent,operation,false);
export const withSyntheticKernelOwnedRuntimeLockLease=(root,owner,parent,operation)=>withKernelOwnedLease(root,owner,parent,operation,true);

/** Only a live production owner lease, never the dormant synthetic marker. */
export async function assertApprovedRuntimeOwnerLease(root,lease,ownerBootId) {
  await assertActualRuntimeLockHeld(root,lease);
  const lock=liveLeases.get(lease);
  const binding=lock?.owner&&ownedLeaseBinding(root,lease,lock.owner,lock.parent);
  if(!binding||!binding.kernel||binding.synthetic||binding.failed||binding.record.ownerBootId!==ownerBootId||
      lease===binding.creationLease)throw ownerUnavailable();
  return binding.record;
}

/** Parent loss/uncertainty invalidates only local handles; never remove a marker or terminate children. */
export async function abandonKernelRuntimeOwner(root,owner,parent) {
  const binding=ownerBinding(root,owner,parent);
  if(!binding.kernel)throw ownerUnavailable();
  liveOwners.delete(owner);
  try{await releaseOwnerKernelGuard(root,binding.probe??binding.guard);}
  finally{await Promise.all([binding.handle.close(),binding.directory.close()]);}
}

function refusedOwnerPort(port) {
  return new Promise(resolvePromise=>{
    const socket=createConnection({host:'127.0.0.1',port});
    const finish=value=>{socket.destroy();resolvePromise(value);};
    socket.once('connect',()=>finish(false));
    socket.once('error',error=>finish(error.code==='ECONNREFUSED'));
    socket.setTimeout(1000,()=>finish(false));
  });
}
async function boundedPrivateNames(path, allowMissing=false) {
  const info=await metadata(path);
  if(!info&&allowMissing)return [];
  if(!info?.isDirectory()||info.uid!==BigInt(process.getuid())||info.gid!==BigInt(process.getgid())||
     (info.mode&0o777n)!==0o700n||await realpath(path)!==path)throw ownerUnavailable();
  const directory=await opendir(path,{bufferSize:1}),names=[];
  try {
    while(names.length<=10_000){
      const entry=await directory.read();if(!entry)return names;
      names.push(entry.name);
    }
    throw ownerUnavailable();
  }finally{await directory.close();}
}
async function assertRecoveryClear(root,lease,record) {
  const hardened=join(root,'.local','hardened');
  const names=await boundedPrivateNames(hardened);
  // Only fully verified retired history is compatible with ordinary abandoned
  // owner reconciliation. Active or malformed evidence remains fenced.
  if(names.some(name=>name.startsWith('.maintenance-journal')||(name.startsWith('.maintenance-history')&&name!=='.maintenance-history')||
     name.startsWith('.full-restore-journal')||name.startsWith('.full-restore-preserved-')||name.startsWith('.full-restore-review-')||name.startsWith('.personal-budget-restore-stage-')||
     name.startsWith('.backup-stage-')||name.startsWith('.backup-work-')))throw ownerUnavailable();
  if(names.includes('.maintenance-history')){
    const {inspectRetiredMaintenanceClear}=await import('./maintenance-journal-history.ts');
    if((await inspectRetiredMaintenanceClear(root,lease)).kind!=='clear')throw ownerUnavailable();
  }
  const backups=await boundedPrivateNames(join(hardened,'backups'),true);
  if(backups.some(name=>name.startsWith('.backup-stage-')||name.startsWith('.backup-work-')||name.startsWith('.personal-budget-restore-stage-')||name.startsWith('.full-restore-review-')||name.startsWith('.full-restore-journal')||name.startsWith('.full-restore-preserved-')))throw ownerUnavailable();
  if(!(await Promise.all(Object.values(record.ports).map(refusedOwnerPort))).every(Boolean))throw ownerUnavailable();
}
function parseRecoveryRequest(input) {
  if(!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).length!==3)throw ownerUnavailable();
  const fields=Object.getOwnPropertyDescriptors(input);
  const boot=fields.ownerBootId?.value;
  if(fields.version?.value!==1||fields.kind?.value!=='reconcile-abandoned-owner'||typeof boot!=='string'||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(boot))throw ownerUnavailable();
  return boot;
}
async function verifyRecoveryIntent(intent) {
  const current=await metadata(intent.path),descriptor=await intent.handle.stat({bigint:true});
  if(!sameOwnerFile(intent.identity,current)||!sameOwnerFile(intent.identity,descriptor))throw ownerUnavailable();
  const bytes=Buffer.alloc(intent.bytes.length);
  const {bytesRead}=await intent.handle.read(bytes,0,bytes.length,0);
  if(bytesRead!==bytes.length||!bytes.equals(intent.bytes)||!sameOwnerFile(intent.identity,await metadata(intent.path)))throw ownerUnavailable();
}
async function createRecoveryIntent(directory, snapshot) {
  const path=join(fdPath(directory),recoveryName);
  const bytes=Buffer.from(JSON.stringify({version:1,kind:'reconcile-abandoned-owner',ownerBootId:snapshot.record.ownerBootId,
    marker:{dev:snapshot.identity.dev.toString(),ino:snapshot.identity.ino.toString()},guard:snapshot.record.guard})+'\n');
  const handle=await open(path,constants.O_RDWR|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try {
    await handle.writeFile(bytes);await handle.sync();await directory.sync();
    const intent={path,bytes,handle,identity:await handle.stat({bigint:true})};
    await verifyRecoveryIntent(intent);return intent;
  }catch(error){await handle.close();throw error;}
}
async function prepareKernelRecovery(root,input,synthetic) {
  const expected=parseRecoveryRequest(input);
  if(synthetic)await assertSyntheticKernelRoot(root);
  const snapshot=await readApprovedOwnerMarkerSnapshot(root);
  if(snapshot.record.ownerBootId!==expected)throw ownerUnavailable();
  await verifyApprovedRuntimeIdentity(root,snapshot.record,synthetic);
  await recheckApprovedOwnerMarker(root,snapshot);
  const token=Object.freeze(Object.create(null));
  recoveryReviews.set(token,{root,synthetic,snapshot,expires:performance.now()+60_000});
  return token;
}
export const prepareApprovedRuntimeOwnerRecovery=(root,input)=>prepareKernelRecovery(root,input,false);
export const prepareSyntheticKernelRuntimeOwnerRecovery=(root,input)=>prepareKernelRecovery(root,input,true);

async function recoverKernelOwner(root,token,synthetic) {
  const reviewed=token&&typeof token==='object'?recoveryReviews.get(token):undefined;
  if(!reviewed)throw ownerUnavailable();
  recoveryReviews.delete(token);
  if(reviewed.root!==root||reviewed.synthetic!==synthetic||performance.now()>=reviewed.expires)throw ownerUnavailable();
  if(synthetic)await assertSyntheticKernelRoot(root);
  const snapshot=reviewed.snapshot;
  await verifyApprovedRuntimeIdentity(root,snapshot.record,synthetic);
  await recheckApprovedOwnerMarker(root,snapshot);
  const recovery={snapshot,synthetic,probe:undefined,intent:undefined};
  return runActualRuntimeLock(root,async lease=>{
    const lock=liveLeases.get(lease);
    const directory=await open(lock.hardened,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try {
      const directoryIdentity=await directory.stat({bigint:true});
      await assertOwnerDirectory(directory,lock.hardened,directoryIdentity);
      recovery.probe=await acquireKernelRecoveryProbe(root,snapshot.record.guard,synthetic);
      if(!recovery.probe)throw ownerUnavailable(); // at least one inherited OFD still alive.
      await assertActualRuntimeLockHeld(root,lease);
      await assertRecoveryClear(root,lease,snapshot.record);
      await verifyApprovedRuntimeIdentity(root,snapshot.record,synthetic);
      if(performance.now()>=reviewed.expires)throw ownerUnavailable();
      await assertActualRuntimeLockHeld(root,lease);
      lock.preserveLock=true; // uncertain intent or retirement remains fenced.
      recovery.intent=await createRecoveryIntent(directory,snapshot);
      await assertActualRuntimeLockHeld(root,lease);
      await assertRecoveryClear(root,lease,snapshot.record);
      await verifyApprovedRuntimeIdentity(root,snapshot.record,synthetic);
      if(performance.now()>=reviewed.expires)throw ownerUnavailable();
      await assertOwnerDirectory(directory,lock.hardened,directoryIdentity);
      await assertActualRuntimeLockHeld(root,lease);
      await unlink(join(fdPath(directory),ownerName));await directory.sync();
      if(await metadata(join(lock.hardened,ownerName)))throw ownerUnavailable();
      await verifyRecoveryIntent(recovery.intent);
      await unlink(join(fdPath(directory),recoveryName));await directory.sync();
      if(await metadata(join(lock.hardened,recoveryName)))throw ownerUnavailable();
      lock.recovery=undefined;
      await assertActualRuntimeLockHeld(root,lease);
      lock.preserveLock=false;
      return Object.freeze({kind:'owner-reconciled'});
    }finally{
      try{await recovery.intent?.handle.close();if(recovery.probe)await releaseOwnerKernelGuard(root,recovery.probe);}
      catch{lock.preserveLock=true;throw ownerUnavailable();}
      finally{await directory.close();}
    }
  },undefined,undefined,recovery);
}
/** Dormant explicit reconciliation; no user-facing route, restart, signal or stale lock deletion. */
export const recoverApprovedRuntimeOwner=(root,input)=>recoverKernelOwner(root,input,false);
export const recoverSyntheticKernelRuntimeOwner=(root,input)=>recoverKernelOwner(root,input,true);

/** Normal retirement requires the parent's branded child-close proof, not a PID or user boolean. */
export async function retireApprovedRuntimeOwner(root,lease,owner,parent,proof) {
  await assertActualRuntimeLockHeld(root,lease);
  const binding=ownedLeaseBinding(root,lease,owner,parent),lock=liveLeases.get(lease);
  if(!binding.kernel||binding.synthetic||lease===binding.creationLease)throw ownerUnavailable();
  const { assertOwnedChildrenClosed }=await import('./maintenance-owned-children.mjs');
  await assertOwnedChildrenClosed(proof,binding.record.ownerBootId,binding.record.ports);
  await releaseOwnerKernelGuard(root,binding.guard);
  try {
    binding.probe=await acquireKernelRecoveryProbe(root,binding.record.guard,false);
    if(!binding.probe)throw ownerUnavailable();
    await assertOwnedChildrenClosed(proof,binding.record.ownerBootId,binding.record.ports);
    await assertActualRuntimeLockHeld(root,lease);
    lock.preserveLock=true;
    await unlink(join(fdPath(binding.directory),ownerName));await binding.directory.sync();
    if(await metadata(join(lock.hardened,ownerName)))throw ownerUnavailable();
    liveOwners.delete(owner);lock.owner=undefined;lock.parent=undefined;
    await releaseOwnerKernelGuard(root,binding.probe);await binding.handle.close();await binding.directory.close();
    await assertActualRuntimeLockHeld(root,lease);lock.preserveLock=false;
  }catch{binding.failed=true;throw ownerUnavailable();}
}
