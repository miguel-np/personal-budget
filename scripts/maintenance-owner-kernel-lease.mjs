import { spawn, execFile } from 'node:child_process';
import { constants, fstatSync, readSync } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { assertActualRuntimeLockHeld } from './actual-runtime-lock.mjs';
import {recordRestoreProofMetric} from './restore-proof-diagnostics.mjs';
import {openOwnerPackageProvenance} from './maintenance-owner-provenance.mjs';

const flock = '/usr/bin/flock';
const dpkg = '/usr/bin/dpkg-query';
const exec = promisify(execFile);
const childEnv = Object.freeze({ PATH: '/usr/bin:/bin', LC_ALL: 'C' });
const adminDirectory='--admindir=/var/lib/dpkg';
const versionPattern=/^flock from util-linux \d+\.\d+(?:\.\d+)?\n$/u;
const guardName = '.runtime-owner-guard';
const guardBytes = Buffer.from('personal-budget-runtime-owner-kernel-v2\n');
const inheritedFd = 4;
const guards = new WeakMap();
const unavailable = () => new Error('Runtime owner kernel guard is unconfirmed. Preserve existing files.');
const prerequisite = (check) => new Error('The approved Linux util-linux flock prerequisite could not be verified. No owner operation was attempted.' + (check ? ' Check: ' + check + '.' : ''));

async function trustedProgram(path, synthetic) {
  for (const ancestor of ['/', '/usr', '/usr/bin', path]) {
    const info = await lstat(ancestor);
    if (await realpath(ancestor) !== ancestor || (info.mode & 0o022) !== 0 ||
        (ancestor === path ? !info.isFile() || (info.mode & 0o111) === 0 : !info.isDirectory())) throw prerequisite();
    if (info.uid !== 0) {
      // Only a positively marked disposable fixture may use the cloud's
      // read-only /usr mount with mapped root ownership. Never production.
      if (!synthetic || (ancestor !== '/' && (info.uid === process.getuid() || !await readonlyUsr()))) throw prerequisite();
    }
  }
}

async function readonlyUsr() {
  const mounts = await readFile('/proc/self/mountinfo', 'utf8');
  return mounts.split('\n').some(line => {
    const fields = line.split(' ');
    return fields[4] === '/usr' && fields[5]?.split(',').includes('ro');
  });
}

async function flockVersion(){
  try{const version=await exec(flock,['--version'],{env:childEnv,timeout:3_000,maxBuffer:4096,encoding:'utf8'});
    if(!versionPattern.test(version.stdout))throw prerequisite('flock-version');return version.stdout;
  }catch{throw prerequisite('flock-version');}
}

async function verifyFlock(synthetic) {
  const started=performance.now();
  let check = 'flock-path';
  try {
    await trustedProgram(flock, synthetic);
    if (!synthetic) {
      check = 'package-query-path';
      await trustedProgram(dpkg, false);
      const opts = { env: childEnv, timeout: 3_000, maxBuffer: 4096, encoding: 'utf8' };
      // A cold ownership lookup traverses the installed package database.
      // Keep that lookup separately bounded without changing proof criteria.
      check = 'package-ownership';
      const packageStarted=performance.now();
      try{
        const owner=await exec(dpkg,[adminDirectory,'-S',flock],{...opts,timeout:20_000});
        check='package-status';
        const status=await exec(dpkg,[adminDirectory,'-W','-f=\${db:Status-Abbrev} \${Package}\\n','util-linux'],opts);
        check='package-identity';
        if(!/^util-linux(?::[a-z0-9-]+)?: \/usr\/bin\/flock\n$/u.test(owner.stdout)||status.stdout!=='ii  util-linux\n')throw prerequisite();
      }finally{recordRestoreProofMetric('package-query',performance.now()-packageStarted);}
    }
    check = 'flock-version';
    return await flockVersion();
  } catch { throw prerequisite(check); }
  finally{recordRestoreProofMetric('kernel-prerequisite',performance.now()-started);}
}

// The baseline is created only for this actual guard acquisition and is never
// renewed while that guard lives. The genuine installed package queries are
// bracketed by exact file bytes/metadata and all ownership-index observations.
async function prepareGuardProvenance(){
  const snapshot=openOwnerPackageProvenance('/',0);
  try{const version=await verifyFlock(false);snapshot.verify();return Object.freeze({snapshot,version});}
  catch(error){snapshot.close();throw error;}
}

