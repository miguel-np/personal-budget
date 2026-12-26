import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { z } from 'zod';
import { parseHardenedIdentity } from './hardened-candidate-actual-runtime-provenance.js';
import type { HardenedRuntimeIdentity } from './hardened-candidate-actual-runtime-provenance.js';

export const APP_STATE_FILE_NAMES = [
  'account-scope-preferences.json',
  'app-preferences.json',
  'currency-preferences.json',
  'financial-intelligence-state.json',
  'financial-actions.json',
  'periodic-reviews.json',
  'planning-data.json',
  'wealth-data.json',
  'documents-index.json',
  'statement-inbox.json',
] as const;

export const MAX_STATE_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_STATEMENT_INBOX_ENTRIES = 10_000;

const inboxHex = z.string().regex(/^[a-f0-9]{64}$/);
const inboxEntrySchema = z.object({
  id: z.string().uuid(),
  folderId: inboxHex,
  name: z.string().min(1).max(255).refine((name) => name !== '.' && name !== '..' && !/[\/\\\u0000]/.test(name)),
  format: z.enum(['csv', 'ofx']),
  size: z.number().int().min(1).max(350_000),
  digest: inboxHex,
  status: z.enum(['new', 'validating', 'prepared', 'review', 'partial', 'unknown', 'confirmed', 'imported']),
  needsReview: z.boolean(),
  previewHash: inboxHex.optional(),
  writeHashes: z.array(inboxHex).max(4_000).optional(),
}).strict();
const inboxSchema = z.object({
  version: z.literal(1),
  salt: inboxHex,
  entries: z.array(inboxEntrySchema).max(MAX_STATEMENT_INBOX_ENTRIES),
  manualPending: z.record(inboxHex, z.string().uuid()).refine((pending) => Object.keys(pending).length <= 256).optional(),
}).strict().refine((state) => new Set(state.entries.map((entry) => entry.id)).size === state.entries.length);
type StatementInbox = z.infer<typeof inboxSchema>;

export function validateStatementInbox(value: unknown): asserts value is StatementInbox {
  if (!inboxSchema.safeParse(value).success) {
    throw new Error('Statement inbox state contains invalid or unsupported metadata.');
  }
}

export function migrateStatementInboxForRestore(value: unknown): unknown {
  validateStatementInbox(value);
  return {
    ...value,
    entries: value.entries.map((entry) => {
      if (entry.status === 'imported') return entry;
      const metadata = { ...entry };
      delete metadata.previewHash;
      return { ...metadata, status: 'review', needsReview: true };
    }),
  };
}

export interface BackupManifestFile {
  readonly name: typeof APP_STATE_FILE_NAMES[number];
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface BackupManifestDocumentFile {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface BackupManifestBudgetPartition {
  readonly key: string;
  readonly directory: string;
  readonly files: readonly BackupManifestFile[];
  readonly documents: { readonly directory: 'documents'; readonly files: readonly BackupManifestDocumentFile[] };
}
export interface BackupManifestStateDirectory {
  readonly directory: 'legacy';
  readonly files: readonly BackupManifestFile[];
  readonly documents: { readonly directory: 'documents'; readonly files: readonly BackupManifestDocumentFile[] };
}
export interface BackupManifest {
  readonly format: 'personal-budget-backup';
  readonly schemaVersion: 1 | 2 | 3 | 4;
  readonly createdAt: string;
  readonly actualServerData: { readonly root: 'actual-server-data'; readonly runtime?: HardenedRuntimeIdentity };
  readonly personalBudgetState: {
    readonly root: 'personal-budget-state';
    /** Flat state is retained only for v1/v2 compatibility. */
    readonly files?: readonly BackupManifestFile[];
    readonly documents?: { readonly directory: 'documents'; readonly files: readonly BackupManifestDocumentFile[] };
    /** Schema v3 and v4 keep legacy global data separate from budget-owned partitions. */
    readonly legacy?: BackupManifestStateDirectory;
    readonly budgets?: readonly BackupManifestBudgetPartition[];
    readonly legacyOwnerBudgetKey?: string | null;
  };
  readonly exclusions: readonly string[];
}

function validateStateFiles(value: unknown, label: string): asserts value is BackupManifestFile[] {
  if (!Array.isArray(value) || value.length > APP_STATE_FILE_NAMES.length) {
    throw new Error('Backup manifest ' + label + ' state file inventory is invalid.');
  }
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error('Backup manifest contains an invalid state file entry.');
    }
    const file = entry as Record<string, unknown>;
    if (Object.keys(file).sort().join('|') !== 'name|sha256|sizeBytes' ||
        typeof file.name !== 'string' ||
        !(APP_STATE_FILE_NAMES as readonly string[]).includes(file.name) ||
        seen.has(file.name) ||
        typeof file.sizeBytes !== 'number' || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 ||
        (file.name === 'statement-inbox.json' && file.sizeBytes > MAX_STATE_FILE_BYTES) ||
        typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw new Error('Backup manifest contains an invalid or duplicate state file entry.');
    }
    seen.add(file.name);
  }
}
function validateDocumentEntry(entry: unknown, seen: Set<string>): void {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new Error('Backup manifest contains an invalid document file entry.');
  }
  const file = entry as Record<string, unknown>;
  if (Object.keys(file).sort().join('|') !== 'fileName|sha256|sizeBytes' ||
      typeof file.fileName !== 'string' || !/^[0-9a-f-]{36}\.(?:pdf|jpg|png)$/.test(file.fileName) ||
      seen.has(file.fileName) ||
      typeof file.sizeBytes !== 'number' || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 8 || file.sizeBytes > 10 * 1024 * 1024 ||
      typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) {
    throw new Error('Backup manifest contains an invalid or duplicate document file entry.');
  }
  seen.add(file.fileName);
}

