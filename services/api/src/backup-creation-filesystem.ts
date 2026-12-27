import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath, statfs, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { assertApprovedRuntimeOwnerLease } from '../../../scripts/actual-runtime-lock.mjs';

export type BackupCreationReason = 'ready' | 'owner_unverified' | 'budget_unavailable' | 'key_unavailable' |
  'space_unavailable' | 'maintenance_pending' | 'unsupported';
type UnavailableReason = Exclude<BackupCreationReason, 'ready'>;
export interface BackupDirectoryIdentity {
  readonly dev: string; readonly ino: string; readonly uid: string; readonly gid: string; readonly mode: string;
}
export interface BackupFileIdentity extends BackupDirectoryIdentity {
  readonly nlink: string; readonly size: string; readonly mtimeNs: string; readonly ctimeNs: string;
}
export type BackupKeyExpectation =
  | { readonly kind: 'existing'; readonly identity: BackupFileIdentity }
  | { readonly kind: 'absent'; readonly empty: true; readonly backupDirectory: BackupDirectoryIdentity };
export interface BackupCreationDirectories {
  readonly root: BackupDirectoryIdentity; readonly local: BackupDirectoryIdentity; readonly hardened: BackupDirectoryIdentity;
  readonly backups: BackupDirectoryIdentity; readonly actual: BackupDirectoryIdentity; readonly appState: BackupDirectoryIdentity;
  readonly legacy: BackupDirectoryIdentity;
}
export type BackupCreationFilesystem =
  | { readonly available: false; readonly reason: UnavailableReason }
  | { readonly available: true; readonly key: 'existing' | 'will_create'; readonly keyExpectation: BackupKeyExpectation;
      readonly directories: BackupCreationDirectories; readonly requiredBytes: string };

const maxNames = 2_000;
const maxSourceEntries = 20_000;
const maxDepth = 24;
const archivePattern = /^personal-budget-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tar\.gz\.enc$/u;
class Unavailable extends Error { constructor(readonly reason: UnavailableReason) { super('Backup creation preflight unavailable.'); } }
const reject = (reason: UnavailableReason): never => { throw new Unavailable(reason); };
const fdPath = (handle: FileHandle) => '/proc/self/fd/' + handle.fd;
interface Anchor { readonly handle: FileHandle; readonly canonical: string; readonly info: BigIntStats }
function identity(info: BigIntStats): BackupDirectoryIdentity {
  return { dev: info.dev.toString(), ino: info.ino.toString(), uid: info.uid.toString(), gid: info.gid.toString(), mode: info.mode.toString() };
}
function fileIdentity(info: BigIntStats): BackupFileIdentity {
  return { ...identity(info), nlink: info.nlink.toString(), size: info.size.toString(), mtimeNs: info.mtimeNs.toString(), ctimeNs: info.ctimeNs.toString() };
}
function same(a: BigIntStats, b: BigIntStats | null): boolean {
  return b !== null && a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid && a.mode === b.mode &&
    a.nlink === b.nlink && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
function owned(info: BigIntStats, mask: bigint): boolean {
  return info.uid === BigInt(process.getuid!()) && info.gid === BigInt(process.getgid!()) &&
    info.ino > 0n && (info.mode & mask) === 0n;
}
async function metadata(path: string): Promise<BigIntStats | null> {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null; throw error; }
}

