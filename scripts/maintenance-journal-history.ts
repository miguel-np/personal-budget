import { assertApprovedRuntimeOwnerLease } from './actual-runtime-lock.mjs';
import { readApprovedLocalConfig,assertApprovedRuntime,assertRuntimeContainer,inspectApprovedContainerHealth } from './actual-runtime-preflight.js';
import { assertOwnedApiReadyForRotation } from './maintenance-owned-children.mjs';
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
type SnapshotAuthority = {readonly kind:'synthetic'} | {readonly kind:'approved';readonly ownerBootId:string;readonly readyProof:unknown};
interface SnapshotBinding {
  readonly root: string;
  readonly lease: unknown;
  readonly parents: readonly BigIntStats[];
  readonly active: BigIntStats;
  readonly chain: CompletedChain;
  readonly authority:SnapshotAuthority;
}
interface ArchivedBinding {
  readonly source: CompletedSnapshot;
  readonly history: BigIntStats;
  readonly operation: BigIntStats;
}
interface RetiredBinding {
  readonly root:string;readonly lease:unknown;readonly operationId:string;readonly digest:string;
  readonly snapshot:CompletedSnapshot;readonly history:BigIntStats;readonly operation:BigIntStats;
}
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
export interface MaintenanceArchiveReference extends HistoryEntry {
  readonly archiveName: string;
  readonly digest: string;
  readonly manifestHash: string;
  readonly imageId: string;
  readonly platform: JournalRecord['platform'];
}
export type MaintenanceArchiveReferenceObservation =
  | { readonly kind: 'blocked' }
  | { readonly kind: 'observed'; readonly references: readonly MaintenanceArchiveReference[] };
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

async function scanHistory(history: PrivateDirectory): Promise<MaintenanceArchiveReference[]> {
  const names = await listBoundedNames(history, maxHistory);
  if (names.length === 0 || names.some(name => !uuidPattern.test(name))) throw rotationUnavailable();
  const entries: MaintenanceArchiveReference[] = [];
  for (const name of names) {
    const handles: FileHandle[] = [];
    try {
      const operation = await anchoredChild(history, name, handles);
      const chain = await readCompleteChain(operation, 'retired');
      if (chain.record.operationId !== name) throw rotationUnavailable();
      const archive = chain.record.archive;
      if (!archive || archive.digest === null || archive.manifestHash === null) throw rotationUnavailable();
      entries.push(Object.freeze({ operationId: name, chainDigest: chain.digest, archiveName: archive.name,
        digest: archive.digest, manifestHash: archive.manifestHash, imageId: chain.record.imageId, platform: chain.record.platform }));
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
      return { kind: 'valid', entries: entries.map(({ operationId, chainDigest }) => ({ operationId, chainDigest })) };
    } finally { await closeRotationHandles(handles); }
  } catch { return { kind: 'blocked' }; }
}

function completeHistoryScope(names: readonly string[]): boolean {
  const pending = [activeName, '.full-restore-journal', '.full-restore-preserved-', '.full-restore-review-', '.backup-stage-', '.backup-work-', '.personal-budget-restore-stage-'];
  return !names.some(name => pending.some(prefix => name.startsWith(prefix)) || (name.startsWith(historyName) && name !== historyName));
}

/** Read-only C1 reference observation under the real central lease. Every
 * completed history reference is preserved, even if its archive is missing.
 * This does not inspect restore history, authenticate archive bytes or grant
 * deletion authority; callers must separately establish those facts. */
export async function observeRetiredMaintenanceArchiveReferences(root: string, lease: unknown): Promise<MaintenanceArchiveReferenceObservation> {
  const handles: FileHandle[] = [];
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const names = await listBoundedNames(parents.hardened, 2_000);
    if (!completeHistoryScope(names)) throw rotationUnavailable();
    const history = names.includes(historyName) ? await anchoredChild(parents.hardened, historyName, handles) : undefined;
    const references = history ? await scanHistory(history) : [];
    if (history && JSON.stringify(references) !== JSON.stringify(await scanHistory(history))) throw rotationUnavailable();
    await verifyRotationScope(root, lease, parents, history ? [history] : []);
    if (JSON.stringify(names) !== JSON.stringify(await listBoundedNames(parents.hardened, 2_000))) throw rotationUnavailable();
    return Object.freeze({ kind: 'observed', references: Object.freeze(references) });
  } catch { return { kind: 'blocked' }; }
  finally { await closeRotationHandles(handles); }
}

export function eligibleHistory(inspection: HistoryInspection, oldId: string, newId: string): readonly HistoryEntry[] {
  if (inspection.kind === 'blocked' || oldId === newId) throw rotationUnavailable();
  const entries = inspection.kind === 'absent' ? [] : inspection.entries;
  if (entries.length + 1 >= maxHistory || entries.some(entry => entry.operationId === oldId || entry.operationId === newId)) throw rotationUnavailable();
  return entries;
}

