import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { chooseRecovery } from '../../scripts/guided-restore.js';
import { unavailableBackupInventory, type BackupInventory } from '../../services/api/src/backup-inventory.js';

const label = 'personal-budget-20260501T120000Z-12345678-1234-4123-a123-123456789012.tar.gz.enc';
const entry = { label, sizeBytes: 123, modifiedAt: '2026-05-01T12:00:00Z', verification: 'not_verified' } as const;
const inventory: BackupInventory = {
  ...unavailableBackupInventory(), availability: 'available', key: 'present_structurally',
  entries: [{ ...entry, label: 'missing', checksum: 'missing' }, { ...entry, checksum: 'present' }],
};

it('limits recovery to numbered local pairs and requires confirmation after authentication', async () => {
  const ask = vi.fn<(question: string) => Promise<string>>().mockResolvedValueOnce('1').mockResolvedValueOnce('RESTAURAR 1');
  const selected = await chooseRecovery(inventory, ask);
  expect(selected.archive).toBe(join('.local', 'hardened', 'backups', label));
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0]?.[0]).not.toContain('missing');
  await selected.confirm('2026-05-01T11:59:59Z');
  expect(ask.mock.calls[1]?.[0]).toContain('2026-05-01T11:59:59.000Z');
});

it.each(['', '../archive', '01', '2', '1e0'])('rejects invalid selection %s', async choice => {
  await expect(chooseRecovery(inventory, async () => choice)).rejects.toThrow('cancelada');
});

it('cancels without the exact confirmation and refuses a missing key', async () => {
  const selected = await chooseRecovery(inventory, async () => '1');
  await expect(selected.confirm(entry.modifiedAt)).rejects.toThrow('cancelada');
  const ask = vi.fn();
  await expect(chooseRecovery({ ...inventory, key: 'missing' }, ask)).rejects.toThrow('clave');
  expect(ask).not.toHaveBeenCalled();
});
