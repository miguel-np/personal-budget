import { createHash,randomBytes } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { mkdtemp, readdir, rm, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  closeRotationHandles, fdPath, listBoundedNames, metadata, openMaintenanceParents, openPrivateFile, privateDirectory,
  readPrivateBytes, sameFile, sameIdentity, verifyPrivateFile, verifyRotationScope, writeExclusivePrivateFile, type PrivateDirectory, type MaintenanceParents,
} from './maintenance-rotation-files.js';
import { inspectRetiredMaintenanceClear } from './maintenance-journal-history.js';
import { isCanonicalBackupArchiveName } from './backup-durable-publication.js';
import { checksumSidecarContents } from './backup-restore.js';
import { assertActualRuntimeLockHeld } from './actual-runtime-lock.mjs';

const unresolvedStage=(name:string)=>name.startsWith('.backup-stage-')||name.startsWith('.backup-work-')||
  name.startsWith('.personal-budget-restore-stage-')||name.startsWith('.full-restore-review-')||name.startsWith('.full-restore-journal')||name.startsWith('.full-restore-preserved-');
const unresolved = () => new Error('Unconfirmed prior maintenance or backup stage. Preserve existing files; inspect them before another backup.');

/** Standalone CLI only until a real owned-API stop capability exists. */
export async function assertStandaloneBackupClear(root: string, lease: unknown, backupDir: string): Promise<void> {
  await assertActualRuntimeLockHeld(root, lease);
  if ((await inspectRetiredMaintenanceClear(root, lease)).kind !== 'clear') throw unresolved();
  await assertBackupWorkspaceClear(root,lease,backupDir);
}

/** Shared stage guard; supervised operations validate their own journal. */
export async function assertBackupWorkspaceClear(root:string,lease:unknown,backupDir:string):Promise<void> {
  const handles: FileHandle[] = [];
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const directory = await privateDirectory(join(fdPath(parents.hardened.handle), 'backups'), backupDir, handles);
    const [names,hardenedNames]=await Promise.all([listBoundedNames(directory,2_000),listBoundedNames(parents.hardened,2_000)]);
    if(names.some(unresolvedStage)||hardenedNames.some(unresolvedStage))throw unresolved();
    await verifyRotationScope(root, lease, parents, [directory]);
  } finally { await closeRotationHandles(handles); }
}

export interface StandaloneBackupKey { readonly bytes: Buffer; readonly identity: BigIntStats }
type DirectoryIdentity = Readonly<Record<'dev'|'ino'|'uid'|'gid'|'mode',string>>;
type KeyIdentity = DirectoryIdentity & Readonly<Record<'nlink'|'size'|'mtimeNs'|'ctimeNs',string>>;
export type ReviewedBackupKey =
  | {readonly kind:'existing';readonly identity:KeyIdentity}
  | {readonly kind:'absent';readonly empty:true;readonly backupDirectory:DirectoryIdentity};

function identityMatches(info:BigIntStats, expected:DirectoryIdentity|KeyIdentity, keys:readonly (keyof KeyIdentity)[]):boolean {
  return keys.every(key=>String(info[key]) === (expected as KeyIdentity)[key]);
}
const dirKeys=['dev','ino','uid','gid','mode'] as const;
const fileKeys=[...dirKeys,'nlink','size','mtimeNs','ctimeNs'] as const;

async function verifyReviewedKey(path:string,backups:Awaited<ReturnType<typeof privateDirectory>>,reviewed:ReviewedBackupKey):Promise<void> {
  const current=await metadata(path);
  if(reviewed.kind==='existing'){
    if(!current||!current.isFile()||!identityMatches(current,reviewed.identity,fileKeys))throw unresolved();
  }else if(reviewed.kind!=='absent'||reviewed.empty!==true||current||
      !identityMatches(backups.info,reviewed.backupDirectory,dirKeys)||(await readdir(fdPath(backups.handle))).length!==0)throw unresolved();
}

/** Standalone explicit first copy may initialize a key only in a positively empty
 * backup directory. Existing keys are read without chmod, replacement or links.
 */
