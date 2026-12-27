import { z } from 'zod';
import { isCanonicalBackupArchiveName, type DurableBackupPair } from './backup-durable-publication.js';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const hash = z.string().regex(/^[0-9a-f]{64}$/u);
const image = z.string().regex(/^sha256:[0-9a-f]{64}$/u);
const platform = z.enum(['linux/amd64', 'linux/arm64']);
const archiveName = z.string().refine(isCanonicalBackupArchiveName);

const intentSchema = z.object({
  operationId: uuid, bootId: uuid, contextHash: hash, imageId: image, platform,
  restoreSource: archiveName.optional(),
}).strict();

const archiveSchema = z.object({
  name: archiveName, digest: hash.nullable(), manifestHash: hash.nullable(),
}).strict();

const phaseSchema = z.enum(['intent', 'archiving', 'prepared', 'published', 'restarting', 'complete', 'uncertain']);
const recordSchema = z.object({
  version: z.literal(1), sequence: z.number().int().min(0).max(5), ...intentSchema.shape,
  phase: phaseSchema, archive: archiveSchema.nullable(),
  archiveStatus: z.enum(['not-started', 'unknown', 'verified']),
  runtimeStatus: z.enum(['unknown', 'ready-under-lock']), resultBootId: uuid.nullable(),
}).strict();

const eventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('plan-archive'), archiveName }).strict(),
  z.object({ kind: z.literal('prepare-archive'), digest: hash, manifestHash: hash }).strict(),
  z.object({ kind: z.literal('record-publication'), pair: z.unknown() }).strict(),
  z.object({ kind: z.literal('begin-restart') }).strict(),
  z.object({ kind: z.literal('complete'), imageId: image, platform, contextHash: hash, resultBootId: uuid }).strict(),
  z.object({ kind: z.literal('uncertain') }).strict(),
]);

export type JournalRecord = z.infer<typeof recordSchema>;
export type JournalEvent = z.infer<typeof eventSchema>;
const invalid = () => new Error('Unconfirmed maintenance journal record.');
const phases = ['intent', 'archiving', 'prepared', 'published', 'restarting', 'complete'] as const;

function plainData(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).every(key => typeof key === 'string') &&
    Object.values(Object.getOwnPropertyDescriptors(value)).every(field => Object.hasOwn(field, 'value')));
}

function hasArchiveHashes(record: JournalRecord): boolean {
  return Boolean(record.archive && record.archive.digest !== null && record.archive.manifestHash !== null);
}

function hasPlannedArchive(record: JournalRecord): boolean {
  return Boolean(record.archive && record.archive.digest === null && record.archive.manifestHash === null);
}

function validUncertain(record: JournalRecord): boolean {
  if (record.sequence === 0 || record.runtimeStatus !== 'unknown' || record.resultBootId !== null) return false;
  if (record.archiveStatus === 'not-started') return record.archive === null;
  if (record.archiveStatus === 'verified') return hasArchiveHashes(record);
  return hasPlannedArchive(record) || hasArchiveHashes(record);
}

function validRecord(record: JournalRecord): boolean {
  if (record.phase === 'uncertain') return validUncertain(record);
  if (phases[record.sequence] !== record.phase) return false;
  if (record.phase === 'complete') {
    return record.runtimeStatus === 'ready-under-lock' && record.resultBootId !== null &&
      record.resultBootId !== record.bootId && record.archiveStatus === 'verified' && hasArchiveHashes(record);
  }
  if (record.runtimeStatus !== 'unknown' || record.resultBootId !== null) return false;
  if (record.phase === 'intent') return record.archive === null && record.archiveStatus === 'not-started';
  if (record.phase === 'archiving') return hasPlannedArchive(record) && record.archiveStatus === 'unknown';
  if (record.phase === 'prepared') return hasArchiveHashes(record) && record.archiveStatus === 'unknown';
  return record.archiveStatus === 'verified' && hasArchiveHashes(record);
}

function parseRecord(value: unknown): JournalRecord {
  const record = recordSchema.parse(value);
  if (!validRecord(record)) throw invalid();
  return record;
}

export function initialJournalRecord(value: unknown): JournalRecord {
  if (!plainData(value)) throw invalid();
  const intent = intentSchema.parse(value);
  return parseRecord({
    version: 1, sequence: 0, ...intent, phase: 'intent', archive: null,
    archiveStatus: 'not-started', runtimeStatus: 'unknown', resultBootId: null,
  });
}