function validateDocumentInventory(
  value: unknown,
  expectedDirectory: 'documents',
  label: string,
): asserts value is { readonly directory: 'documents'; readonly files: readonly BackupManifestDocumentFile[] } {
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
      (value as Record<string, unknown>).directory !== expectedDirectory ||
      Object.keys(value).sort().join('|') !== 'directory|files' ||
      !Array.isArray((value as Record<string, unknown>).files)) {
    throw new Error('Backup manifest ' + label + ' document inventory is invalid.');
  }
  const documentFiles = (value as Record<string, unknown>).files as unknown[];
  if (documentFiles.length > 2_000) throw new Error('Backup manifest contains too many local documents.');
  const seenDocuments = new Set<string>();
  for (const entry of documentFiles) validateDocumentEntry(entry, seenDocuments);
}

function validateLegacyStateFiles(value: unknown): void {
  validateStateFiles(value, 'legacy');
  if (value.some((file) => file.name === 'statement-inbox.json')) {
    throw new Error('Statement inbox state must belong to a v3 budget partition.');
  }
}

function validateActualServerData(actual: unknown, schemaVersion: unknown): void {
  if (typeof actual !== 'object' || actual === null || Array.isArray(actual) ||
      (actual as Record<string, unknown>).root !== 'actual-server-data' ||
      Object.keys(actual).sort().join('|') !== (schemaVersion === 4 ? 'root|runtime' : 'root')) {
    throw new Error('Backup manifest does not identify the Actual data directory and its required runtime provenance.');
  }
  if (schemaVersion === 4) parseHardenedIdentity((actual as Record<string, unknown>).runtime);
}

function validateBudgetPartition(entry: unknown, seenKeys: Set<string>): void {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new Error('Backup manifest contains an invalid budget partition.');
  }
  const partition = entry as Record<string, unknown>;
  if (Object.keys(partition).sort().join('|') !== 'directory|documents|files|key' ||
      typeof partition.key !== 'string' || !/^[a-f0-9]{64}$/.test(partition.key) ||
      partition.directory !== 'budgets/' + partition.key || seenKeys.has(partition.key)) {
    throw new Error('Backup manifest contains an invalid or duplicate budget partition identity.');
  }
  seenKeys.add(partition.key);
  validateStateFiles(partition.files, 'budget');
  validateDocumentInventory(partition.documents, 'documents', 'budget');
}

function validatePartitionedState(stateRecord: Record<string, unknown>): void {
  if (Object.keys(stateRecord).sort().join('|') !== 'budgets|legacy|legacyOwnerBudgetKey|root' ||
      !Array.isArray(stateRecord.budgets) || stateRecord.budgets.length > 500) {
    throw new Error('Backup manifest partition inventory is invalid.');
  }
  const legacy = stateRecord.legacy;
  if (typeof legacy !== 'object' || legacy === null || Array.isArray(legacy) ||
      Object.keys(legacy).sort().join('|') !== 'directory|documents|files' ||
      (legacy as Record<string, unknown>).directory !== 'legacy') {
    throw new Error('Backup manifest legacy state inventory is invalid.');
  }
  validateLegacyStateFiles((legacy as Record<string, unknown>).files);
  validateDocumentInventory((legacy as Record<string, unknown>).documents, 'documents', 'legacy');
  const seenKeys = new Set<string>();
  for (const entry of stateRecord.budgets) validateBudgetPartition(entry, seenKeys);
  const ownerKey = stateRecord.legacyOwnerBudgetKey;
  if (ownerKey !== null && (typeof ownerKey !== 'string' || !/^[a-f0-9]{64}$/.test(ownerKey) || !seenKeys.has(ownerKey))) {
    throw new Error('Backup manifest legacy state owner is invalid or absent from its partition inventory.');
  }
}