export async function readOrInitializeStandaloneKey(root: string, lease: unknown, backupDir: string, keyFile: string, reviewed?:ReviewedBackupKey): Promise<StandaloneBackupKey> {
  const handles: FileHandle[] = [];
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const backups = await privateDirectory(join(fdPath(parents.hardened.handle), 'backups'), backupDir, handles);
    if (keyFile !== join(parents.hardened.canonical, 'backup-key.bin')) throw unresolved();
    const path = join(fdPath(parents.hardened.handle), 'backup-key.bin');
    let created:BigIntStats|undefined;
    if(reviewed)await verifyReviewedKey(path,backups,reviewed);
    if (reviewed?.kind==='absent'||!await metadata(path)) {
      if(reviewed?.kind==='existing')throw unresolved();
      if ((await readdir(fdPath(backups.handle))).length !== 0) throw new Error('Existing backup files require their original key. Preserve the files and restore their key before making another backup.');
      await verifyRotationScope(root, lease, parents, [backups]);
      created=await writeExclusivePrivateFile(path, randomBytes(32));
      await parents.hardened.handle.sync();
    }
    const original = await openPrivateFile(path, 32n, handles);
    if(created&&!sameFile(created,original.info))throw unresolved();
    if(reviewed?.kind==='existing'&&!identityMatches(original.info,reviewed.identity,fileKeys))throw unresolved();
    if (original.info.size !== 32n) throw unresolved();
    const key = await readPrivateBytes(original);
    await verifyRotationScope(root, lease, parents, [backups]);
    return { bytes: key, identity: original.info };
  } finally { await closeRotationHandles(handles); }
}

/** No automatic recreation or readback against a different original inode. */
export async function assertStandaloneKeyUnchanged(root: string, lease: unknown, key: StandaloneBackupKey): Promise<void> {
  const handles: FileHandle[] = [];
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const original = await openPrivateFile(join(fdPath(parents.hardened.handle), 'backup-key.bin'), 32n, handles);
    if (!sameFile(key.identity, original.info) || !(await readPrivateBytes(original)).equals(key.bytes)) throw unresolved();
    await verifyRotationScope(root, lease, parents);
  } finally { await closeRotationHandles(handles); }
}

declare const canonicalStageBrand:unique symbol;
export interface CanonicalBackupStageProof {readonly [canonicalStageBrand]:true}
interface StageBinding {
  readonly root:string;readonly lease:unknown;readonly directory:PrivateDirectory;
  readonly parents:MaintenanceParents;readonly stage:PrivateDirectory;readonly work:PrivateDirectory;workPresent:boolean;
}
const stages=new WeakMap<object,StageBinding>();
interface BackupStage<T> { readonly stageName:string;readonly value:T;readonly stageProof:CanonicalBackupStageProof }

/** A proof identifies only the exact privately created work/stage directory
 * identities under this live lease; it grants no archive or restore authority.
 * The restore caller must independently verify its own durable journal. */
export async function assertCanonicalBackupStage(root:string,lease:unknown,proof:unknown):Promise<void>{
  const binding=proof&&typeof proof==='object'?stages.get(proof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease)throw unresolved();
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles);
    const directory=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),binding.directory.canonical,handles);
    const stageName=basename(binding.stage.canonical),workName=basename(binding.work.canonical);
    const stage=await privateDirectory(join(fdPath(directory.handle),stageName),binding.stage.canonical,handles);
    const work=binding.workPresent?await privateDirectory(join(fdPath(directory.handle),workName),binding.work.canonical,handles):null;
    const anchors=[parents.local,parents.hardened,directory,stage];
    const expected=[binding.parents.local,binding.parents.hardened,binding.directory,binding.stage];
    if(work){anchors.push(work);expected.push(binding.work);}
    else if(await metadata(join(fdPath(directory.handle),workName)))throw unresolved();
    if(anchors.some((anchor,index)=>!sameIdentity(anchor.info,expected[index]!.info)))throw unresolved();
    await verifyKnownStageNames(parents,directory,stageName,work?workName:null);
    await verifyRotationScope(root,lease,parents,work?[directory,stage,work]:[directory,stage]);
    await verifyKnownStageNames(parents,directory,stageName,work?workName:null);
  }catch(error){stages.delete(proof as object);throw error;}
  finally{try{await closeRotationHandles(handles);}catch(error){stages.delete(proof as object);throw error;}}
}
/** Recheck the exact two singly linked, privately staged files before
 * recording the canonical engine's authenticated prepared milestone. */
