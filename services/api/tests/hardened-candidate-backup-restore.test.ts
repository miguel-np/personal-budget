import { describe, expect, it } from 'vitest';
import {
  APP_STATE_FILE_NAMES, checksum, checksumSidecarContents, isSafeArchiveMember, makeBackupFilename,
  MAX_STATE_FILE_BYTES, parseRetentionDays, validateArchiveEntryTypes, validateArchiveMembers, validateBackupManifest,
} from '../../../scripts/hardened-candidate-backup-restore.js';

const validManifest = () => ({
  format: 'personal-budget-backup',
  schemaVersion: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
  actualServerData: { root: 'actual-server-data' },
  personalBudgetState: {
    root: 'personal-budget-state',
    files: [{ name: 'planning-data.json', sizeBytes: 12, sha256: 'a'.repeat(64) }],
  },
  exclusions: ['.env and backup keys'],
});

describe('Actual and Personal Budget backup safety helpers', () => {
  it('only accepts archive members rooted in the bundle directory', () => {
    expect(isSafeArchiveMember('personal-budget-backup/', 'personal-budget-backup')).toBe(true);
    expect(isSafeArchiveMember('personal-budget-backup/actual-server-data/accounts.json', 'personal-budget-backup')).toBe(true);
    expect(isSafeArchiveMember('personal-budget-backup/personal-budget-state/planning-data.json', 'personal-budget-backup')).toBe(true);
    expect(isSafeArchiveMember('../.env', 'personal-budget-backup')).toBe(false);
    expect(isSafeArchiveMember('personal-budget-backup/../../.env', 'personal-budget-backup')).toBe(false);
    expect(isSafeArchiveMember('/etc/passwd', 'personal-budget-backup')).toBe(false);
    expect(isSafeArchiveMember('other-directory/file', 'personal-budget-backup')).toBe(false);
  });

  it('rejects empty, unsafe and out-of-root archive listings', () => {
    expect(() => validateArchiveMembers([], 'personal-budget-backup')).toThrow();
    expect(() => validateArchiveMembers(['personal-budget-backup/data', '../.env'], 'personal-budget-backup')).toThrow();
    expect(() => validateArchiveMembers(['unrelated/file'], 'personal-budget-backup')).toThrow();
  });

  it('only permits regular files and directories in a restore archive', () => {
    validateArchiveEntryTypes([
      'drwxr-xr-x root/root 0 2026-11-01 12:00 personal-budget-backup/',
      '-rw------- root/root 128 2026-11-01 12:00 personal-budget-backup/actual-server-data/server.sqlite',
    ]);
    expect(() => validateArchiveEntryTypes([])).toThrow(/regular files and directories/i);
    expect(() => validateArchiveEntryTypes([
      'drwxr-xr-x root/root 0 2026-11-01 12:00 personal-budget-backup/',
      'lrwxrwxrwx root/root 0 2026-11-01 12:00 personal-budget-backup/link -> ../../.env',
    ])).toThrow(/regular files and directories/i);
    expect(() => validateArchiveEntryTypes([
      'hrw-r--r-- root/root 0 2026-11-01 12:00 personal-budget-backup/hardlink link to ../../.env',
    ])).toThrow(/regular files and directories/i);
  });

  it('accepts both legacy v1 manifests and v2 manifests with binary evidence inventory', () => {
    expect(() => validateBackupManifest(validManifest())).not.toThrow();
    expect(APP_STATE_FILE_NAMES).toContain('planning-data.json');
    expect(APP_STATE_FILE_NAMES).toContain('periodic-reviews.json');
    expect(APP_STATE_FILE_NAMES).toContain('financial-actions.json');
    expect(APP_STATE_FILE_NAMES).toContain('wealth-data.json');
    expect(APP_STATE_FILE_NAMES).toContain('documents-index.json');
    expect(APP_STATE_FILE_NAMES).toContain('statement-inbox.json');
    expect(APP_STATE_FILE_NAMES).toHaveLength(10);
    const v2 = {
      ...validManifest(), schemaVersion: 2,
      personalBudgetState: {
        ...validManifest().personalBudgetState,
        documents: { directory: 'documents', files: [{ fileName: '00000000-0000-4000-8000-000000000001.pdf', sizeBytes: 128, sha256: 'b'.repeat(64) }] },
      },
    };
    expect(() => validateBackupManifest(v2)).not.toThrow();
    const unsafeDocument = structuredClone(v2);
    unsafeDocument.personalBudgetState.documents.files[0]!.fileName = '../private.pdf';
    expect(() => validateBackupManifest(unsafeDocument)).toThrow(/document/i);
  });


  it('accepts schema v3 with isolated budgets and a single legacy-state owner', () => {
    const keyA = 'a'.repeat(64);
    const keyB = 'b'.repeat(64);
    const file = { name: 'planning-data.json', sizeBytes: 12, sha256: 'c'.repeat(64) };
    const documents = { directory: 'documents', files: [] as { fileName: string; sizeBytes: number; sha256: string }[] };
    const v3 = {
      ...validManifest(),
      schemaVersion: 3,
      personalBudgetState: {
        root: 'personal-budget-state',
        legacy: { directory: 'legacy', files: [], documents },
        budgets: [
          { key: keyA, directory: 'budgets/' + keyA, files: [file], documents },
          { key: keyB, directory: 'budgets/' + keyB, files: [], documents },
        ],
        legacyOwnerBudgetKey: keyA,
      },
    };
    expect(() => validateBackupManifest(v3)).not.toThrow();
    const runtime = {
      variant: 'hardened', version: '26.12.0', imageId: 'sha256:' + 'd'.repeat(64), platform: 'linux/amd64',
    };
    const v4 = { ...v3, schemaVersion: 4, actualServerData: { ...v3.actualServerData, runtime } };
    expect(() => validateBackupManifest(v4)).not.toThrow();
    expect(() => validateBackupManifest({ ...v4, actualServerData: v3.actualServerData })).toThrow(/provenance/i);
    expect(() => validateBackupManifest({ ...v4, schemaVersion: 3 })).toThrow(/provenance/i);
    expect(() => validateBackupManifest({ ...v4, actualServerData: { ...v4.actualServerData, runtime: { ...runtime, version: '26.11.0' } } }))
      .toThrow(/runtime identity/i);

    const duplicate = structuredClone(v3);
    duplicate.personalBudgetState.budgets[1]!.key = keyA;
    duplicate.personalBudgetState.budgets[1]!.directory = 'budgets/' + keyA;
    expect(() => validateBackupManifest(duplicate)).toThrow(/duplicate|identity/i);

    const orphanedOwner = structuredClone(v3);
    orphanedOwner.personalBudgetState.legacyOwnerBudgetKey = 'd'.repeat(64);
    expect(() => validateBackupManifest(orphanedOwner)).toThrow(/owner/i);

    const unsafeDirectory = structuredClone(v3);
    unsafeDirectory.personalBudgetState.budgets[0]!.directory = '../outside';
    expect(() => validateBackupManifest(unsafeDirectory)).toThrow(/identity/i);
  });

  it('rejects unsupported versions, unexpected fields, duplicate files and invalid checksums', () => {
    expect(() => validateBackupManifest({ ...validManifest(), schemaVersion: 5 })).toThrow(/version/i);
    expect(() => validateBackupManifest({ ...validManifest(), unexpected: true })).toThrow(/fields/i);
    const duplicate = validManifest();
    duplicate.personalBudgetState.files.push({ ...duplicate.personalBudgetState.files[0]! });
    expect(() => validateBackupManifest(duplicate)).toThrow(/duplicate/i);
    const invalidDigest = validManifest();
    invalidDigest.personalBudgetState.files[0]!.sha256 = 'not-a-checksum';
    expect(() => validateBackupManifest(invalidDigest)).toThrow(/invalid/i);
    const unownedFile = validManifest();
    unownedFile.personalBudgetState.files[0]!.name = 'credentials.json' as never;
    expect(() => validateBackupManifest(unownedFile)).toThrow(/invalid/i);
  });

  it('does not impose the inbox size limit on historical state inventories', () => {
    const v1 = validManifest();
    v1.personalBudgetState.files[0]!.sizeBytes = MAX_STATE_FILE_BYTES + 1;
    expect(() => validateBackupManifest(v1)).not.toThrow();
    const v2 = {
      ...v1, schemaVersion: 2,
      personalBudgetState: { ...v1.personalBudgetState, documents: { directory: 'documents', files: [] } },
    };
    expect(() => validateBackupManifest(v2)).not.toThrow();
  });

  it('validates retention configuration and defaults safely', () => {
    expect(parseRetentionDays(undefined)).toBe(30);
    expect(parseRetentionDays('90')).toBe(90);
    expect(() => parseRetentionDays('0')).toThrow();
    expect(() => parseRetentionDays('3651')).toThrow();
    expect(() => parseRetentionDays('30 days')).toThrow();
  });

  it('creates checksum metadata and stable UTC names', () => {
    const data = new TextEncoder().encode('synthetic backup');
    expect(checksum(data)).toMatch(/^[a-f0-9]{64}$/);
    expect(checksumSidecarContents('/private/backups/test.tar.gz', checksum(data))).toContain('test.tar.gz');
    expect(makeBackupFilename(new Date('2026-11-01T12:00:00.000Z'))).toBe('personal-budget-20261101T120000Z.tar.gz');
  });
});
