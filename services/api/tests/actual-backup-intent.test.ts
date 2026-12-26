import { describe, expect, it } from 'vitest';
import { parseActualBackupIntent } from '../../../scripts/actual-backup-intent.js';

const key = 'a'.repeat(64);
const archive = '/synthetic/old.tar.gz.enc';
describe('hardened backup CLI intent', () => {
  it('accepts explicit backup and confirmed full restore', () => {
    expect(parseActualBackupIntent(['backup'])).toEqual({ kind: 'backup' });
    expect(parseActualBackupIntent(['restore', archive, '--confirm-data-restore'])).toEqual({ kind: 'full-restore', archive });
  });
  it('keeps verification separate from any destructive intent', () => {
    expect(parseActualBackupIntent(['verify', archive])).toEqual({ kind: 'verify', archive });
    expect(() => parseActualBackupIntent(['verify', archive, '--confirm-data-restore'])).toThrow();
    expect(() => parseActualBackupIntent(['verify', archive, '--budget-key', key])).toThrow();
    expect(() => parseActualBackupIntent(['verify', 'plain.tar.gz'])).toThrow();
  });
  it('only accepts an explicit historical key file for selected app-state recovery', () => {
    expect(parseActualBackupIntent(['restore', archive, '--confirm-data-restore', '--budget-key', key, '--key-file', '/synthetic/key']))
      .toEqual({ kind: 'selected-restore', archive, budgetKey: key, keyFile: '/synthetic/key' });
    expect(() => parseActualBackupIntent(['restore', archive, '--confirm-data-restore', '--key-file', '/synthetic/key']))
      .toThrow(/only for selected/);
  });
  it.each([
    [], ['backup', '--unknown'], ['restore', archive], ['restore', '/synthetic/plain.tar.gz', '--confirm-data-restore'],
    ['restore', archive, '--confirm-data-restore', '--budget-key', 'bad'],
    ['restore', archive, '--confirm-data-restore', '--budget-key', key, '--key-file'],
    ['restore', archive, '--confirm-data-restore', '--budget-key', key, '--budget-key', key],
    ['restore', archive, '--confirm-data-restore', '--confirm-data-restore'],
    ['restore', archive, '--confirm-data-restore', '--unknown'],
  ].map((args) => ({ args })))('rejects invalid or ambiguous intent before command execution', ({ args }) => {
    expect(() => parseActualBackupIntent(args)).toThrow();
  });
});
