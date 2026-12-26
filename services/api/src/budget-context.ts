import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { BudgetRepository } from '@personal-budget/finance-core';
import { BudgetRepositoryError } from '@personal-budget/finance-core';
import { ActualBudgetAdapter, createActualApiContract } from '@personal-budget/actual-adapter';
import { ensureBudgetStatePartition } from './budget-state-migration.js';

export interface LocalBudgetOption {
  readonly key: string;
  readonly name: string;
  readonly active: boolean;
}
interface LocalBudgetRecord {
  readonly cloudFileId: string;
  readonly syncId: string;
  readonly name: string;
}
export interface BudgetContextOptions {
  readonly serverURL: string;
  readonly password?: string;
  readonly cacheDirectory: string;
  readonly stateDirectory: string;
  readonly legacyStateDirectory: string;
  readonly initialBudgetId?: string;
  readonly createAdapter?: (budgetId?: string) => ActualBudgetAdapter;
}
function opaqueBudgetKey(cloudFileId: string): string {
  return createHash('sha256').update('personal-budget:actual:').update(cloudFileId, 'utf8').digest('hex');
}

export class BudgetContextManager {
  private adapter: ActualBudgetAdapter | null = null;
  private activeBudgetId: string | null = null;
  private activeBudgetKey: string | null = null;
  private activationRevision = 0;
  private localBudgets: LocalBudgetRecord[] = [];
  private contextQueue: Promise<void> = Promise.resolve();
  private initialized = false;
  public readonly repository: BudgetRepository;

  public constructor(private readonly options: BudgetContextOptions) {
    this.repository = new Proxy({} as BudgetRepository, {
      get: (_target, property) => {
        if (property === 'isConfigured') return Boolean(this.adapter && this.activeBudgetId && this.adapter.isConfigured);
        const adapter = this.adapter;
        if (!adapter || !this.activeBudgetId) {
          if (property === 'updateTransactionSafely' || property === 'updateTransactionCategoriesBatch' ||
              property === 'updateTransactionCategory' || property === 'updateTransaction' ||
              property === 'getBudgetMonth' || property === 'getBudgetAllocations' ||
              property === 'setBudgetAmount' || property === 'listTransferPayees' ||
              property === 'importTransactions' || property === 'createAccount' || property === 'listCategoryCatalog' || property === 'commitCategoryCatalog') return undefined;
          return () => Promise.reject(new BudgetRepositoryError('NOT_CONFIGURED', 'Select a local Actual Budget before requesting financial data.'));
        }
        const value = Reflect.get(adapter, property, adapter) as unknown;
        return typeof value === 'function' ? value.bind(adapter) : value;
      },
    });
  }

  private createAdapter(budgetId?: string): ActualBudgetAdapter {
    if (this.options.createAdapter) return this.options.createAdapter(budgetId);
    return new ActualBudgetAdapter({
      serverURL: this.options.serverURL,
      dataDir: this.options.cacheDirectory,
      ...(this.options.password ? { password: this.options.password } : {}),
      ...(budgetId ? { budgetId } : {}),
    }, createActualApiContract());
  }

