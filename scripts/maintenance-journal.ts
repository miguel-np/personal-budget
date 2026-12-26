import { constants, type BigIntStats } from 'node:fs';
import { link, lstat, mkdir, open, opendir, realpath, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { assertActualRuntimeLockHeld,assertApprovedRuntimeOwnerLease } from './actual-runtime-lock.mjs';
import { assertDurableBackupPair } from './backup-durable-publication.js';
import { assertRetiredForNewIntent, inspectMaintenanceHistory,inspectRetiredMaintenanceClear } from './maintenance-journal-history.js';
import {
  initialJournalRecord, journalRecordName, nextJournalRecord, parseJournalEvent,
  parseStoredJournalRecord, serializeJournalRecord, terminal, validJournalTransition, type JournalRecord,
} from './maintenance-journal-record.js';

const journalDirectory = '.maintenance-journal';
const maxRecords = 6;
const maxRecordBytes = 4096;
const recordNamePattern = /^0[0-5]-(?:intent|archiving|prepared|published|restarting|complete|uncertain)\.json$/u;
const unavailable = () => new Error('Maintenance journal unavailable. Preserve existing journal and backup files; do not retry.');
const fdPath = (handle: FileHandle) => '/proc/self/fd/' + handle.fd;
const liveJournals = new WeakMap<object, JournalBinding>();
const writerLeases = new WeakSet<object>();
declare const journalBrand: unique symbol;

export interface MaintenanceJournalHandle { readonly [journalBrand]: true }
export type MaintenanceJournalInspection =
  | { readonly kind: 'absent' }
  | { readonly kind: 'blocked' }
  | { readonly kind: 'record'; readonly record: JournalRecord };

interface DirectoryAnchor {
  readonly canonical: string;
  readonly handle: FileHandle;
  readonly info: BigIntStats;
}
interface JournalContext {
  readonly local: DirectoryAnchor;
  readonly hardened: DirectoryAnchor;
  readonly journal: DirectoryAnchor;
}
interface RecordIdentity {
  readonly name: string;
  readonly info: BigIntStats;
}
interface JournalBinding {
  readonly root: string;
  readonly lease: object;
  readonly directories: readonly BigIntStats[];
  record: JournalRecord;
  records: readonly RecordIdentity[];
  busy: boolean;
  poisoned: boolean;
}

function supported(): boolean {
  return process.platform === 'linux' && typeof process.getuid === 'function' && typeof process.getgid === 'function';
}

function owned(info: BigIntStats): boolean {
  return info.uid === BigInt(process.getuid!()) && info.gid === BigInt(process.getgid!()) &&
    info.ino !== 0n && (info.mode & 0o077n) === 0n;
}

function sameIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid && a.mode === b.mode;
}