export function parseJournalEvent(value: unknown): JournalEvent {
  if (!plainData(value)) throw invalid();
  const event = eventSchema.parse(value);
  if (event.kind === 'record-publication' && !Object.hasOwn(value as object, 'pair')) throw invalid();
  return event;
}

export function journalRecordName(record: JournalRecord): string {
  return String(record.sequence).padStart(2, '0') + '-' + record.phase + '.json';
}

export function serializeJournalRecord(record: JournalRecord): string {
  return JSON.stringify(parseRecord(record)) + '\n';
}

export function parseStoredJournalRecord(bytes: string): JournalRecord {
  const record = parseRecord(JSON.parse(bytes) as unknown);
  // Canonical encoding also rejects duplicate JSON keys and extra whitespace.
  if (serializeJournalRecord(record) !== bytes) throw invalid();
  return record;
}

function sameOperation(a: JournalRecord, b: JournalRecord): boolean {
  return a.operationId === b.operationId && a.bootId === b.bootId && a.contextHash === b.contextHash &&
    a.imageId === b.imageId && a.platform === b.platform && a.restoreSource === b.restoreSource;
}

function sameArchive(a: JournalRecord, b: JournalRecord): boolean {
  return a.archive?.name === b.archive?.name && a.archive?.digest === b.archive?.digest &&
    a.archive?.manifestHash === b.archive?.manifestHash;
}

export function terminal(record: JournalRecord): boolean {
  return record.phase === 'complete' || record.phase === 'uncertain';
}

export function validJournalTransition(previous: JournalRecord, next: JournalRecord): boolean {
  if (!validRecord(previous) || !validRecord(next) || terminal(previous) ||
      !sameOperation(previous, next) || next.sequence !== previous.sequence + 1) return false;
  if (next.phase === 'uncertain') return sameArchive(previous, next) && previous.archiveStatus === next.archiveStatus;
  if (next.phase === 'archiving') return previous.phase === 'intent';
  if (next.phase === 'prepared') return previous.phase === 'archiving' && previous.archive?.name === next.archive?.name;
  return sameArchive(previous, next);
}

function completedRecord(base: JournalRecord, event: Extract<JournalEvent, { kind: 'complete' }>): JournalRecord {
  if (base.phase !== 'restarting' || event.imageId !== base.imageId || event.platform !== base.platform ||
      event.contextHash !== base.contextHash || event.resultBootId === base.bootId) throw invalid();
  return { ...base, phase: 'complete', runtimeStatus: 'ready-under-lock', resultBootId: event.resultBootId };
}

export function nextJournalRecord(previous: JournalRecord, event: JournalEvent, pair?: DurableBackupPair): JournalRecord {
  if (terminal(previous)) throw invalid();
  const base = { ...previous, sequence: previous.sequence + 1 };
  let next: JournalRecord;
  switch (event.kind) {
    case 'plan-archive':
      if (previous.phase !== 'intent') throw invalid();
      next = { ...base, phase: 'archiving', archive: { name: event.archiveName, digest: null, manifestHash: null }, archiveStatus: 'unknown' };
      break;
    case 'prepare-archive':
      if (previous.phase !== 'archiving' || !previous.archive) throw invalid();
      // The future canonical engine supplies these hashes only after archive
      // authentication. This journal does not perform AES/manifest validation.
      next = { ...base, phase: 'prepared', archive: { name: previous.archive.name, digest: event.digest, manifestHash: event.manifestHash } };
      break;
    case 'record-publication':
      // The filesystem layer has already confirmed a same-lease durable pair.
      if (previous.phase !== 'prepared' || !pair || previous.archive?.name !== pair.archiveName ||
          previous.archive.digest !== pair.digest) throw invalid();
      next = { ...base, phase: 'published', archiveStatus: 'verified' };
      break;
    case 'begin-restart':
      if (previous.phase !== 'published') throw invalid();
      next = { ...base, phase: 'restarting' };
      break;
    case 'complete':
      next = completedRecord(base, event);
      break;
    case 'uncertain':
      next = { ...base, phase: 'uncertain' };
      break;
  }
  const parsed = parseRecord(next);
  if (!validJournalTransition(previous, parsed)) throw invalid();
  return parsed;
}