  private enqueueContextAction<T>(action: () => Promise<T>): Promise<T> {
    const result = this.contextQueue.then(action);
    this.contextQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  public async initialize(): Promise<void> {
    if (this.initialized) return;
    const cachePath = resolve(this.options.cacheDirectory);
    const statePath = resolve(this.options.stateDirectory);
    const cacheToState = relative(cachePath, statePath);
    const stateToCache = relative(statePath, cachePath);
    const overlaps = (path: string) => path === '' || (!path.startsWith('..' + sep) && path !== '..' && !isAbsolute(path));
    if (overlaps(cacheToState) || overlaps(stateToCache)) {
      throw new Error('ACTUAL_DATA_DIR and APP_STATE_DIR must be separate, non-overlapping directories.');
    }
    await mkdir(this.options.cacheDirectory, { recursive: true, mode: 0o700 });
    await mkdir(this.options.stateDirectory, { recursive: true, mode: 0o700 });
    // Do not make API startup depend on an online Actual server. The first
    // budget/setup request performs the official local-budget enumeration.
    this.adapter = this.createAdapter();
    this.initialized = true;
  }

  public refreshBudgets(): Promise<readonly LocalBudgetOption[]> {
    return this.enqueueContextAction(async () => {
    if (!this.initialized) await this.initialize();
    if (this.hasActiveBudget && this.adapter) {
      const refreshed = [...await this.adapter.listLocalBudgets()];
      if (new Set(refreshed.map((budget) => budget.cloudFileId)).size !== refreshed.length) {
        throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Actual Budget returned an ambiguous local budget inventory.');
      }
      this.localBudgets = refreshed;
      if (!refreshed.some((budget) => budget.cloudFileId === this.activeBudgetId)) {
        await this.adapter.close();
        this.adapter = null;
        this.activeBudgetId = null;
        this.activeBudgetKey = null;
      }
      return this.listBudgets();
    }

    const probe = this.adapter ?? this.createAdapter();
    this.adapter = probe;
    const available = [...await probe.listLocalBudgets()];
    if (new Set(available.map((budget) => budget.cloudFileId)).size !== available.length) {
      throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Actual Budget returned an ambiguous local budget inventory.');
    }
    this.localBudgets = available;
    const configuredMatches = this.options.initialBudgetId
      ? available.filter((budget) => budget.syncId === this.options.initialBudgetId)
      : [];
    const selected = this.options.initialBudgetId
      ? configuredMatches.length === 1 ? configuredMatches[0]! : null
      : available.length === 1 ? available[0] ?? null : null;
    if (!selected) return this.listBudgets();

    await probe.close();
    this.adapter = null;
    try {
      await this.activate(selected);
    } catch (error) {
      this.adapter = this.createAdapter();
      throw error;
    }
    return this.listBudgets();
    });
  }
  public get hasActiveBudget(): boolean { return this.activeBudgetId !== null && this.adapter !== null; }
  public getActiveBudgetKey(): string | null {
    return this.hasActiveBudget ? this.activeBudgetKey : null;
  }
  public getActivationRevision(): number { return this.activationRevision; }
  public getStateDirectory(): string {
    return this.activeBudgetKey
      ? join(resolve(this.options.stateDirectory), 'budgets', this.activeBudgetKey)
      : join(resolve(this.options.stateDirectory), '.unselected');
  }
  public listBudgets(): readonly LocalBudgetOption[] {
    return this.localBudgets.map((budget) => ({
      key: opaqueBudgetKey(budget.cloudFileId),
      name: budget.name,
      active: budget.cloudFileId === this.activeBudgetId,
    }));
  }
  public async getSetupInfo(): Promise<{
    readonly activeBudgetName: string | null;
    readonly budgetNameAvailable: boolean;
    readonly actualDefaultCurrencyCode: string | null;
    readonly serverVersion: string | null;
    readonly lastSuccessfulSyncAt: string | null;
  }> {
    if (!this.adapter || !this.activeBudgetId) {
      return { activeBudgetName: null, budgetNameAvailable: false, actualDefaultCurrencyCode: null, serverVersion: null, lastSuccessfulSyncAt: null };
    }
    return this.adapter.getSetupInfo();
  }

  public switchBudget(key: string): Promise<LocalBudgetOption> {
    return this.enqueueContextAction(async () => {
      const matching = this.listBudgets().filter((budget) => budget.key === key);
      if (matching.length !== 1) throw new BudgetRepositoryError('INVALID_INPUT', 'The selected local budget is not available.');
      const selected = this.findBudgetByKey(key);
      if (selected.cloudFileId === this.activeBudgetId) return matching[0]!;
      const previousId = this.activeBudgetId;
      const previousAdapter = this.adapter;
      try {
        if (previousAdapter) await previousAdapter.close();
        this.adapter = null;
        await this.activate(selected);
        return this.listBudgets().find((budget) => budget.key === key)!;
      } catch (error) {
        if (this.adapter) await this.adapter.close().catch(() => undefined);
        this.adapter = null;
        if (previousId) {
          try { await this.activate(this.findBudgetByActualId(previousId)); }
          catch { this.adapter = null; this.activeBudgetId = null; this.activeBudgetKey = null;  }
        } else {
          const probe = this.createAdapter();
          try { await probe.listLocalBudgets(); this.adapter = probe; }
          catch { await probe.close().catch(() => undefined); }
        }
        throw error;
      }
    });
  }

  public async close(): Promise<void> {
    await this.contextQueue;
    if (this.adapter) {
      await this.adapter.close();
      this.adapter = null;
    }
    this.activeBudgetId = null;
    this.activeBudgetKey = null;
  }

  private findBudgetByActualId(id: string): LocalBudgetRecord {
    const matches = this.localBudgets.filter((budget) => budget.cloudFileId === id);
    if (matches.length !== 1) throw new BudgetRepositoryError('NOT_CONFIGURED', 'The configured Actual Budget is not uniquely available locally.');
    return matches[0]!;
  }
  private findBudgetByKey(key: string): LocalBudgetRecord {
    const matches = this.localBudgets.filter((budget) => opaqueBudgetKey(budget.cloudFileId) === key);
    if (matches.length !== 1) throw new BudgetRepositoryError('INVALID_INPUT', 'The selected local budget is not available.');
    return matches[0]!;
  }
  private async activate(budget: LocalBudgetRecord): Promise<void> {
    const key = opaqueBudgetKey(budget.cloudFileId);
    const candidate = this.createAdapter(budget.syncId);
    try {
      const setup = await candidate.getSetupInfo();
      if (!setup.budgetNameAvailable || !setup.activeBudgetName || setup.activeBudgetName !== budget.name.trim().slice(0, 120)) {
        throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Actual Budget did not confirm the requested local budget.');
      }
      await ensureBudgetStatePartition(this.options.stateDirectory, this.options.legacyStateDirectory, key);
      this.adapter = candidate;
      // A successful selection of a different budget revokes earlier reviews, even after returning.
      if (this.activeBudgetId !== budget.cloudFileId) this.activationRevision += 1;
      this.activeBudgetId = budget.cloudFileId;
      this.activeBudgetKey = key;
    } catch (error) {
      await candidate.close().catch(() => undefined);
      throw error;
    }
  }
}
