import { createHash } from 'node:crypto';
import { mkdir, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import {
  journalRecordName, parseStoredJournalRecord, validJournalTransition, type JournalRecord,
} from './maintenance-journal-record.js';
import {
  assertSyntheticRotationRoot, closeRotationHandles, fdPath, listBoundedNames, metadata, openMaintenanceParents,
  openPrivateFile, privateDirectory, readPrivateBytes, rotationUnavailable, sameFile, sameIdentity,
  verifyDirectory, verifyRotationScope, writeExclusivePrivateFile, type MaintenanceParents, type PrivateDirectory,
} from './maintenance-rotation-files.js';
import type { BigIntStats } from 'node:fs';

const activeName = '.maintenance-journal';
const historyName = '.maintenance-history';
const maxHistory = 128; // total retained histories plus room for one active operation
const recordCount = 6;
const recordPattern = /^0[0-5]-(?:intent|archiving|prepared|published|restarting|complete)\.json$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
type Mode = 'active' | 'sealed' | 'retired';
interface RecordBytes { readonly name: string; readonly bytes: Buffer; readonly info: BigIntStats }
interface CompletedChain { readonly record: JournalRecord; readonly files: readonly RecordBytes[]; readonly digest: string }
interface SnapshotBinding {
  readonly root: string;
  readonly lease: unknown;
  readonly parents: readonly BigIntStats[];
  readonly active: BigIntStats;
  readonly chain: CompletedChain;
}
interface ArchivedBinding {
  readonly source: CompletedSnapshot;
  readonly history: BigIntStats;
  readonly operation: BigIntStats;
}
interface RetiredBinding { readonly root: string; readonly lease: unknown; readonly operationId: string; readonly digest: string }
declare const snapshotBrand: unique symbol;
declare const archivedBrand: unique symbol;
declare const retiredBrand: unique symbol;
export interface CompletedSnapshot {
  readonly [snapshotBrand]: true;
  readonly record: JournalRecord;
  readonly chainDigest: string;
}
export interface ArchivedHistory { readonly [archivedBrand]: true }
export interface RetiredHistory { readonly [retiredBrand]: true }
const snapshots = new WeakMap<object, SnapshotBinding>();
const archived = new WeakMap<object, ArchivedBinding>();
const retired = new WeakMap<object, RetiredBinding>();

export interface HistoryEntry { readonly operationId: string; readonly chainDigest: string }
export type HistoryInspection =
  | { kind: 'absent' }
  | { kind: 'blocked' }
  | { kind: 'valid'; entries: readonly HistoryEntry[] };

function digestRecords(files: readonly RecordBytes[]): string {
  const hash = createHash('sha256');
  for (const file of files) { hash.update(file.name + '\0'); hash.update(file.bytes); hash.update('\0'); }
  return hash.digest('hex');
}
function sealBytes(chain: CompletedChain): Buffer {
  return Buffer.from(JSON.stringify({ version: 1, operationId: chain.record.operationId, chainDigest: chain.digest, recordCount }) + '\n');
}
function parentIdentities(parents: MaintenanceParents): readonly BigIntStats[] {
  return [parents.local.info, parents.hardened.info];
}
function sameChain(a: CompletedChain, b: CompletedChain, identity: boolean): boolean {
  return a.digest === b.digest && a.files.length === b.files.length && a.files.every((file, index) => {
    const other = b.files[index]!;
    return file.name === other.name && file.bytes.equals(other.bytes) && (!identity || sameFile(file.info, other.info));
  });
}
async function anchoredChild(parent: PrivateDirectory, name: string, handles: FileHandle[]): Promise<PrivateDirectory> {
  return privateDirectory(join(fdPath(parent.handle), name), join(parent.canonical, name), handles);
}

async function verifyChainFiles(directory: PrivateDirectory, files: readonly RecordBytes[], extra: readonly string[]): Promise<void> {
  const names = await listBoundedNames(directory, recordCount + 2);
  const expected = [...files.map(file => file.name), ...extra].sort();
  if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) throw rotationUnavailable();
  for (const file of files) {
    const current = await metadata(join(fdPath(directory.handle), file.name));
    if (!current || !sameFile(file.info, current)) throw rotationUnavailable();
  }
}