async function verifySnapshotAuthority(root:string,lease:unknown,authority:SnapshotAuthority,record:JournalRecord):Promise<void> {
  if(authority.kind==='synthetic'){await assertSyntheticRotationRoot(root,lease);return;}
  const owner=await assertApprovedRuntimeOwnerLease(root,lease,authority.ownerBootId);
  if(record.imageId!==owner.imageId||record.platform!==owner.platform||record.resultBootId===null)throw rotationUnavailable();
  const config=await readApprovedLocalConfig(root);
  const runtime=await assertApprovedRuntime(root,config.dataDirectory);
  if(runtime.identity.imageId!==owner.imageId||runtime.identity.platform!==owner.platform)throw rotationUnavailable();
  await assertRuntimeContainer(root,runtime,config.dataDirectory,'running');
  if(!await inspectApprovedContainerHealth(root,runtime,config.dataDirectory))throw rotationUnavailable();
  await assertOwnedApiReadyForRotation(authority.readyProof,owner.ownerBootId,record.operationId,owner.ports,record.contextHash,record.resultBootId);
}
async function readCompletedSnapshot(root:string,lease:unknown,authority:SnapshotAuthority):Promise<CompletedSnapshot> {
  const handles: FileHandle[] = [];
  let binding: SnapshotBinding;
  try {
    const parents = await openMaintenanceParents(root, lease, handles);
    const active = await anchoredChild(parents.hardened, activeName, handles);
    const chain = await readCompleteChain(active, 'active');
    await verifySnapshotAuthority(root,lease,authority,chain.record);
    await verifyChainFiles(active,chain.files,[]);
    await verifyRotationScope(root, lease, parents, [active]);
    binding = { root, lease, parents: parentIdentities(parents), active: active.info, chain,authority };
  } finally { await closeRotationHandles(handles); }
  const record = binding.chain.record;
  const snapshot = Object.freeze({ record: Object.freeze({ ...record, archive: record.archive && Object.freeze({ ...record.archive }) }), chainDigest: binding.chain.digest }) as CompletedSnapshot;
  snapshots.set(snapshot, binding);
  return snapshot;
}
export async function readCompletedSnapshotForProof(root:string,lease:unknown):Promise<CompletedSnapshot> {
  await assertSyntheticRotationRoot(root,lease);
  return readCompletedSnapshot(root,lease,{kind:'synthetic'});
}
/** Fresh real owner lease and the actual new fenced generation, never a fixture flag. */
export async function readApprovedCompletedSnapshot(root:string,lease:unknown,ownerBootId:string,readyProof:unknown):Promise<CompletedSnapshot> {
  await assertApprovedRuntimeOwnerLease(root,lease,ownerBootId);
  const {isJournalWriterLease}=await import('./maintenance-journal.js');
  if(isJournalWriterLease(lease))throw rotationUnavailable();
  return readCompletedSnapshot(root,lease,{kind:'approved',ownerBootId,readyProof});
}

function sourceBinding(root: string, lease: unknown, snapshot: unknown): SnapshotBinding {
  const binding = snapshot && typeof snapshot === 'object' ? snapshots.get(snapshot) : undefined;
  if (!binding || binding.root !== root || binding.lease !== lease) throw rotationUnavailable();
  return binding;
}

