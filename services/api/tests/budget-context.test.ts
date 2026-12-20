import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ActualBudgetAdapter } from '@personal-budget/actual-adapter';
import { BudgetContextManager } from '../src/budget-context.js';

const budgets = [
  { cloudFileId: 'synthetic-file-budget-a', syncId: 'synthetic-sync-budget-a', name: 'Synthetic Budget A' },
  { cloudFileId: 'synthetic-file-budget-b', syncId: 'synthetic-sync-budget-b', name: 'Synthetic Budget B' },
] as const;
const directories: string[] = [];
const adapters: Array<{ closed: boolean }> = [];

function createAdapter(budgetId?: string): ActualBudgetAdapter {
  const adapter = {
    isConfigured: Boolean(budgetId),
    closed: false,
    async listLocalBudgets() { return budgets; },
    async getSetupInfo() {
      const active = budgets.find((item) => item.syncId === budgetId);
      return {
        activeBudgetName: active?.name ?? null,
        budgetNameAvailable: true,
        actualDefaultCurrencyCode: 'EUR',
        serverVersion: '26.12.0',
        lastSuccessfulSyncAt: '2026-12-09T00:00:00.000Z',
      };
    },
    async close() { adapter.closed = true; },
  };
  adapters.push(adapter);
  return adapter as unknown as ActualBudgetAdapter;
}

async function setup(legacy = false) {
  const root = await mkdtemp(join(tmpdir(), 'budget-context-isolation-'));
  directories.push(root);
  const cacheDirectory = join(root, 'actual-cache');
  const stateDirectory = join(root, 'app-state');
  const legacyStateDirectory = join(root, 'legacy-state');
  await mkdir(cacheDirectory);
  await mkdir(legacyStateDirectory);
  if (legacy) {
    await writeFile(join(legacyStateDirectory, 'app-preferences.json'), JSON.stringify({
      theme: 'dark', locale: 'es-ES',
    }));
  }
  const manager = new BudgetContextManager({
    serverURL: 'http://127.0.0.1:5006',
    cacheDirectory,
    stateDirectory,
    legacyStateDirectory,
    createAdapter,
  });
  await manager.initialize();
  await manager.refreshBudgets();
  return { manager, stateDirectory, legacyStateDirectory };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  adapters.length = 0;
});

