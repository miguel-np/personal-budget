import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertExistingBudgetPartition, selectRestoreStagingParent } from '../../../scripts/actual-backup-paths.js';

const roots: string[] = [];
async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'personal-budget-restore-paths-'));
  roots.push(root);
  return root;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('Actual backup and offline restore paths', () => {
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
  it('requires an existing exact opaque budget identity without creating a partition', async () => {
    const root = await fixture();
    const app = join(root, 'state');
    const key = 'a'.repeat(64);
    await mkdir(join(app, 'budgets'), { recursive: true });
    await expect(assertExistingBudgetPartition(app, key)).rejects.toThrow(/No matching existing hardened budget state partition/);
    expect(await readdir(join(app, 'budgets'))).toEqual([]);
    const target = join(app, 'budgets', key);
    await mkdir(target);
    const marker = join(target, '.personal-budget-context.json');
    await writeFile(marker, JSON.stringify({ version: 1, budgetKey: 'b'.repeat(64) }));
    await expect(assertExistingBudgetPartition(app, key)).rejects.toThrow(/No matching existing/);
    await writeFile(marker, JSON.stringify({ version: 1, budgetKey: key }));
    expect(await assertExistingBudgetPartition(app, key)).toBe(target);
  });
  it.skipIf(process.platform === 'win32')('does not trust a symbolic partition marker', async () => {
    const root = await fixture();
    const app = join(root, 'state');
    const key = 'a'.repeat(64);
    const target = join(app, 'budgets', key);
    await mkdir(target, { recursive: true });
    const outside = join(root, 'marker');
    await writeFile(outside, JSON.stringify({ version: 1, budgetKey: key }));
    await symlink(outside, join(target, '.personal-budget-context.json'));
    await expect(assertExistingBudgetPartition(app, key)).rejects.toThrow(/No matching existing/);
  });
});
