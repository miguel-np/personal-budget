import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import {
  validKernelGuardIdentity, verifyInheritedOwnerKernelGuard, verifyInheritedSyntheticOwnerKernelGuard,
} from './maintenance-owner-kernel-lease.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const unavailable = () => new Error('Approved runtime owner could not be verified.');
function same(a, b) {
  return b?.isFile() && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino &&
    a.uid === b.uid && a.gid === b.gid && a.mode === b.mode && a.nlink === b.nlink &&
    a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
function exactFields(value, keys) {
  if (!value || Object.getPrototypeOf(value)!==Object.prototype || Reflect.ownKeys(value).length!==keys.length) throw unavailable();
  const fields=Object.getOwnPropertyDescriptors(value);
  if (!keys.every(key=>Object.hasOwn(fields[key]??{},'value'))) throw unavailable();
  return Object.fromEntries(keys.map(key=>[key,fields[key].value]));
}
export function parseApprovedOwnerRecord(value) {
  const {version,ownerBootId,imageId,platform,guard,ports}=exactFields(value,['version','ownerBootId','imageId','platform','guard','ports']);
  const privateGuard=exactFields(guard,['dev','ino']);
  const privatePorts=exactFields(ports,['api','frontend','private']);
  if (version!==2 || typeof ownerBootId!=='string' || !uuid.test(ownerBootId) ||
      typeof imageId!=='string' || !/^sha256:[a-f0-9]{64}$/u.test(imageId) || !['linux/amd64','linux/arm64'].includes(platform) ||
      !validKernelGuardIdentity(privateGuard) || privatePorts.api!==3000 || privatePorts.frontend!==4173 ||
      !Number.isSafeInteger(privatePorts.private) || privatePorts.private<1024 || privatePorts.private>65535 ||
      [3000,4173].includes(privatePorts.private)) throw unavailable();
  return Object.freeze({version:2,ownerBootId,imageId,platform,guard:Object.freeze(privateGuard),ports:Object.freeze(privatePorts)});
}

export async function readApprovedOwnerMarkerSnapshot(repositoryRoot) {
  const path=join(repositoryRoot,'.local','hardened','.runtime-owner.json');
  if (process.platform!=='linux' || await realpath(repositoryRoot)!==repositoryRoot || await realpath(path)!==path) throw unavailable();
  const before=await lstat(path,{bigint:true});
  if (!before.isFile() || before.uid!==BigInt(process.getuid()) || before.gid!==BigInt(process.getgid()) ||
      (before.mode&0o777n)!==0o600n || before.nlink!==1n || before.size<1n || before.size>4096n) throw unavailable();
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    if (!same(before,await handle.stat({bigint:true}))) throw unavailable();
    const bytes=Buffer.alloc(Number(before.size));
    const {bytesRead}=await handle.read(bytes,0,bytes.length,0);
    if(bytesRead!==bytes.length||!same(before,await handle.stat({bigint:true}))||!same(before,await lstat(path,{bigint:true}))||
      await realpath(path)!==path)throw unavailable();
    const record=parseApprovedOwnerRecord(JSON.parse(bytes.toString('utf8')));
    if(!bytes.equals(Buffer.from(JSON.stringify(record)+'\n')))throw unavailable();
    return {record,bytes,identity:before};
  }finally{await handle.close();}
}
export async function recheckApprovedOwnerMarker(repositoryRoot,snapshot) {
  const current=await readApprovedOwnerMarkerSnapshot(repositoryRoot);
  if(!same(snapshot.identity,current.identity)||!snapshot.bytes.equals(current.bytes))throw unavailable();
  return current.record;
}
async function assertMarker(repositoryRoot,ownerBootId,identity,expectedPrivatePort,synthetic) {
  try {
    const snapshot=await readApprovedOwnerMarkerSnapshot(repositoryRoot),record=snapshot.record;
    if(record.ownerBootId!==ownerBootId||record.imageId!==identity?.imageId||record.platform!==identity?.platform||
       (expectedPrivatePort!==undefined&&record.ports.private!==expectedPrivatePort))throw unavailable();
    if(synthetic)await verifyInheritedSyntheticOwnerKernelGuard(repositoryRoot,record.guard);
    else await verifyInheritedOwnerKernelGuard(repositoryRoot,record.guard);
    await recheckApprovedOwnerMarker(repositoryRoot,snapshot);
    return record;
  }catch{throw unavailable();}
}
/** Fixed marker and SAME inherited FD4 proof; a marker or IPC object alone is not permission. */
export const assertApprovedOwnerMarker=(root,ownerBootId,identity,expectedPrivatePort)=>assertMarker(root,ownerBootId,identity,expectedPrivatePort,false);
export const assertSyntheticKernelOwnerMarker=(root,ownerBootId,identity,expectedPrivatePort)=>assertMarker(root,ownerBootId,identity,expectedPrivatePort,true);