async function readCompleteChain(directory: PrivateDirectory, mode: Mode): Promise<CompletedChain> {
  const handles: FileHandle[] = [];
  try {
    const extra = mode === 'active' ? [] : mode === 'sealed' ? ['sealed.json'] : ['sealed.json', 'retired.json'];
    const names = await listBoundedNames(directory, recordCount + 2);
    const stageNames = names.filter(name => recordPattern.test(name));
    if (stageNames.length !== recordCount || names.length !== recordCount + extra.length ||
        names.some(name => !recordPattern.test(name) && !extra.includes(name))) throw rotationUnavailable();
    let previous: JournalRecord | undefined;
    const files: RecordBytes[] = [];
    for (const name of stageNames) {
      const file = await openPrivateFile(join(fdPath(directory.handle), name), 4096n, handles);
      const bytes = await readPrivateBytes(file);
      const record = parseStoredJournalRecord(bytes.toString('utf8'));
      if (journalRecordName(record) !== name ||
          (previous ? !validJournalTransition(previous, record) : record.sequence !== 0 || record.phase !== 'intent')) throw rotationUnavailable();
      previous = record;
      files.push({ name, bytes, info: file.info });
    }
    if (!previous || previous.phase !== 'complete' || previous.runtimeStatus !== 'ready-under-lock' || previous.archiveStatus !== 'verified') throw rotationUnavailable();
    const chain = { record: previous, files, digest: digestRecords(files) };
    const markerFiles: RecordBytes[] = [];
    for (const name of extra) {
      const marker = await openPrivateFile(join(fdPath(directory.handle), name), 4096n, handles);
      const bytes = await readPrivateBytes(marker);
      if (!bytes.equals(sealBytes(chain))) throw rotationUnavailable();
      markerFiles.push({ name, bytes, info: marker.info });
    }
    await verifyChainFiles(directory, [...files, ...markerFiles], []);
    await verifyDirectory(directory);
    return chain;
  } finally { await closeRotationHandles(handles); }
}

async function scanHistory(history: PrivateDirectory): Promise<HistoryEntry[]> {
  const names = await listBoundedNames(history, maxHistory);
  if (names.length === 0 || names.some(name => !uuidPattern.test(name))) throw rotationUnavailable();
  const entries: HistoryEntry[] = [];
  for (const name of names) {
    const handles: FileHandle[] = [];
    try {
      const operation = await anchoredChild(history, name, handles);
      const chain = await readCompleteChain(operation, 'retired');
      if (chain.record.operationId !== name) throw rotationUnavailable();
      entries.push({ operationId: name, chainDigest: chain.digest });
    } finally { await closeRotationHandles(handles); }
  }
  await verifyDirectory(history);
  const after = await listBoundedNames(history, maxHistory);
  if (after.length !== names.length || after.some((name, index) => name !== names[index])) throw rotationUnavailable();
  return entries;
}

export async function inspectMaintenanceHistory(root: string, lease: unknown): Promise<HistoryInspection> {
  const handles: FileHandle[] = [];
  try {
    try {
      const parents = await openMaintenanceParents(root, lease, handles);
      if (!await metadata(join(fdPath(parents.hardened.handle), historyName))) {
        await verifyRotationScope(root, lease, parents);
        return { kind: 'absent' };
      }
      const history = await anchoredChild(parents.hardened, historyName, handles);
      const entries = await scanHistory(history);
      await verifyRotationScope(root, lease, parents, [history]);
      return { kind: 'valid', entries };
    } finally { await closeRotationHandles(handles); }
  } catch { return { kind: 'blocked' }; }
}

export function eligibleHistory(inspection: HistoryInspection, oldId: string, newId: string): readonly HistoryEntry[] {
  if (inspection.kind === 'blocked' || oldId === newId) throw rotationUnavailable();
  const entries = inspection.kind === 'absent' ? [] : inspection.entries;
  if (entries.length + 1 >= maxHistory || entries.some(entry => entry.operationId === oldId || entry.operationId === newId)) throw rotationUnavailable();
  return entries;
}

