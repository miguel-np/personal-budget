import { describe, expect, it } from 'vitest';
import { runSafeUpdate } from '../../../scripts/hardened-candidate-safe-update.js';

const hardened = 'personal-budget-actual:26.12.0-hardened';
const blockedImages = [
  'actualbudget/actual-server:26.10.0', 'actualbudget/actual-server:26.11.0',
  'actualbudget/actual-server:26.12.0', hardened, 'actualbudget/actual-server:26.13.0',
];

describe('Actual hardened-only update policy', () => {
  it.each(blockedImages)('blocks preflight, update and rollback to %s', (target) => {
    expect(() => runSafeUpdate(['preflight', '--to', target])).toThrow(/No supported Actual runtime update or rollback/);
    expect(() => runSafeUpdate(['update', '--to', target, '--confirm'])).toThrow(/No supported Actual runtime update or rollback/);
    expect(() => runSafeUpdate(['restore-backup', '--backup', 'never-read.tar.gz.enc', '--to-image', target, '--confirm-data-restore']))
      .toThrow(/No supported Actual runtime update or rollback/);
  });
  it('does not expose a successful path for incomplete arguments or unknown commands', () => {
    expect(() => runSafeUpdate(['update'])).toThrow(/No supported Actual runtime update or rollback/);
    expect(() => runSafeUpdate(['help'])).toThrow(/No runtime transition is currently supported/);
  });
});