async function openExactActive(root: string, lease: unknown, snapshot: CompletedSnapshot, handles: FileHandle[]) {
  const source = sourceBinding(root, lease, snapshot);
  await verifySnapshotAuthority(root,lease,source.authority,source.chain.record);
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

async function archiveCompleted(root: string, lease: unknown, snapshot: CompletedSnapshot, expected: readonly HistoryEntry[],approvedAuthProof?:unknown): Promise<ArchivedHistory> {
  const handles: FileHandle[] = [];
  let binding: ArchivedBinding;
  try {
    const { source, parents, active } = await openExactActive(root, lease, snapshot, handles);
    const inspection = await inspectMaintenanceHistory(root, lease);
    const entries = inspection.kind === 'absent' ? [] : inspection.kind === 'valid' ? inspection.entries : null;
    if (!entries || !sameHistory(entries, expected) || entries.length + 1 >= maxHistory ||
        entries.some(entry => entry.operationId === source.chain.record.operationId)) throw rotationUnavailable();
    if(source.authority.kind==='approved')await recheckApprovedSources(root,lease,snapshot,approvedAuthProof);
    const history = await openHistoryForArchive(parents, handles);
    const id = source.chain.record.operationId;
    await verifyRotationScope(root, lease, parents, [active, history]);
    if(source.authority.kind==='approved')await recheckApprovedSources(root,lease,snapshot,approvedAuthProof);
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

async function retireCompleted(root: string, lease: unknown, capability: ArchivedHistory,approvedAuthProof?:unknown): Promise<RetiredHistory> {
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
      if(source.authority.kind==='approved'&&remaining.length===source.chain.files.length)await recheckApprovedSources(root,lease,binding.source,approvedAuthProof);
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
    result = { root, lease, operationId: id, digest: source.chain.digest,snapshot:binding.source,history:history.info,operation:operation.info };
  } finally { await closeRotationHandles(handles); }
  const token = Object.freeze(Object.create(null)) as RetiredHistory;
  retired.set(token, result);
  return token;
}

export async function archiveCompletedForProof(root:string,lease:unknown,snapshot:CompletedSnapshot,expected:readonly HistoryEntry[]):Promise<ArchivedHistory> {
  await assertSyntheticRotationRoot(root,lease);
  if(sourceBinding(root,lease,snapshot).authority.kind!=='synthetic')throw rotationUnavailable();
  return archiveCompleted(root,lease,snapshot,expected);
}
export async function retireCompletedForProof(root:string,lease:unknown,capability:ArchivedHistory):Promise<RetiredHistory> {
  await assertSyntheticRotationRoot(root,lease);
  const prior=archived.get(capability);
  if(!prior||sourceBinding(root,lease,prior.source).authority.kind!=='synthetic')throw rotationUnavailable();
  return retireCompleted(root,lease,capability);
}
async function recheckApprovedSources(root:string,lease:unknown,snapshot:CompletedSnapshot,authProof:unknown):Promise<void>{
  const {recheckCompletedArchiveSources}=await import('./full-restore-preflight.js');
  await recheckCompletedArchiveSources(root,lease,authProof,snapshot);
}
async function reauthenticateApproved(root:string,lease:unknown,snapshot:CompletedSnapshot,authProof:unknown):Promise<void> {
  const source=sourceBinding(root,lease,snapshot);
  if(source.authority.kind!=='approved')throw rotationUnavailable();
  const {reauthenticateCompletedArchive}=await import('./full-restore-preflight.js');
  await reauthenticateCompletedArchive(root,lease,authProof,snapshot);
  await verifySnapshotAuthority(root,lease,source.authority,source.chain.record);
}
/** Add only a positively authenticated immutable copy; never retire on copy error. */
export async function archiveApprovedCompleted(root:string,lease:unknown,snapshot:CompletedSnapshot,authProof:unknown):Promise<ArchivedHistory> {
  await reauthenticateApproved(root,lease,snapshot,authProof);
  const inspected=await inspectMaintenanceHistory(root,lease);
  if(inspected.kind==='blocked')throw rotationUnavailable();
  return archiveCompleted(root,lease,snapshot,inspected.kind==='valid'?inspected.entries:[],authProof);
}
export async function retireApprovedCompleted(root:string,lease:unknown,capability:ArchivedHistory,authProof:unknown):Promise<RetiredHistory> {
  const prior=archived.get(capability);
  if(!prior)throw rotationUnavailable();
  await reauthenticateApproved(root,lease,prior.source,authProof);
  return retireCompleted(root,lease,capability,authProof);
}
/** Verify the exact immutable retired copy against the original snapshot, with
 * the active journal positively absent. No new operation or deletion. */
export async function verifyRetiredHistory(root:string,lease:unknown,proof:unknown,expectedSnapshot:CompletedSnapshot):Promise<void> {
  const binding=proof&&typeof proof==='object'?retired.get(proof):undefined;
  if(!binding||binding.root!==root||binding.lease!==lease||binding.snapshot!==expectedSnapshot)throw rotationUnavailable();
  const source=sourceBinding(root,lease,expectedSnapshot);
  await verifySnapshotAuthority(root,lease,source.authority,source.chain.record);
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles);
    if(await metadata(join(fdPath(parents.hardened.handle),activeName)))throw rotationUnavailable();
    const history=await anchoredChild(parents.hardened,historyName,handles);
    const operation=await anchoredChild(history,binding.operationId,handles);
    if(!sameIdentity(binding.history,history.info)||!sameIdentity(binding.operation,operation.info))throw rotationUnavailable();
    const final=await readCompleteChain(operation,'retired');
    if(!sameChain(source.chain,final,false))throw rotationUnavailable();
    await verifyRotationScope(root,lease,parents,[history,operation]);
    if(await metadata(join(fdPath(parents.hardened.handle),activeName)))throw rotationUnavailable();
  }finally{await closeRotationHandles(handles);}
}
export type RetiredMaintenanceClear={readonly kind:'blocked'}|{readonly kind:'clear';readonly history:readonly HistoryEntry[]};
export async function inspectRetiredMaintenanceClear(root:string,lease:unknown):Promise<RetiredMaintenanceClear> {
  const handles:FileHandle[]=[];
  try{
    const parents=await openMaintenanceParents(root,lease,handles);
    const names=await listBoundedNames(parents.hardened,2_000);
    if(names.some(name=>name.startsWith(activeName)||name.startsWith('.full-restore-journal')||name.startsWith('.full-restore-preserved-')||(name.startsWith(historyName)&&name!==historyName)))return {kind:'blocked'};
    const inspected=await inspectMaintenanceHistory(root,lease);
    if(inspected.kind==='blocked')return {kind:'blocked'};
    await verifyRotationScope(root,lease,parents);
    const after=await listBoundedNames(parents.hardened,2_000);
    if(after.length!==names.length||after.some((name,index)=>name!==names[index])||
       await metadata(join(fdPath(parents.hardened.handle),activeName)))return {kind:'blocked'};
    return {kind:'clear',history:inspected.kind==='valid'?inspected.entries:[]};
  }catch{return {kind:'blocked'};}
  finally{await closeRotationHandles(handles);}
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