describe('BudgetContextManager', () => {
  it('migrates legacy state to only the first selected budget and keeps later partitions separate', async () => {
    const { manager, legacyStateDirectory } = await setup(true);
    try {
      const [budgetA, budgetB] = manager.listBudgets();
      expect(budgetA).toBeDefined();
      expect(budgetB).toBeDefined();
      expect(JSON.stringify(manager.listBudgets())).not.toContain('synthetic-sync-budget');
      await manager.switchBudget(budgetA!.key);
      const budgetAPath = manager.getStateDirectory();
      await expect(readFile(join(budgetAPath, 'app-preferences.json'), 'utf8')).resolves.toContain('"dark"');
      expect(manager.repository.isConfigured).toBe(true);

      await manager.switchBudget(budgetB!.key);
      const budgetBPath = manager.getStateDirectory();
      await expect(readFile(join(budgetBPath, 'app-preferences.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(join(budgetAPath, 'app-preferences.json'), 'utf8')).resolves.toContain('"dark"');
      await expect(readFile(join(legacyStateDirectory, 'app-preferences.json'), 'utf8')).resolves.toContain('"dark"');
      expect(manager.listBudgets().find((item) => item.active)?.key).toBe(budgetB!.key);
    } finally { await manager.close(); }
  });


  it('preserves isolated partition state after recreating the runtime manager', async () => {
    const { manager, stateDirectory, legacyStateDirectory } = await setup();
    const [budgetA, budgetB] = manager.listBudgets();
    await manager.switchBudget(budgetA!.key);
    const partitionA = manager.getStateDirectory();
    await writeFile(join(partitionA, 'app-preferences.json'), JSON.stringify({
      theme: 'dark', locale: 'es-ES', setupCompleted: true, analysisHistoryMonths: 12,
    }));
    await manager.switchBudget(budgetB!.key);
    const partitionB = manager.getStateDirectory();
    await writeFile(join(partitionB, 'app-preferences.json'), JSON.stringify({
      theme: 'light', locale: 'en-GB', setupCompleted: true, analysisHistoryMonths: 24,
    }));
    await manager.close();

    const restarted = new BudgetContextManager({
      serverURL: 'http://127.0.0.1:5006',
      cacheDirectory: join(stateDirectory, '..', 'actual-cache'),
      stateDirectory,
      legacyStateDirectory,
      createAdapter,
    });
    try {
      await restarted.initialize();
      await restarted.refreshBudgets();
      await restarted.switchBudget(budgetA!.key);
      await expect(readFile(join(restarted.getStateDirectory(), 'app-preferences.json'), 'utf8')).resolves.toContain('"dark"');
      await restarted.switchBudget(budgetB!.key);
      await expect(readFile(join(restarted.getStateDirectory(), 'app-preferences.json'), 'utf8')).resolves.toContain('"light"');
    } finally { await restarted.close(); }
  });


  it('serializes concurrent discovery so a single local budget activates exactly one adapter', async () => {
    const root = await mkdtemp(join(tmpdir(), 'budget-context-discovery-'));
    directories.push(root);
    let adapterCreations = 0;
    const oneBudget = { cloudFileId: 'synthetic-only-local-file', syncId: 'synthetic-only-local-budget', name: 'Only local budget' };
    const manager = new BudgetContextManager({
      serverURL: 'http://127.0.0.1:5006',
      cacheDirectory: join(root, 'cache'),
      stateDirectory: join(root, 'state'),
      legacyStateDirectory: join(root, 'legacy'),
      initialBudgetId: oneBudget.syncId,
      createAdapter: (budgetId) => {
        adapterCreations += 1;
        return {
          isConfigured: Boolean(budgetId),
          async listLocalBudgets() { return [oneBudget]; },
          async getSetupInfo() {
            return {
              activeBudgetName: budgetId ? oneBudget.name : null,
              budgetNameAvailable: true,
              actualDefaultCurrencyCode: 'EUR',
              serverVersion: '26.12.0',
              lastSuccessfulSyncAt: null,
            };
          },
          async close() {},
        } as unknown as ActualBudgetAdapter;
      },
    });
    try {
      await manager.initialize();
      const [first, second] = await Promise.all([manager.refreshBudgets(), manager.refreshBudgets()]);
      expect(first).toHaveLength(1);
      expect(second).toHaveLength(1);
      expect(first[0]?.active).toBe(true);
      expect(second[0]?.active).toBe(true);
      expect(adapterCreations).toBe(2);
      expect(manager.hasActiveBudget).toBe(true);
    } finally { await manager.close(); }
  });

  it('releases a newly claimed legacy owner marker when migration validation fails, then retries safely', async () => {
    const { manager, stateDirectory, legacyStateDirectory } = await setup(true);
    const [budgetA] = manager.listBudgets();
    const legacyPreferences = join(legacyStateDirectory, 'app-preferences.json');
    const ownerMarker = join(stateDirectory, '.legacy-state-owner.json');
    try {
      await writeFile(legacyPreferences, '{invalid json');
      await expect(manager.switchBudget(budgetA!.key)).rejects.toThrow();
      await expect(readFile(ownerMarker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      await writeFile(legacyPreferences, JSON.stringify({
        theme: 'dark', locale: 'es-ES',
      }));
      await manager.switchBudget(budgetA!.key);
      expect(manager.getStateDirectory()).toContain(budgetA!.key);
      await expect(readFile(join(manager.getStateDirectory(), 'app-preferences.json'), 'utf8')).resolves.toContain('"dark"');
      const marker = JSON.parse(await readFile(ownerMarker, 'utf8')) as { version?: number; budgetKey?: string };
      expect(marker).toEqual({ version: 1, budgetKey: budgetA!.key });
    } finally { await manager.close(); }
  });

  it('fails closed rather than adopting an existing unmarked partition', async () => {
    const { manager, stateDirectory } = await setup();
    const first = manager.listBudgets()[0]!;
    await mkdir(join(stateDirectory, 'budgets', first.key), { recursive: true });
    await writeFile(join(stateDirectory, 'budgets', first.key, 'unexpected.json'), '{}');
    try {
      await expect(manager.switchBudget(first.key)).rejects.toThrow('without an identity marker');
      expect(manager.hasActiveBudget).toBe(false);
    } finally { await manager.close(); }
  });

  it('rejects duplicate provider identities rather than presenting ambiguous choices', async () => {
    const root = await mkdtemp(join(tmpdir(), 'budget-context-ambiguous-'));
    directories.push(root);
    const manager = new BudgetContextManager({
      serverURL: 'http://127.0.0.1:5006',
      cacheDirectory: join(root, 'cache'),
      stateDirectory: join(root, 'state'),
      legacyStateDirectory: join(root, 'legacy'),
      createAdapter: () => ({
        async listLocalBudgets() { return [budgets[0], budgets[0]]; },
        async close() {},
      } as unknown as ActualBudgetAdapter),
    });
    await manager.initialize();
    await expect(manager.refreshBudgets()).rejects.toThrow('ambiguous local budget inventory');
    await manager.close();
  });
});