async function anchorDirectory(path: string, canonical: string, mask: bigint, handles: FileHandle[]): Promise<Anchor> {
  const before = await lstat(path, { bigint: true });
  if (!before.isDirectory() || !owned(before, mask) || (before.mode & 0o700n) !== 0o700n || await realpath(path) !== canonical) reject('unsupported');
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  handles.push(handle);
  const info = await handle.stat({ bigint: true });
  if (!same(before, info) || await realpath(fdPath(handle)) !== canonical) reject('unsupported');
  return { handle, canonical, info };
}
async function verifyAnchor(anchor: Anchor): Promise<void> {
  if (!same(anchor.info, await anchor.handle.stat({ bigint: true })) ||
      !same(anchor.info, await metadata(anchor.canonical)) || await realpath(fdPath(anchor.handle)) !== anchor.canonical) reject('unsupported');
}
async function names(anchor: Anchor, limit: number, reason: UnavailableReason): Promise<Set<string>> {
  const found = new Set<string>();
  const dir = await opendir(fdPath(anchor.handle), { bufferSize: 1 });
  try {
    while (found.size < limit) {
      const entry = await dir.read();
      if (!entry) return found;
      if (found.has(entry.name)) reject(reason);
      found.add(entry.name);
    }
    if (await dir.read()) reject(reason);
    return found;
  } finally { await dir.close(); }
}
function canonicalArchive(name: string): boolean {
  const match=archivePattern.exec(name);
  if (!match) return false;
  const stamp=match[1]+'-'+match[2]+'-'+match[3]+'T'+match[4]+':'+match[5]+':'+match[6]+'.000Z';
  const date=new Date(stamp);
  return Number.isFinite(date.getTime()) && date.toISOString()===stamp;
}
function pendingNames(values: Set<string>, allowLiveLock = false): boolean {
  return [...values].some(name => (!allowLiveLock&&name === '.runtime-operation.lock') || name === '.runtime-owner-recovery.json' ||
    name.startsWith('.backup-stage-') || name.startsWith('.backup-work-') ||
    name.startsWith('.personal-budget-restore-stage-') || name.startsWith('.full-restore-review-') || name.startsWith('.full-restore-journal') || name.startsWith('.full-restore-preserved-'));
}
function privateReadableFile(info: BigIntStats | null, max: bigint): info is BigIntStats {
  return info !== null && info.isFile() && owned(info, 0o077n) && (info.mode & 0o400n) !== 0n &&
    info.nlink === 1n && info.size > 0n && info.size <= max;
}
interface CheckedPair { readonly path:string; readonly info:BigIntStats }
async function validateExistingPairs(backups: Anchor, entries: Set<string>): Promise<CheckedPair[]> {
  const checked:CheckedPair[]=[];
  for (const name of entries) {
    const isArchive=canonicalArchive(name);
    const isSidecar=name.endsWith('.sha256')&&canonicalArchive(name.slice(0,-7));
    if ((!isArchive&&!isSidecar) || (isArchive&&!entries.has(name+'.sha256')) ||
        (isSidecar&&!entries.has(name.slice(0,-7)))) reject('maintenance_pending');
    const path=join(fdPath(backups.handle),name),info=await metadata(path);
    if(!privateReadableFile(info,isSidecar?4096n:BigInt(Number.MAX_SAFE_INTEGER))) reject('maintenance_pending');
    checked.push({path,info:info!});
  }
  return checked;
}
interface InspectedKey { readonly expectation:BackupKeyExpectation; readonly file?:{handle:FileHandle;info:BigIntStats};readonly pairs:CheckedPair[] }
async function inspectKey(hardened: Anchor, backups: Anchor, entries: Set<string>, hardenedNames: Set<string>, handles: FileHandle[]): Promise<InspectedKey> {
  const path=join(fdPath(hardened.handle),'backup-key.bin');
  const before=await metadata(path);
  if (before===null) {
    if(entries.size!==0) reject('key_unavailable');
    if([...hardenedNames].some(name=>name.startsWith('.maintenance-journal')||name.startsWith('.maintenance-history'))) reject('maintenance_pending');
    await verifyAnchor(backups);await verifyAnchor(hardened);
    if(await metadata(path)!==null) reject('key_unavailable');
    return {expectation:{kind:'absent',empty:true,backupDirectory:identity(backups.info)},pairs:[]};
  }
  if (!privateReadableFile(before,32n) || before.size!==32n || (before.mode&0o777n)!==0o600n) reject('key_unavailable');
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  handles.push(handle);
  if(!same(before,await handle.stat({bigint:true}))||!same(before,await metadata(path))) reject('key_unavailable');
  const pairs=await validateExistingPairs(backups,entries);
  // Never read key bytes. The parent must still revalidate this original file
  // and read it only in the canonical engine after explicit confirmation.
  return {expectation:{kind:'existing',identity:fileIdentity(before)},file:{handle,info:before},pairs};
}