function sameFileData(a: BigIntStats, b: BigIntStats): boolean {
  return sameIdentity(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs;
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return sameFileData(a, b) && a.nlink === b.nlink && a.ctimeNs === b.ctimeNs;
}

function privateRecord(info: BigIntStats, links = 1n): boolean {
  return info.isFile() && owned(info) && (info.mode & 0o777n) === 0o600n &&
    info.nlink === links && info.size > 0n && info.size <= BigInt(maxRecordBytes);
}

async function metadata(path: string): Promise<BigIntStats | null> {
  try { return await lstat(path, { bigint: true }); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function anchorDirectory(path: string, canonical: string, handles: FileHandle[]): Promise<DirectoryAnchor> {
  const before = await lstat(path, { bigint: true });
  if (!before.isDirectory() || !owned(before) || (before.mode & 0o700n) !== 0o700n ||
      await realpath(path) !== canonical) throw unavailable();
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  handles.push(handle);
  const info = await handle.stat({ bigint: true });
  if (!sameIdentity(before, info) || await realpath(fdPath(handle)) !== canonical) throw unavailable();
  return { canonical, handle, info };
}

async function verifyDirectory(anchor: DirectoryAnchor): Promise<void> {
  const [path, descriptor] = await Promise.all([metadata(anchor.canonical), anchor.handle.stat({ bigint: true })]);
  if (!path || !sameIdentity(anchor.info, path) || !sameIdentity(anchor.info, descriptor) ||
      await realpath(anchor.canonical) !== anchor.canonical || await realpath(fdPath(anchor.handle)) !== anchor.canonical) throw unavailable();
}

async function closeHandles(handles: FileHandle[]): Promise<void> {
  const closed = await Promise.allSettled(handles.reverse().map(handle => handle.close()));
  if (closed.some(result => result.status === 'rejected')) throw unavailable();
}

async function openContext(root: string, lease: unknown, handles: FileHandle[], create: boolean): Promise<JournalContext | null> {
  await assertActualRuntimeLockHeld(root, lease);
  const localPath = join(root, '.local');
  const local = await anchorDirectory(localPath, localPath, handles);
  const hardenedPath = join(localPath, 'hardened');
  const hardened = await anchorDirectory(join(fdPath(local.handle), 'hardened'), hardenedPath, handles);
  const journalPath = join(fdPath(hardened.handle), journalDirectory);
  if (create) {
    await assertActualRuntimeLockHeld(root, lease);
    await verifyDirectory(local);
    await verifyDirectory(hardened);
    // Exclusive creation itself is a conservative crash marker. Never remove
    // an empty/partial or pre-existing directory to permit another operation.
    await mkdir(journalPath, { mode: 0o700 });
    await hardened.handle.sync();
  } else if (!await metadata(journalPath)) {
    await verifyDirectory(local);
    await verifyDirectory(hardened);
    await assertActualRuntimeLockHeld(root, lease);
    return null;
  }
  const journal = await anchorDirectory(journalPath, join(hardenedPath, journalDirectory), handles);
  return { local, hardened, journal };
}

async function verifyScope(root: string, lease: unknown, context: JournalContext): Promise<void> {
  await assertActualRuntimeLockHeld(root, lease);
  for (const anchor of [context.local, context.hardened, context.journal]) await verifyDirectory(anchor);
}

function directoryIdentities(context: JournalContext): readonly BigIntStats[] {
  return [context.local.info, context.hardened.info, context.journal.info];
}

function verifyBinding(context: JournalContext, binding: JournalBinding): void {
  const directories = directoryIdentities(context);
  if (directories.some((info, index) => !sameIdentity(info, binding.directories[index]!))) throw unavailable();
}

function filePath(context: JournalContext, name: string): string {
  return join(fdPath(context.journal.handle), name);
}

async function listNames(context: JournalContext): Promise<string[]> {
  const names: string[] = [];
  const directory = await opendir(fdPath(context.journal.handle), { bufferSize: 1 });
  try {
    // At most six stages plus one temp entry can exist in a valid write.
    while (names.length <= maxRecords + 1) {
      const entry = await directory.read();
      if (!entry) return names.sort();
      names.push(entry.name);
    }
    throw unavailable();
  } finally { await directory.close(); }
}

async function readRecord(context: JournalContext, name: string): Promise<{ record: JournalRecord; identity: RecordIdentity }> {
  const path = filePath(context, name);
  const before = await lstat(path, { bigint: true });
  if (!privateRecord(before)) throw unavailable();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat({ bigint: true });
    if (!sameFile(before, info)) throw unavailable();
    const buffer = Buffer.alloc(Number(info.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const after = await handle.stat({ bigint: true });
    const current = await metadata(path);
    if (bytesRead !== buffer.length || !current || !sameFile(info, after) || !sameFile(info, current)) throw unavailable();
    const record = parseStoredJournalRecord(buffer.toString('utf8'));
    if (journalRecordName(record) !== name) throw unavailable();
    return { record, identity: { name, info } };
  } finally { await handle.close(); }
}

async function verifyRecordFiles(context: JournalContext, records: readonly RecordIdentity[], extra: readonly string[] = []): Promise<void> {
  const names = await listNames(context);
  const expected = [...records.map(record => record.name), ...extra].sort();
  if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) throw unavailable();
  for (const record of records) {
    const current = await metadata(filePath(context, record.name));
    if (!current || !sameFile(record.info, current)) throw unavailable();
  }
}

async function readChain(root: string, lease: unknown, context: JournalContext): Promise<{ record: JournalRecord; records: readonly RecordIdentity[] }> {
  await verifyScope(root, lease, context);
  const names = await listNames(context);
  if (names.length === 0 || names.length > maxRecords || names.some(name => !recordNamePattern.test(name))) throw unavailable();
  const identities: RecordIdentity[] = [];
  let previous: JournalRecord | undefined;
  for (const name of names) {
    const { record, identity } = await readRecord(context, name);
    if (previous ? !validJournalTransition(previous, record) : record.sequence !== 0 || record.phase !== 'intent') throw unavailable();
    previous = record;
    identities.push(identity);
  }
  await verifyScope(root, lease, context);
  await verifyRecordFiles(context, identities);
  await verifyScope(root, lease, context);
  if (!previous) throw unavailable();
  return { record: previous, records: identities };
}

async function confirmWrite(handle: FileHandle, path: string, bytes: Buffer, links: bigint): Promise<BigIntStats> {
  const info = await handle.stat({ bigint: true });
  const current = await metadata(path);
  if (!current || !privateRecord(info, links) || !sameFile(info, current) || info.size !== BigInt(bytes.length)) throw unavailable();
  const read = Buffer.alloc(bytes.length);
  const { bytesRead } = await handle.read(read, 0, read.length, 0);
  const after = await handle.stat({ bigint: true });
  if (bytesRead !== read.length || !read.equals(bytes) || !sameFile(info, after)) throw unavailable();
  return info;
}

async function appendRecord(root: string, lease: unknown, context: JournalContext, prior: readonly RecordIdentity[], record: JournalRecord): Promise<RecordIdentity> {
  const name = journalRecordName(record);
  const tempName = '.stage-' + String(record.sequence).padStart(2, '0') + '.tmp';
  const temp = filePath(context, tempName), target = filePath(context, name);
  const bytes = Buffer.from(serializeJournalRecord(record));
  if (bytes.length > maxRecordBytes) throw unavailable();
  await verifyScope(root, lease, context);
  await verifyRecordFiles(context, prior);
  const handle = await open(temp, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    const staged = await confirmWrite(handle, temp, bytes, 1n);
    await verifyScope(root, lease, context);
    await verifyRecordFiles(context, prior, [tempName]);
    // Publish a complete fsynced record exclusively; there is no replacement
    // or deletion of previous records on any failure path.
    await link(temp, target);
    const linked = await confirmWrite(handle, target, bytes, 2n);
    if (!sameFileData(staged, linked) || !sameFile(linked, await lstat(temp, { bigint: true }))) throw unavailable();
    await context.journal.handle.sync();
    await verifyScope(root, lease, context);
    await verifyRecordFiles(context, prior, [tempName, name]);
    if (!sameFile(linked, await lstat(target, { bigint: true })) ||
        !sameFile(linked, await lstat(temp, { bigint: true }))) throw unavailable();
    // Only the confirmed own temporary hard link is removed after publication.
    await unlink(temp);
    await context.journal.handle.sync();
    const info = await confirmWrite(handle, target, bytes, 1n);
    if (!sameFileData(linked, info)) throw unavailable();
    const identity = { name, info };
    await verifyScope(root, lease, context);
    await verifyRecordFiles(context, [...prior, identity]);
    await verifyScope(root, lease, context);
    return identity;
  } finally { await handle.close(); }
}

async function createJournal(root: string, lease: unknown, record: JournalRecord): Promise<MaintenanceJournalHandle> {
  if (!supported()) throw unavailable();
  await assertActualRuntimeLockHeld(root, lease);
  if (!lease || typeof lease !== 'object') throw unavailable();
  writerLeases.add(lease);
  const handles: FileHandle[] = [];
  let binding: JournalBinding;
  try {
    const context = await openContext(root, lease, handles, true);
    if (!context) throw unavailable();
    const written = await appendRecord(root, lease, context, [], record);
    binding = { root, lease, directories: directoryIdentities(context), record, records: [written], busy: false, poisoned: false };
  } catch { throw unavailable(); }
  finally { await closeHandles(handles); }
  const token = Object.freeze(Object.create(null)) as MaintenanceJournalHandle;
  liveJournals.set(token, binding);
  return token;
}

/** Internal fixed private journal; no runtime operations or public status route. */
export async function createMaintenanceJournal(root: string, lease: unknown, input: unknown): Promise<MaintenanceJournalHandle> {
  await assertActualRuntimeLockHeld(root, lease);
  try {
    const record = initialJournalRecord(input);
    // A repeat operation cannot use the initial-creation entry point, even
    // when an interrupted retirement left the active directory absent.
    if ((await inspectMaintenanceHistory(root, lease)).kind !== 'absent') throw unavailable();
    return await createJournal(root, lease, record);
  } catch { throw unavailable(); }
}

/** Approved owner only: a later explicit operation may follow fully retired
 * immutable history, but never a partial/active journal or a repeated ID. */
export async function createApprovedMaintenanceJournal(root:string,lease:unknown,ownerBootId:string,input:unknown):Promise<MaintenanceJournalHandle> {
  const owner=await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId);
  try{
    const record=initialJournalRecord(input);
    if(record.imageId!==owner.imageId||record.platform!==owner.platform||isJournalWriterLease(lease))throw unavailable();
    const clear=await inspectRetiredMaintenanceClear(root,lease);
    if(clear.kind!=='clear'||clear.history.length+1>=128||clear.history.some(item=>item.operationId===record.operationId))throw unavailable();
    return await createJournal(root,lease,record);
  }catch{throw unavailable();}
}

export function isJournalWriterLease(lease: unknown): boolean {
  return Boolean(lease && typeof lease === 'object' && writerLeases.has(lease));
}

/** Opaque retirement proof is minted only by the disposable C2 fixture seam. */
export async function createMaintenanceJournalAfterSyntheticRotation(
  root: string, lease: unknown, retirement: unknown, input: unknown,
): Promise<MaintenanceJournalHandle> {
  await assertActualRuntimeLockHeld(root, lease);
  try {
    const record = initialJournalRecord(input);
    await assertRetiredForNewIntent(root, lease, retirement, record.operationId);
    return await createJournal(root, lease, record);
  } catch { throw unavailable(); }
}

export async function advanceMaintenanceJournal(root: string, lease: unknown, token: unknown, input: unknown): Promise<void> {
  await assertActualRuntimeLockHeld(root, lease);
  const binding = token && typeof token === 'object' ? liveJournals.get(token) : undefined;
  if (!binding || binding.root !== root || binding.lease !== lease || binding.busy || binding.poisoned || terminal(binding.record)) throw unavailable();
  binding.busy = true;
  const handles: FileHandle[] = [];
  try {
    try {
      const event = parseJournalEvent(input);
      const context = await openContext(root, lease, handles, false);
      if (!context) throw unavailable();
      verifyBinding(context, binding);
      const chain = await readChain(root, lease, context);
      if (chain.records.length !== binding.records.length ||
          chain.records.some((entry, index) => entry.name !== binding.records[index]?.name || !sameFile(entry.info, binding.records[index]!.info)) ||
          serializeJournalRecord(chain.record) !== serializeJournalRecord(binding.record)) throw unavailable();
      const pair = event.kind === 'record-publication' ? await assertDurableBackupPair(root, lease, event.pair) : undefined;
      const next = nextJournalRecord(binding.record, event, pair);
      const written = await appendRecord(root, lease, context, binding.records, next);
      binding.record = next;
      binding.records = [...binding.records, written];
    } finally { await closeHandles(handles); }
  } catch {
    // A transition that might have reached disk is never retried, overwritten
    // or resumed using this live token. Fresh processes only inspect.
    binding.poisoned = true;
    throw unavailable();
  } finally { binding.busy = false; }
}

export async function inspectMaintenanceJournal(root: string, lease: unknown): Promise<MaintenanceJournalInspection> {
  if (!supported()) return { kind: 'blocked' };
  await assertActualRuntimeLockHeld(root, lease);
  const handles: FileHandle[] = [];
  try {
    try {
      const history = await inspectMaintenanceHistory(root, lease);
      if (history.kind === 'blocked') return { kind: 'blocked' };
      const context = await openContext(root, lease, handles, false);
      if (!context) return history.kind === 'absent' ? { kind: 'absent' } : { kind: 'blocked' };
      const { record } = await readChain(root, lease, context);
      if (history.kind === 'valid' && history.entries.some(entry => entry.operationId === record.operationId)) return { kind: 'blocked' };
      return { kind: 'record', record };
    } finally { await closeHandles(handles); }
  } catch { return { kind: 'blocked' }; }
}
