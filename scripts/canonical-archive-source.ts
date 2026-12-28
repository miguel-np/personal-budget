import type { BigIntStats } from 'node:fs';
import { createHash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';
import type { ValidatedActualRuntime } from './actual-runtime-preflight.js';
import { checksumSidecarContents } from './backup-restore.js';
import { readPrivateBytes, verifyPrivateFile, sameFile, sameIdentity, fdPath, openPrivateFile, type PrivateFile, type PrivateDirectory, type MaintenanceParents } from './maintenance-rotation-files.js';

const unavailable = () => new Error('Full restore review unavailable. Preserve the archive, checksum and original key; no restore was attempted.');

/** Canonical ciphertext and original-key checks used within held descriptor scopes. */
export async function copyCiphertext(source: PrivateFile, path: string): Promise<string> {
  const destination = await open(path, 'wx', 0o600);
  const hash = createHash('sha256');
  let size = 0n;
  try {
    for await (const chunk of source.handle.createReadStream({ start: 0, end: Number(source.info.size) - 1, autoClose: false })) {
      size += BigInt(chunk.length);
      hash.update(chunk);
      const { bytesWritten } = await destination.write(chunk);
      if (bytesWritten !== chunk.length) throw unavailable();
    }
    if (size !== source.info.size) throw unavailable();
  } finally { await destination.close(); }
  await verifyPrivateFile(source);
  return hash.digest('hex');
}

export async function digestSource(source: PrivateFile): Promise<string> {
  const hash = createHash('sha256');
  let size = 0n;
  for await (const chunk of source.handle.createReadStream({ start: 0, end: Number(source.info.size) - 1, autoClose: false })) {
    hash.update(chunk); size += BigInt(chunk.length);
  }
  if (size !== source.info.size) throw unavailable();
  await verifyPrivateFile(source);
  return hash.digest('hex');
}
export async function recheckSourceBytes(archive: PrivateFile, sidecar: PrivateFile, key: PrivateFile, name: string, digest: string, originalKey: Buffer): Promise<void> {
  if (await digestSource(archive) !== digest) throw unavailable();
  exactSidecar(await readPrivateBytes(sidecar), name, digest);
  const reread = await readPrivateBytes(key);
  try { if (!reread.equals(originalKey)) throw unavailable(); }
  finally { reread.fill(0); }
}

export function exactSidecar(bytes: Buffer, name: string, digest: string): void {
  if (!bytes.equals(Buffer.from(checksumSidecarContents(name, digest)))) throw unavailable();
}

export interface CanonicalArchiveFileIdentity {
  readonly dev:string;readonly ino:string;readonly uid:string;readonly gid:string;readonly mode:string;
  readonly nlink:'1';readonly size:string;readonly mtimeNs:string;readonly ctimeNs:string;
}
export function fileEvidence(info:BigIntStats):CanonicalArchiveFileIdentity{
  if(info.nlink!==1n)throw unavailable();
  return Object.freeze({dev:String(info.dev),ino:String(info.ino),uid:String(info.uid),gid:String(info.gid),mode:String(info.mode),
    nlink:'1',size:String(info.size),mtimeNs:String(info.mtimeNs),ctimeNs:String(info.ctimeNs)});
}

export interface Readback {
  readonly directories: readonly BigIntStats[];
  readonly files: readonly BigIntStats[];
  readonly digest: string;
  readonly manifestHash: string;
  readonly keyHash: string;
  readonly runtime: ValidatedActualRuntime;
  readonly context: {readonly bootId:string;readonly contextHash:string} | null;
}
export function sameReadback(a: Readback, b: Readback): boolean {
  return a.directories.length === b.directories.length && a.files.length === b.files.length &&
    a.directories.every((info, index) => sameIdentity(info, b.directories[index]!)) &&
    a.files.every((info, index) => sameFile(info, b.files[index]!)) &&
    a.digest === b.digest && a.manifestHash === b.manifestHash && a.keyHash === b.keyHash &&
    JSON.stringify(a.runtime) === JSON.stringify(b.runtime) && JSON.stringify(a.context) === JSON.stringify(b.context);
}


/** Fixed already-anchored canonical paths only; enclosing authority is checked
 * by the caller before opening descriptors and again after reading. */
export async function openFixedArchivePair(parents:MaintenanceParents,backups:PrivateDirectory,archiveName:string,limit:bigint,handles:FileHandle[]){
  if(!isCanonicalBackupArchiveName(archiveName))throw unavailable();
  const path=join(fdPath(backups.handle),archiveName);
  const archive=await openPrivateFile(path,limit,handles);
  const sidecar=await openPrivateFile(path+'.sha256',4096n,handles);
  const key=await openPrivateFile(join(fdPath(parents.hardened.handle),'backup-key.bin'),32n,handles);
  if(key.info.size!==32n)throw unavailable();
  return {archive,sidecar,key};
}

/** Match the public inventory's normal-Stats Date projection from the
 * exact held descriptor. BigIntStats.mtimeMs truncates fractional milliseconds
 * while Stats.mtime may round them; this display value is not file identity. */
export async function matchesHeldArchiveInventoryMetadata(archive:PrivateFile,entry:{readonly sizeBytes:number;readonly modifiedAt:string}):Promise<boolean>{
  if(entry.sizeBytes!==Number(archive.info.size))return false;
  await verifyPrivateFile(archive);
  const observed=await archive.handle.stat();
  await verifyPrivateFile(archive);
  return Number.isFinite(observed.mtime.getTime())&&entry.modifiedAt===observed.mtime.toISOString();
}

/** Observe bytes from held private descriptors, not paths or a generic stage
 * waiver. The digest/identity comparison and operation fence remain mandatory
 * in the calling authorization scope. Raw key bytes never leave this helper. */
export async function observeFixedArchiveReadback(parents:MaintenanceParents,backups:PrivateDirectory,files:readonly PrivateFile[],archiveName:string,runtime:ValidatedActualRuntime,manifestHash:string):Promise<Readback>{
  const [archive,sidecar,key]=files;
  if(files.length!==3||!archive||!sidecar||!key)throw unavailable();
  const digest=await digestSource(archive);
  exactSidecar(await readPrivateBytes(sidecar),archiveName,digest);
  const keyBytes=await readPrivateBytes(key);
  try{
    return {directories:[parents.local.info,parents.hardened.info,backups.info],files:files.map(file=>file.info),
      digest,manifestHash,keyHash:createHash('sha256').update(keyBytes).digest('hex'),runtime,context:null};
  }finally{keyBytes.fill(0);}
}

interface NamedReadback {readonly name:string;readonly expected:Readback}
interface HeldReadback extends NamedReadback {readonly files:readonly PrivateFile[]}
export type HeldArchivePair=readonly [HeldReadback,HeldReadback];
/** Open both exact private archive/sidecar/key sets together. This is only
 * file evidence; the caller must independently verify actual restore authority. */
export async function openHeldArchivePair(parents:MaintenanceParents,backups:PrivateDirectory,selected:NamedReadback,safety:NamedReadback,handles:FileHandle[]):Promise<HeldArchivePair>{
  if(selected.name===safety.name||selected.expected.digest===safety.expected.digest||
     selected.expected.keyHash!==safety.expected.keyHash||selected.expected.files.length!==3||safety.expected.files.length!==3||
     !sameFile(selected.expected.files[2]!,safety.expected.files[2]!))throw unavailable();
  async function held(input:NamedReadback):Promise<HeldReadback>{
    const {archive,sidecar,key}=await openFixedArchivePair(parents,backups,input.name,BigInt(Number.MAX_SAFE_INTEGER),handles);
    return {...input,files:[archive,sidecar,key]};
  }
  return [await held(selected),await held(safety)];
}
export async function verifyHeldArchivePairFiles(pair:HeldArchivePair):Promise<void>{
  for(const entry of pair)for(const file of entry.files)await verifyPrivateFile(file);
}
export async function verifyHeldArchivePair(parents:MaintenanceParents,backups:PrivateDirectory,pair:HeldArchivePair,runtime:ValidatedActualRuntime):Promise<void>{
  for(const entry of pair){
    const observed=await observeFixedArchiveReadback(parents,backups,entry.files,entry.name,runtime,entry.expected.manifestHash);
    if(!sameReadback(entry.expected,observed))throw unavailable();
  }
  // The selected FD remains held while safety is read; recheck both after
  // the last byte read rather than trusting its earlier observation.
  await verifyHeldArchivePairFiles(pair);
}