export async function readCompletedSnapshotForProof(root: string, lease: unknown): Promise<CompletedSnapshot> {
  await assertSyntheticRotationRoot(root, lease);
  const handles: FileHandle[] = [];
  let binding: SnapshotBinding;
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const active = await anchoredChild(parents.hardened, activeName, handles);
    const chain = await readCompleteChain(active, 'active');
    await verifyRotationScope(root, lease, parents, [active]);
    binding = { root, lease, parents: parentIdentities(parents), active: active.info, chain };
  } finally { await closeRotationHandles(handles); }
  const record = binding.chain.record;
  const snapshot = Object.freeze({ record: Object.freeze({ ...record, archive: record.archive && Object.freeze({ ...record.archive }) }), chainDigest: binding.chain.digest }) as CompletedSnapshot;
  snapshots.set(snapshot, binding);
  return snapshot;
}

function sourceBinding(root: string, lease: unknown, snapshot: unknown): SnapshotBinding {
  const binding = snapshot && typeof snapshot === 'object' ? snapshots.get(snapshot) : undefined;
  if (!binding || binding.root !== root || binding.lease !== lease) throw rotationUnavailable();
  return binding;
}

async function openExactActive(root: string, lease: unknown, snapshot: CompletedSnapshot, handles: FileHandle[]) {
  const source = sourceBinding(root, lease, snapshot);
  const parents = await openMaintenanceParents(root, lease, handles);
  const active = await anchoredChild(parents.hardened, activeName, handles);
  if (parentIdentities(parents).some((info, index) => !sameIdentity(info, source.parents[index]!)) ||
      !sameIdentity(active.info, source.active)) throw rotationUnavailable();
  const chain = await readCompleteChain(active, 'active');
  if (!sameChain(source.chain, chain, true)) throw rotationUnavailable();
  await verifyRotationScope(root, lease, parents, [active]);
  return { source, parents, active };
}

export async function verifyCompletedSnapshot(root: string, lease: unknown, snapshot: CompletedSnapshot): Promise<void> {
  const handles: FileHandle[] = [];
  try { await openExactActive(root, lease, snapshot, handles); }
  finally { await closeRotationHandles(handles); }
}

async function openHistoryForArchive(parents: MaintenanceParents, handles: FileHandle[]): Promise<PrivateDirectory> {
  const path = join(fdPath(parents.hardened.handle), historyName);
  if (!await metadata(path)) {
    await mkdir(path, { mode: 0o700 });
    await parents.hardened.handle.sync();
  }
  return anchoredChild(parents.hardened, historyName, handles);
}

function sameHistory(a: readonly HistoryEntry[], b: readonly HistoryEntry[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry.operationId === b[index]?.operationId && entry.chainDigest === b[index]?.chainDigest);
}

export async function archiveCompletedForProof(root: string, lease: unknown, snapshot: CompletedSnapshot, expected: readonly HistoryEntry[]): Promise<ArchivedHistory> {
  await assertSyntheticRotationRoot(root, lease);
  const handles: FileHandle[] = [];
  let binding: ArchivedBinding;
  try {
    const { source, parents, active } = await openExactActive(root, lease, snapshot, handles);
    const inspection = await inspectMaintenanceHistory(root, lease);
    const entries = inspection.kind === 'absent' ? [] : inspection.kind === 'valid' ? inspection.entries : null;
    if (!entries || !sameHistory(entries, expected) || entries.length + 1 >= maxHistory ||
        entries.some(entry => entry.operationId === source.chain.record.operationId)) throw rotationUnavailable();
    const history = await openHistoryForArchive(parents, handles);
    const id = source.chain.record.operationId;
    await verifyRotationScope(root, lease, parents, [active, history]);
    await mkdir(join(fdPath(history.handle), id), { mode: 0o700 });
    await history.handle.sync();
    const operation = await anchoredChild(history, id, handles);
    for (const file of source.chain.files) {
      await writeExclusivePrivateFile(join(fdPath(operation.handle), file.name), file.bytes);
    }
    await operation.handle.sync();
    await writeExclusivePrivateFile(join(fdPath(operation.handle), 'sealed.json'), sealBytes(source.chain));
    await operation.handle.sync();
    await history.handle.sync();
    const copied = await readCompleteChain(operation, 'sealed');
    if (!sameChain(source.chain, copied, false)) throw rotationUnavailable();
    await verifyChainFiles(active, source.chain.files, []);
    await verifyRotationScope(root, lease, parents, [active, history, operation]);
    binding = { source: snapshot, history: history.info, operation: operation.info };
  } finally { await closeRotationHandles(handles); }
  const capability = Object.freeze(Object.create(null)) as ArchivedHistory;
  archived.set(capability, binding);
  return capability;
}