interface SizeEstimate { entries: number; bytes: bigint }
async function estimateDirectory(anchor: Anchor, depth: number, estimate: SizeEstimate): Promise<void> {
  if(depth>maxDepth)reject('space_unavailable');
  const items=await names(anchor,maxSourceEntries,'space_unavailable');
  for(const name of items){
    estimate.entries++;
    if(estimate.entries>maxSourceEntries)reject('space_unavailable');
    const path=join(fdPath(anchor.handle),name),info=await metadata(path);
    if(!info||!owned(info,0o022n))reject('space_unavailable');
    const checked=info!;
    if(checked.isDirectory()){
      const handles:FileHandle[]=[];
      try{
        const child=await anchorDirectory(path,join(anchor.canonical,name),0o022n,handles);
        await estimateDirectory(child,depth+1,estimate);await verifyAnchor(child);
      }finally{for(const handle of handles.reverse())await handle.close();}
    }else if(checked.isFile()&&checked.nlink===1n&&checked.size>=0n) {
      estimate.bytes+=checked.size;
      if(!same(checked,await metadata(path)))reject('space_unavailable');
    }else reject('space_unavailable');
  }
}
async function requiredSpace(backups: Anchor, sources: readonly Anchor[]): Promise<bigint> {
  try {
    const estimate:SizeEstimate={entries:0,bytes:0n};
    for(const source of sources)await estimateDirectory(source,0,estimate);
    // Staged raw copy, compressed archive, encrypted archive, independent
    // canonical decrypt/verify tree and filesystem headroom. The legacy SDK
    // directory is deliberately overestimated, never read for financial data.
    const conservative=6n*(estimate.bytes+BigInt(estimate.entries)*65536n+16n*1024n*1024n);
    const required=conservative>128n*1024n*1024n?conservative:128n*1024n*1024n;
    const space=await statfs(fdPath(backups.handle),{bigint:true});
    if(space.bavail*space.bsize<required||space.ffree<BigInt(estimate.entries)*3n+128n)reject('space_unavailable');
    return required;
  } catch { return reject('space_unavailable'); }
}

async function recheckKeyAndPairs(hardened:Anchor,inspected:InspectedKey):Promise<void>{
    for(const pair of inspected.pairs)if(!same(pair.info,await metadata(pair.path)))reject('maintenance_pending');
    if(inspected.file&&!same(inspected.file.info,await inspected.file.handle.stat({bigint:true})))reject('key_unavailable');
    const currentKey=await metadata(join(fdPath(hardened.handle),'backup-key.bin'));
    if(inspected.expectation.kind==='absent'?currentKey!==null:currentKey===null||JSON.stringify(fileIdentity(currentKey))!==JSON.stringify(inspected.expectation.identity))reject('key_unavailable');
}

/** Fixed approved paths, read-only metadata, no key/archive payloads and no live owner proof. */
async function scanBackupCreationFilesystem(root: string, allowLiveLock: boolean): Promise<BackupCreationFilesystem> {
  const handles:FileHandle[]=[];
  try {
    if(process.platform!=='linux'||!isAbsolute(root)||!process.getuid?.()||!process.getgid?.())reject('unsupported');
    const project=await anchorDirectory(root,root,0o022n,handles);
    const local=await anchorDirectory(join(fdPath(project.handle),'.local'),join(root,'.local'),0o077n,handles);
    const hardened=await anchorDirectory(join(fdPath(local.handle),'hardened'),join(local.canonical,'hardened'),0o077n,handles);
    const child=(name:string)=>anchorDirectory(join(fdPath(hardened.handle),name),join(hardened.canonical,name),0o077n,handles);
    const backups=await child('backups'),actual=await child('actual-server-data'),appState=await child('app-state'),legacy=await child('actual-api');
    const hardenedNames=await names(hardened,maxNames,'maintenance_pending'),entries=await names(backups,maxNames,'maintenance_pending');
    if(pendingNames(hardenedNames,allowLiveLock)||pendingNames(entries))reject('maintenance_pending');
    const inspected=await inspectKey(hardened,backups,entries,hardenedNames,handles);
    const keyExpectation=inspected.expectation;
    const required=await requiredSpace(backups,[actual,appState,legacy]);
    for(const item of [project,local,hardened,backups,actual,appState,legacy])await verifyAnchor(item);
    await recheckKeyAndPairs(hardened,inspected);
    const state=keyExpectation.kind==='existing'?'existing':'will_create';
    return {available:true,key:state,keyExpectation,requiredBytes:required.toString(),
      directories:{root:identity(project.info),local:identity(local.info),hardened:identity(hardened.info),backups:identity(backups.info),
        actual:identity(actual.info),appState:identity(appState.info),legacy:identity(legacy.info)}};
  } catch(error) {
    return {available:false,reason:error instanceof Unavailable?error.reason:'unsupported'};
  }finally{for(const handle of handles.reverse())await handle.close().catch(()=>undefined);}
}

/** Child preview never permits any runtime operation lock. */
export const readBackupCreationFilesystem=(root:string)=>scanBackupCreationFilesystem(root,false);

/** Parent-only exact same scanner, before journal/key creation under the live approved owner lease. */
export async function readBackupCreationFilesystemUnderOwnerLease(root:string,lease:unknown,ownerBootId:string):Promise<BackupCreationFilesystem>{
  try{
    await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId);
    const result=await scanBackupCreationFilesystem(root,true);
    await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId);
    return result;
  }catch{return{available:false,reason:'owner_unverified'};}
}
