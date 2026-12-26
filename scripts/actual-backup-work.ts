import { randomBytes } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { mkdtemp, readdir, rm, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  closeRotationHandles, fdPath, listBoundedNames, metadata, openMaintenanceParents, openPrivateFile, privateDirectory,
  readPrivateBytes, sameFile, verifyRotationScope, writeExclusivePrivateFile,
} from './maintenance-rotation-files.js';
import { inspectRetiredMaintenanceClear } from './maintenance-journal-history.js';
import { assertActualRuntimeLockHeld } from './actual-runtime-lock.mjs';

const unresolvedStage=(name:string)=>name.startsWith('.backup-stage-')||name.startsWith('.backup-work-')||
  name.startsWith('.personal-budget-restore-stage-')||name.startsWith('.full-restore-review-');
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

interface BackupStage<T> { readonly stageName: string; readonly value: T }

/**
 * Both directories are generated beneath the approved private backup path.
 * Only the positively identified plaintext workspace is recursively removed.
 * The encrypted stage is always retained until explicit durable pair proof.
 */
export async function prepareCanonicalBackupStage<T>(
  root: string, lease: unknown, backupDir: string,
  prepare: (work: string, stage: string) => Promise<T>,
): Promise<BackupStage<T>> {
  const handles: FileHandle[] = [];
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
    let value: T;
    try {
      value = await prepare(work.canonical, stage.canonical);
    } finally {
      // No recursive deletion of unknown, replaced, or foreign staging paths.
      await verifyRotationScope(root, lease, parents, [directory, stage, work]);
      await rm(join(fdPath(directory.handle), workName), { recursive: true, force: false });
      await directory.handle.sync();
      if (await metadata(join(fdPath(directory.handle), workName))) throw unresolved();
    }
    await verifyRotationScope(root, lease, parents, [directory, stage]);
    return { stageName, value };
  } finally { await closeRotationHandles(handles); }
}