export async function assertPreparedCanonicalBackupStage(root:string,lease:unknown,proof:unknown,name:string,digest:string):Promise<void>{
  if(!isCanonicalBackupArchiveName(name)||!/^[a-f0-9]{64}$/u.test(digest))throw unresolved();
  await assertCanonicalBackupStage(root,lease,proof);
  const binding=stages.get(proof as object);
  if(!binding||binding.workPresent)throw unresolved();
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles);
    const directory=await privateDirectory(join(fdPath(parents.hardened.handle),'backups'),binding.directory.canonical,handles);
    const stage=await privateDirectory(join(fdPath(directory.handle),basename(binding.stage.canonical)),binding.stage.canonical,handles);
    if(!sameIdentity(binding.stage.info,stage.info))throw unresolved();
    const names=await listBoundedNames(stage,2);
    if(names.length!==2||names[0]!==name||names[1]!==name+'.sha256')throw unresolved();
    const archive=await openPrivateFile(join(fdPath(stage.handle),name),BigInt(Number.MAX_SAFE_INTEGER),handles);
    const sidecar=await openPrivateFile(join(fdPath(stage.handle),name+'.sha256'),4096n,handles);
    const hash=createHash('sha256');
    for await(const chunk of archive.handle.createReadStream({autoClose:false}))hash.update(chunk as Buffer);
    if(hash.digest('hex')!==digest||!(await readPrivateBytes(sidecar)).equals(Buffer.from(checksumSidecarContents(name,digest))))throw unresolved();
    await verifyPrivateFile(archive);await verifyPrivateFile(sidecar);
    await verifyRotationScope(root,lease,parents,[directory,stage]);
    await assertCanonicalBackupStage(root,lease,proof);
    await verifyPrivateFile(archive);await verifyPrivateFile(sidecar);
  }catch(error){stages.delete(proof as object);throw error;}
  finally{try{await closeRotationHandles(handles);}catch(error){stages.delete(proof as object);throw error;}}
}
async function verifyKnownStageNames(parents:MaintenanceParents,directory:PrivateDirectory,stageName:string,workName:string|null):Promise<void>{
  const [backupNames,hardenedNames]=await Promise.all([listBoundedNames(directory,2_000),listBoundedNames(parents.hardened,2_000)]);
  // The full-restore journal itself is checked by the distinct restore authority,
  // not treated as an ordinary workspace or selected via a caller-provided name.
  if(hardenedNames.some(name=>unresolvedStage(name)&&name!=='.full-restore-journal')||
     backupNames.some(name=>unresolvedStage(name)&&name!==stageName&&name!==workName))throw unresolved();
}


/**
 * Both directories are generated beneath the approved private backup path.
 * Only the positively identified plaintext workspace is recursively removed.
 * The encrypted stage is always retained until explicit durable pair proof.
 */
export async function prepareCanonicalBackupStage<T>(
  root: string, lease: unknown, backupDir: string,
  prepare: (work:string,stage:string,stageProof:CanonicalBackupStageProof) => Promise<T>,
): Promise<BackupStage<T>> {
  const handles: FileHandle[] = [];
  let stageProof:CanonicalBackupStageProof|undefined;
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const directory = await privateDirectory(join(fdPath(parents.hardened.handle), 'backups'), backupDir, handles);
    await verifyRotationScope(root, lease, parents, [directory]);
    const staged = await mkdtemp(join(fdPath(directory.handle), '.backup-stage-'));
    const stageName = basename(staged);
    const stage = await privateDirectory(staged, join(backupDir, stageName), handles);
    // Persist the encrypted stage marker before any container state change.
    await directory.handle.sync();
    const workPath = await mkdtemp(join(fdPath(directory.handle), '.backup-work-'));
    const workName = basename(workPath);
    const work = await privateDirectory(workPath, join(backupDir, workName), handles);
    await directory.handle.sync();
    await verifyRotationScope(root, lease, parents, [directory, stage, work]);
    stageProof=Object.freeze(Object.create(null)) as CanonicalBackupStageProof;
    const binding={root,lease,parents,directory,stage,work,workPresent:true};
    stages.set(stageProof,binding);
    let value:T;
    try {
      value = await prepare(work.canonical, stage.canonical,stageProof);
    } finally {
      // No recursive deletion of unknown, replaced, or foreign staging paths.
      await verifyRotationScope(root, lease, parents, [directory, stage, work]);
      await rm(join(fdPath(directory.handle), workName), { recursive: true, force: false });
      await directory.handle.sync();
      if (await metadata(join(fdPath(directory.handle), workName))) throw unresolved();
      binding.workPresent=false;
    }
    await verifyRotationScope(root, lease, parents, [directory, stage]);
    return { stageName, value,stageProof };
  }catch(error){if(stageProof)stages.delete(stageProof);throw error;}
  finally{try{await closeRotationHandles(handles);}catch(error){if(stageProof)stages.delete(stageProof);throw error;}}
}