function validateManifestState(state: unknown, schemaVersion: unknown): void {
  if (typeof state !== 'object' || state === null || Array.isArray(state) ||
      (state as Record<string, unknown>).root !== 'personal-budget-state') {
    throw new Error('Backup manifest does not identify Personal Budget state.');
  }
  const stateRecord = state as Record<string, unknown>;
  if (schemaVersion === 1 || schemaVersion === 2) {
    if (!Array.isArray(stateRecord.files) ||
        Object.keys(stateRecord).sort().join('|') !== (schemaVersion === 2 ? 'documents|files|root' : 'files|root')) {
      throw new Error('Backup manifest does not identify legacy Personal Budget state.');
    }
    validateLegacyStateFiles(stateRecord.files);
    if (schemaVersion === 2) validateDocumentInventory(stateRecord.documents, 'documents', 'legacy');
    return;
  }
  validatePartitionedState(stateRecord);
}

export function validateBackupManifest(value: unknown): asserts value is BackupManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Backup manifest must be an object.');
  }
  const manifest = value as Record<string, unknown>;
  const expectedKeys = ['actualServerData', 'createdAt', 'exclusions', 'format', 'personalBudgetState', 'schemaVersion'];
  if (Object.keys(manifest).sort().join('|') !== expectedKeys.join('|')) {
    throw new Error('Backup manifest contains missing or unsupported fields.');
  }
  if (manifest.format !== 'personal-budget-backup' || ![1, 2, 3, 4].includes(manifest.schemaVersion as number) ||
      typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt))) {
    throw new Error('Backup manifest format or version is not supported.');
  }
  validateActualServerData(manifest.actualServerData, manifest.schemaVersion);
  validateManifestState(manifest.personalBudgetState, manifest.schemaVersion);
  const exclusions = manifest.exclusions;
  if (!Array.isArray(exclusions) || exclusions.length > 20 ||
      exclusions.some((entry) => typeof entry !== 'string' || entry.length === 0 || entry.length > 500)) {
    throw new Error('Backup manifest exclusions are invalid.');
  }
}

export function isSafeArchiveMember(member: string, expectedRoot: string): boolean {
  if (!member || member.startsWith('/') || member.startsWith('\\') || /^[A-Za-z]:/.test(member)) return false;
  if (member.includes('\\')) return false;
  const parts = member.split('/').filter((part) => part.length > 0 && part !== '.');
  if (parts.length === 0 || parts.some((part) => part === '..')) return false;
  return parts[0] === expectedRoot;
}
export function validateArchiveMembers(members: readonly string[], expectedRoot: string): void {
  if (members.length === 0 || !members.some((member) => {
    const normalized = member.replace(/\/+$/, '');
    return normalized === expectedRoot || normalized.startsWith(expectedRoot + '/');
  })) throw new Error('Backup archive does not contain the expected data directory.');
  if (members.some((member) => !isSafeArchiveMember(member, expectedRoot))) {
    throw new Error('Backup archive contains an unsafe path.');
  }
}
export function parseRetentionDays(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 30;
  if (!/^\d+$/.test(value.trim())) throw new Error('BACKUP_RETENTION_DAYS must be an integer from 1 to 3650.');
  const days = Number(value);
  if (!Number.isSafeInteger(days) || days < 1 || days > 3_650) {
    throw new Error('BACKUP_RETENTION_DAYS must be an integer from 1 to 3650.');
  }
  return days;
}
export function makeBackupFilename(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return 'personal-budget-' + stamp + '.tar.gz';
}
export function checksum(contents: Uint8Array): string {
  return createHash('sha256').update(contents).digest('hex');
}
export function checksumSidecarContents(archivePath: string, digest: string): string {
  return digest + '  ' + basename(archivePath) + '\n';
}

export function validateArchiveEntryTypes(entries: readonly string[]): void {
  if (entries.length === 0 || entries.some((entry) => !/^[-d]/.test(entry))) {
    throw new Error('Backup archive may contain only regular files and directories.');
  }
}
