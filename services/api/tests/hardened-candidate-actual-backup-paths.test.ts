import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { requireActualDataDirectory, selectRestoreStagingParent } from '../../../scripts/hardened-candidate-actual-backup-paths.js';

const roots: string[] = [];
async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'personal-budget-restore-paths-'));
  roots.push(root);
  return root;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('Actual backup and offline restore paths', () => {
  it.each([undefined, '', '   '])('requires explicit Actual data directory for full operations', (value) => {
    expect(() => requireActualDataDirectory(value)).toThrow(/ACTUAL_SERVER_DATA_DIR must be configured explicitly/);
  });
  it('keeps the explicit directory unchanged', () => {
    expect(requireActualDataDirectory('/synthetic/hardened-data')).toBe('/synthetic/hardened-data');
  });
  it('uses the existing app-state parent for an offline partition without Actual data', async () => {
    const root = await fixture();
    const appParent = join(root, 'app');
    const archiveParent = join(root, 'archives');
    await mkdir(appParent);
    await mkdir(archiveParent);
    expect(await selectRestoreStagingParent(join(archiveParent, 'archive.tar.gz.enc'), join(appParent, 'state')))
      .toBe(appParent);
  });
  it('uses a validated archive parent when app-state parent does not yet exist', async () => {
    const root = await fixture();
    const archives = join(root, 'archives');
    await mkdir(archives);
    expect(await selectRestoreStagingParent(join(archives, 'archive.tar.gz.enc'), join(root, 'uncreated', 'state')))
      .toBe(archives);
  });
  it('uses the explicit Actual data parent for full restore and never the archive path', async () => {
    const root = await fixture();
    const actualParent = join(root, 'hardened');
    await mkdir(actualParent);
    expect(await selectRestoreStagingParent(join(root, 'archive.tar.gz.enc'), join(root, 'state'), join(actualParent, 'data')))
      .toBe(actualParent);
    await expect(selectRestoreStagingParent(join(root, 'archive.tar.gz.enc'), join(root, 'state'), join(root, 'missing', 'data')))
      .rejects.toThrow();
  });
  it('rejects a staging parent that is a file', async () => {
    const root = await fixture();
    const file = join(root, 'not-a-directory');
    await writeFile(file, 'synthetic');
    await expect(selectRestoreStagingParent(join(root, 'archive.tar.gz.enc'), join(file, 'state')))
      .rejects.toThrow(/unsafe/i);
  });
  it.skipIf(process.platform === 'win32')('does not stage plaintext through a symbolic archive parent', async () => {
    const root = await fixture();
    await mkdir(join(root, 'archives'));
    await symlink(join(root, 'archives'), join(root, 'alias'));
    await expect(selectRestoreStagingParent(join(root, 'alias', 'archive.tar.gz.enc'), join(root, 'missing', 'state')))
      .rejects.toThrow(/unsafe/i);
  });
});
