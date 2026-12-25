import { lstat, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

async function safeExistingParent(path: string, optional: boolean): Promise<boolean> {
  const info = await lstat(path).catch((error: unknown) => {
    if (optional && error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (info === null) return false;
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Restore staging directory is unsafe.');
  return true;
}

export async function selectRestoreStagingParent(
  archive: string,
  appDataDirectory: string,
  actualDataDirectory?: string,
): Promise<string> {
  if (actualDataDirectory !== undefined) {
    const parent = dirname(actualDataDirectory);
    await safeExistingParent(parent, false);
    return parent;
  }
  const appParent = dirname(appDataDirectory);
  if (await safeExistingParent(appParent, true)) return appParent;
  const archiveParent = dirname(archive);
  await safeExistingParent(archiveParent, false);
  return archiveParent;
}

export async function assertExistingBudgetPartition(appDataDirectory: string, budgetKey: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(budgetKey)) throw new Error('The selected budget key is invalid.');
  const budgetsRoot = join(appDataDirectory, 'budgets');
  const target = join(budgetsRoot, budgetKey);
  try {
    await safeExistingParent(appDataDirectory, false);
    await safeExistingParent(budgetsRoot, false);
    await safeExistingParent(target, false);
    const markerPath = join(target, '.personal-budget-context.json');
    const info = await lstat(markerPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4_096) throw new Error('Unsafe budget marker.');
    const marker = JSON.parse(await readFile(markerPath, 'utf8')) as unknown;
    if (typeof marker !== 'object' || marker === null || Array.isArray(marker) ||
        (marker as Record<string, unknown>).version !== 1 ||
        (marker as Record<string, unknown>).budgetKey !== budgetKey) throw new Error('Mismatched budget marker.');
  } catch {
    throw new Error('No matching existing hardened budget state partition was verified. Preserve the archive and key; no app state was restored.');
  }
  return target;
}