/** Read-only production prerequisite; not a claim that any owner or guard is active. */
export async function assertOwnerKernelPrerequisite() {
  if(process.platform!=='linux'||!process.getuid?.()||!process.getgid?.())throw prerequisite();
  await verifyFlock(false);
}

function tryFlockCommand(fd) {
  return new Promise((resolvePromise, reject) => {
    const abort = new AbortController();
    const child = spawn(flock, ['-n', '-x', '-E', '42', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', fd], env: childEnv, shell: false, signal: abort.signal,
    });
    const timer = setTimeout(() => abort.abort(), 3_000);
    child.once('error', () => { clearTimeout(timer); reject(unavailable()); });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (signal !== null || ![0, 42].includes(code)) reject(unavailable());
      else resolvePromise(code === 0);
    });
  });
}
function verifyProvenancePrograms(provenance){
  if(!provenance)return;const started=performance.now();
  try{provenance.snapshot.verifyPrograms();}finally{recordRestoreProofMetric('kernel-program',performance.now()-started);}
}
async function tryFlock(fd,provenance){
  verifyProvenancePrograms(provenance);
  const result=await tryFlockCommand(fd);
  verifyProvenancePrograms(provenance);return result;
}
async function metadata(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}

export function kernelGuardIdentity(info) {
  return Object.freeze({ dev: info.dev.toString(), ino: info.ino.toString() });
}
export function validKernelGuardIdentity(value) {
  if (!value || Object.getPrototypeOf(value)!==Object.prototype || Reflect.ownKeys(value).length!==2) return false;
  const fields=Object.getOwnPropertyDescriptors(value);
  const dev=fields.dev?.value,ino=fields.ino?.value;
  return typeof dev==='string' && typeof ino==='string' && /^(?:0|[1-9][0-9]{0,20})$/u.test(dev) && /^[1-9][0-9]{0,20}$/u.test(ino);
}
function privateFile(info, identity) {
  return info?.isFile() && info.uid === BigInt(process.getuid()) && info.gid === BigInt(process.getgid()) &&
    info.ino > 0n && (info.mode & 0o777n) === 0o600n && info.nlink === 1n && info.size === BigInt(guardBytes.length) &&
    info.dev.toString() === identity.dev && info.ino.toString() === identity.ino;
}
async function roots(root, synthetic) {
  if (process.platform !== 'linux' || !process.getuid?.() || !process.getgid?.() ||
      typeof root !== 'string' || await realpath(root) !== root) throw unavailable();
  for (const path of [join(root,'.local'), join(root,'.local','hardened')]) {
    const info = await lstat(path);
    if (!info.isDirectory() || info.uid !== process.getuid() || info.gid !== process.getgid() ||
        (info.mode & 0o777) !== 0o700 || await realpath(path) !== path) throw unavailable();
  }
  if (synthetic) await assertSyntheticKernelRoot(root);
}
export async function assertSyntheticKernelRoot(root) {
  if (dirname(root) !== await realpath(tmpdir()) || !/^pb-owner-kernel-[A-Za-z0-9]{6}$/u.test(basename(root))) throw unavailable();
  const path = join(root,'.local','hardened','.runtime-owner-kernel-fixture');
  const bytes = Buffer.from('personal-budget-synthetic-owner-kernel-v2\n');
  const before = await metadata(path);
  if (!before?.isFile() || before.uid !== BigInt(process.getuid()) || before.gid !== BigInt(process.getgid()) ||
      (before.mode & 0o777n) !== 0o600n || before.nlink !== 1n || before.size !== BigInt(bytes.length) ||
      await realpath(path) !== path) throw unavailable();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = Buffer.alloc(bytes.length);
    const { bytesRead } = await handle.read(actual, 0, actual.length, 0);
    const after = await handle.stat({bigint:true}), current = await metadata(path);
    if (bytesRead !== bytes.length || !bytes.equals(actual) || !current ||
        [after,current].some(info=>info.dev!==before.dev||info.ino!==before.ino||info.mode!==before.mode||info.nlink!==1n||
          info.size!==before.size||info.uid!==before.uid||info.gid!==before.gid||info.mtimeNs!==before.mtimeNs||info.ctimeNs!==before.ctimeNs)) throw unavailable();
  } finally { await handle.close(); }
}