export async function retireCompletedForProof(root: string, lease: unknown, capability: ArchivedHistory): Promise<RetiredHistory> {
  await assertSyntheticRotationRoot(root, lease);
  const binding = archived.get(capability);
  if (!binding) throw rotationUnavailable();
  archived.delete(capability); // one attempt, even if a partial retirement occurs
  const handles: FileHandle[] = [];
  let result: RetiredBinding;
  try {
    const { source, parents, active } = await openExactActive(root, lease, binding.source, handles);
    const history = await anchoredChild(parents.hardened, historyName, handles);
    const id = source.chain.record.operationId;
    const operation = await anchoredChild(history, id, handles);
    if (!sameIdentity(history.info, binding.history) || !sameIdentity(operation.info, binding.operation)) throw rotationUnavailable();
    const copy = await readCompleteChain(operation, 'sealed');
    if (!sameChain(source.chain, copy, false)) throw rotationUnavailable();
    // Complete immutable history is already durable. Retire only each exact
    // owned active record; partial retirement remains fenced, never resumed.
    const remaining = [...source.chain.files];
    while (remaining.length) {
      await verifyRotationScope(root, lease, parents, [active, history, operation]);
      await verifyChainFiles(active, remaining, []);
      await unlink(join(fdPath(active.handle), remaining[0]!.name));
      remaining.shift();
    }
    await verifyChainFiles(active, [], []);
    await verifyRotationScope(root, lease, parents, [active, history, operation]);
    await rmdir(join(fdPath(parents.hardened.handle), activeName));
    await parents.hardened.handle.sync();
    await verifyRotationScope(root, lease, parents, [history, operation]);
    if (await metadata(join(fdPath(parents.hardened.handle), activeName))) throw rotationUnavailable();
    // No new intent is permitted from sealed history alone: this durable
    // retirement marker fences the crash interval after active removal.
    await writeExclusivePrivateFile(join(fdPath(operation.handle), 'retired.json'), sealBytes(copy));
    await operation.handle.sync();
    await history.handle.sync();
    const final = await readCompleteChain(operation, 'retired');
    if (!sameChain(source.chain, final, false)) throw rotationUnavailable();
    await verifyRotationScope(root, lease, parents, [history, operation]);
    result = { root, lease, operationId: id, digest: source.chain.digest };
  } finally { await closeRotationHandles(handles); }
  const token = Object.freeze(Object.create(null)) as RetiredHistory;
  retired.set(token, result);
  return token;
}

export async function assertRetiredForNewIntent(root: string, lease: unknown, token: unknown, newOperationId: string): Promise<void> {
  await assertSyntheticRotationRoot(root, lease);
  const binding = token && typeof token === 'object' ? retired.get(token) : undefined;
  if (!binding || binding.root !== root || binding.lease !== lease || binding.operationId === newOperationId) throw rotationUnavailable();
  retired.delete(token as object);
  const inspection = await inspectMaintenanceHistory(root, lease);
  if (inspection.kind !== 'valid' || inspection.entries.length >= maxHistory ||
      inspection.entries.some(entry => entry.operationId === newOperationId) ||
      !inspection.entries.some(entry => entry.operationId === binding.operationId && entry.chainDigest === binding.digest)) throw rotationUnavailable();
  const handles: FileHandle[] = [];
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    if (await metadata(join(fdPath(parents.hardened.handle), activeName))) throw rotationUnavailable();
    await verifyRotationScope(root, lease, parents);
  } finally { await closeRotationHandles(handles); }
}