const guardPath = root => join(root,'.local','hardened',guardName);
async function verifyFd(root, fd, identity, synthetic) {
  if (!validKernelGuardIdentity(identity)) throw unavailable();
  await roots(root, synthetic);
  const path = guardPath(root);
  if (await realpath(path) !== path || await realpath('/proc/self/fd/' + fd) !== path ||
      !privateFile(fstatSync(fd,{bigint:true}),identity) || !privateFile(await metadata(path),identity)) throw unavailable();
  const bytes = Buffer.alloc(guardBytes.length);
  if (readSync(fd,bytes,0,bytes.length,0)!==bytes.length || !bytes.equals(guardBytes) ||
      !privateFile(fstatSync(fd,{bigint:true}),identity) || !privateFile(await metadata(path),identity)) throw unavailable();
}
async function probeVerifiedProgram(root, identity, synthetic,provenance) {
  await roots(root,synthetic);
  const handle = await open(guardPath(root),constants.O_RDWR|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let retained = false;
  try {
    await verifyFd(root,handle.fd,identity,synthetic);
    if (!await tryFlock(handle.fd,provenance)) return null;
    await verifyFd(root,handle.fd,identity,synthetic);
    retained = true;
    return handle;
  } finally { if (!retained) await handle.close(); }
}
async function probe(root,identity,synthetic){
  await roots(root,synthetic);await verifyFlock(synthetic);return probeVerifiedProgram(root,identity,synthetic);
}
async function assertFlockOnFd(fd, identity) {
  // Linux reports locks attached to this particular open-file-description in
  // fdinfo. A separate open of the same inode has no such line. Check before
  // any inherited acquisition so a prior holder exiting cannot turn a wrong
  // independent descriptor into an apparent inherited owner.
  const info=await readFile('/proc/self/fdinfo/'+fd,'utf8');
  const locks=info.split('\n').filter(line=>line.startsWith('lock:'));
  if(locks.length!==1)throw unavailable();
  const match=/^lock:\s+\d+: FLOCK\s+ADVISORY\s+WRITE\s+-?\d+\s+([0-9a-f]+):([0-9a-f]+):(\d+)\s+0 EOF$/iu.exec(locks[0]);
  if(!match)throw unavailable();
  const dev=BigInt(identity.dev);
  const major=((dev&0x00000000000fff00n)>>8n)|((dev&0xfffff00000000000n)>>32n);
  const minor=(dev&0xffn)|((dev&0x00000ffffff00000n)>>12n);
  if(BigInt('0x'+match[1])!==major||BigInt('0x'+match[2])!==minor||match[3]!==identity.ino)throw unavailable();
}
async function finishHeld(root,fd,identity,synthetic,independent,provenance){
  if(independent){await independent.close();throw unavailable();}
  await assertFlockOnFd(fd,identity);
  if(!await tryFlock(fd,provenance))throw unavailable(); // exact inherited OFD must already own the kernel lock.
  await assertFlockOnFd(fd,identity);
  await verifyFd(root,fd,identity,synthetic);
}
async function verifyProvenanceHeld(root,fd,identity,provenance){
  // Retain every independent OFD and same-descriptor check. Only repeated
  // package-query subprocesses are replaced by the exact per-guard baseline.
  // A fresh version command and named/held bytes still bracket the real proof.
  let started=performance.now(),elapsed=0;
  try{
    provenance.snapshot.verify();
    if(await flockVersion()!==provenance.version)throw prerequisite('flock-version');
    verifyProvenancePrograms(provenance);
    elapsed=performance.now()-started;started=undefined;
    await finishHeld(root,fd,identity,false,await probeVerifiedProgram(root,identity,false,provenance),provenance);
    started=performance.now();provenance.snapshot.verify();
  }finally{recordRestoreProofMetric('kernel-prerequisite',elapsed+(started===undefined?0:performance.now()-started));}
}
async function verifyHeld(root,fd,identity,synthetic,provenance){
  try{
    await verifyFd(root,fd,identity,synthetic);
    await assertFlockOnFd(fd,identity);
    if(provenance){if(synthetic)throw unavailable();await verifyProvenanceHeld(root,fd,identity,provenance);}
    else await finishHeld(root,fd,identity,synthetic,await probe(root,identity,synthetic));
  }catch(error){provenance?.snapshot.poison();throw error;}
}
function mint(root,handle,identity,synthetic,lease,provenance=undefined){
  const token=Object.freeze(Object.create(null));
  guards.set(token,{root,handle,identity,synthetic,lease,provenance,state:'open',tail:Promise.resolve()});
  return token;
}
async function create(root, lease, synthetic) {
  await assertActualRuntimeLockHeld(root,lease);
  await roots(root,synthetic);
  // Production observes exact installed package ownership before any guard
  // file creation. Synthetic and recovery paths never receive this receipt.
  const provenance=synthetic?undefined:await prepareGuardProvenance();
  if(synthetic)await verifyFlock(true);
  let keep=false,handle;
  try{
    const path=guardPath(root),before=await metadata(path);
    handle=await open(path,constants.O_RDWR|constants.O_NOFOLLOW|constants.O_NONBLOCK|
      (before===null?constants.O_CREAT|constants.O_EXCL:0),0o600);
    if(before===null){
      await handle.writeFile(guardBytes);await handle.sync();
      const directory=await open(dirname(path),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
      try { await directory.sync(); } finally { await directory.close(); }
    }
    const identity=kernelGuardIdentity(await handle.stat({bigint:true}));
    await verifyFd(root,handle.fd,identity,synthetic);provenance?.snapshot.verify();
    if (!await tryFlock(handle.fd,provenance)) throw unavailable();
    await verifyHeld(root,handle.fd,identity,synthetic,provenance);
    await assertActualRuntimeLockHeld(root,lease);provenance?.snapshot.verify();
    keep=true;return mint(root,handle,identity,synthetic,lease,provenance);
  }finally{if(!keep){try{await handle?.close();}finally{provenance?.snapshot.close();}}}
}
export const acquireOwnerKernelGuard = (root,lease) => create(root,lease,false);
export const acquireSyntheticOwnerKernelGuard = (root,lease) => create(root,lease,true);
function binding(root,token) {
  const value=token&&typeof token==='object'?guards.get(token):undefined;
  if (!value || value.root!==root) throw unavailable();
  return value;
}
function liveGuard(token,value){
  if(guards.get(token)!==value||value.state!=='open')throw unavailable();
  value.provenance?.snapshot.assertUsable();
}
/** Serialize actual proofs only within one private guard. A release marks the
 * binding closing before waiting; a failed check permanently fences it. */
async function proveGuard(root,token,value){
  liveGuard(token,value);
  const proof=value.tail.then(async()=>{
    liveGuard(token,value);
    try{await verifyHeld(root,value.handle.fd,value.identity,value.synthetic,value.provenance);liveGuard(token,value);}
    catch(error){if(value.state==='open')value.state='failed';value.provenance?.snapshot.poison();throw error;}
  });
  value.tail=proof.catch(()=>undefined);await proof;liveGuard(token,value);
}
export async function assertOwnerKernelGuard(root,token,synthetic,lease) {
  const value=binding(root,token);
  if(value.synthetic!==synthetic||(lease!==undefined&&value.lease!==lease))throw unavailable();
  await proveGuard(root,token,value);liveGuard(token,value);return value.identity;
}
export async function ownerKernelDescriptor(root,guard) {
  const value=binding(root,guard);
  await proveGuard(root,guard,value);liveGuard(guard,value);
  return Object.freeze({fd:value.handle.fd,identity:value.identity});
}
export async function releaseOwnerKernelGuard(root,guard) {
  const value=binding(root,guard);
  if(value.state==='closing')throw unavailable();
  value.state='closing';value.provenance?.snapshot.poison();await value.tail;
  if(guards.get(guard)!==value)throw unavailable();
  await verifyFd(root,value.handle.fd,value.identity,value.synthetic);
  if(guards.get(guard)!==value)throw unavailable();guards.delete(guard);
  // Never LOCK_UN: closing only this exact local FD preserves every child's inherited OFD lock.
  try{await value.handle.close();}finally{value.provenance?.snapshot.close();}
}
export const verifyInheritedOwnerKernelGuard = (root,identity) => verifyHeld(root,inheritedFd,identity,false);
export const verifyInheritedSyntheticOwnerKernelGuard = (root,identity) => verifyHeld(root,inheritedFd,identity,true);
export async function acquireKernelRecoveryProbe(root,identity,synthetic) {
  const handle=await probe(root,identity,synthetic);
  return handle?mint(root,handle,Object.freeze({...identity}),synthetic,undefined):null;
}
