import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { BudgetRepository } from '@personal-budget/finance-core';
import { BudgetRepositoryError } from '@personal-budget/finance-core';
import { ActualBudgetAdapter, createActualApiContract } from '@personal-budget/actual-adapter';
import { readAccountScope } from './account-scope.js';
import { readAppPreferences } from './app-preferences.js';
import { readCurrencyPreferences } from './currency-preferences.js';
import { readDocumentFile, readDocumentIndex } from './documents-store.js';
import { readFinancialActionState } from './financial-actions-store.js';
import { readFindingReviewState } from './intelligence-store.js';
import { readPeriodicReviewState } from './periodic-review-store.js';
import { readPlanningData } from './planning-store.js';
import { readWealthData } from './wealth-store.js';

const APP_STATE_FILE_NAMES = [
  'account-scope-preferences.json',
  'app-preferences.json',
  'currency-preferences.json',
  'financial-intelligence-state.json',
  'financial-actions.json',
  'periodic-reviews.json',
  'planning-data.json',
  'wealth-data.json',
  'documents-index.json',
] as const;
const MIGRATION_MARKER = '.personal-budget-context.json';

export interface LocalBudgetOption {
  readonly key: string;
  readonly name: string;
  readonly active: boolean;
}
interface LocalBudgetRecord {
  readonly cloudFileId: string;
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
function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; } catch (error) { if (isMissing(error)) return false; throw error; }
}
async function writeMarker(path: string, key: string): Promise<void> {
  await writeFile(join(path, MIGRATION_MARKER), JSON.stringify({ version: 1, budgetKey: key }) + '\n', { flag: 'wx', mode: 0o600 });
  await chmod(join(path, MIGRATION_MARKER), 0o600).catch(() => undefined);
}
async function safeCopyLegacyState(sourceDirectory: string, targetDirectory: string, key: string, copyLegacy: boolean): Promise<void> {
  const stage = join(resolve(targetDirectory, '..'), '.budget-state-stage-' + randomUUID());
  await mkdir(stage, { recursive: false, mode: 0o700 });
  try {
    for (const name of APP_STATE_FILE_NAMES) {
      if (!copyLegacy) break;
      const source = join(sourceDirectory, name);
      const info = await lstat(source).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error));
      if (!info) continue;
      if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024 * 1024) {
        throw new Error('Legacy application state contains an unsafe or oversized file.');
      }
      const parsed = JSON.parse(await readFile(source, 'utf8')) as unknown;
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Legacy application state contains an invalid document.');
      }
      await copyFile(source, join(stage, name));
      await chmod(join(stage, name), 0o600).catch(() => undefined);
    }

    const sourceDocuments = join(sourceDirectory, 'documents');
    const documentsInfo = copyLegacy
      ? await lstat(sourceDocuments).catch((error: unknown) => isMissing(error) ? null : Promise.reject(error))
      : null;
    if (documentsInfo) {
      if (!documentsInfo.isDirectory() || documentsInfo.isSymbolicLink()) {
        throw new Error('Legacy document storage is not a safe directory.');
      }
      const names = await readdir(sourceDocuments);
      const validNames = new Set<string>();
      for (const name of names) {
        if (!/^[0-9a-f-]{36}\.(?:pdf|jpg|png)$/.test(name)) {
          throw new Error('Legacy document storage contains an unexpected filename.');
        }
        const file = await lstat(join(sourceDocuments, name));
        if (!file.isFile() || file.isSymbolicLink() || file.size < 8 || file.size > 10 * 1024 * 1024) {
          throw new Error('Legacy document storage contains an unsafe file.');
        }
        validNames.add(name);
      }
      const indexPath = join(sourceDirectory, 'documents-index.json');
      if (validNames.size > 0) {
        if (!await exists(indexPath)) throw new Error('Legacy documents exist without a document index.');
        const index = JSON.parse(await readFile(indexPath, 'utf8')) as { documents?: unknown };
        if (!Array.isArray(index.documents)) throw new Error('Legacy document index is invalid.');
        const indexedNames = new Set(index.documents.map((entry) => {
          if (entry === null || typeof entry !== 'object' || typeof (entry as { fileName?: unknown }).fileName !== 'string') {
            throw new Error('Legacy document index contains an invalid entry.');
          }
          return (entry as { fileName: string }).fileName;
        }));
        if (indexedNames.size !== validNames.size || [...validNames].some((name) => !indexedNames.has(name))) {
          throw new Error('Legacy document inventory does not match its index.');
        }
      }
      const targetDocuments = join(stage, 'documents');
      await mkdir(targetDocuments, { recursive: true, mode: 0o700 });
      for (const name of names) {
        await copyFile(join(sourceDocuments, name), join(targetDocuments, name));
        await chmod(join(targetDocuments, name), 0o600).catch(() => undefined);
      }
    }

    await validateCopiedState(stage);
    await writeMarker(stage, key);
    if (await exists(targetDirectory)) throw new Error('The target budget state already exists; migration will not overwrite it.');
    await rename(stage, targetDirectory);
    await chmod(targetDirectory, 0o700).catch(() => undefined);
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
async function validateCopiedState(directory: string): Promise<void> {
  await Promise.all([
    readAccountScope(directory),
    readAppPreferences(directory),
    readCurrencyPreferences(directory, 'EUR'),
    readFindingReviewState(directory),
    readFinancialActionState(directory),
    readPeriodicReviewState(directory),
    readPlanningData(directory),
    readWealthData(directory),
  ]);
  const index = await readDocumentIndex(directory);
  for (const document of index.documents) await readDocumentFile(directory, document);
}

async function hasLegacyState(directory: string): Promise<boolean> {
  for (const name of APP_STATE_FILE_NAMES) {
    if (await exists(join(directory, name))) return true;
  }
  const documents = join(directory, 'documents');
  if (await exists(documents)) {
    const info = await lstat(documents);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Legacy document storage is not a safe directory.');
    if ((await readdir(documents)).length > 0) return true;
  }
  return false;
}
async function ensureBudgetStatePartition(stateDirectory: string, legacyDirectory: string, key: string): Promise<string> {
  const stateRoot = resolve(stateDirectory);
  const target = join(stateRoot, 'budgets', key);
  const budgetsRoot = resolve(stateDirectory, 'budgets');
  await mkdir(budgetsRoot, { recursive: true, mode: 0o700 });
  const budgetsRootInfo = await lstat(budgetsRoot);
  if (!budgetsRootInfo.isDirectory() || budgetsRootInfo.isSymbolicLink()) {
    throw new Error('Budget state partition root is not a safe directory.');
  }
  if (await exists(target)) {
    const info = await lstat(target);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Budget state partition is not a safe directory.');
    const markerPath = join(target, MIGRATION_MARKER);
    if (await exists(markerPath)) {
      const markerInfo = await lstat(markerPath);
      if (!markerInfo.isFile() || markerInfo.isSymbolicLink() || markerInfo.size > 4_096) {
        throw new Error('Budget state identity marker is unsafe.');
      }
      const marker = JSON.parse(await readFile(markerPath, 'utf8')) as { version?: unknown; budgetKey?: unknown };
      if (marker.version !== 1 || marker.budgetKey !== key) throw new Error('Budget state identity marker is inconsistent.');
      return target;
    }
    if ((await readdir(target)).length > 0) throw new Error('Budget state partition exists without an identity marker; refusing to adopt it.');
    await rm(target, { recursive: true, force: true });
  }
  const ownerPath = join(stateRoot, '.legacy-state-owner.json');
  let ownerKey: string | null = null;
  if (await exists(ownerPath)) {
    const ownerInfo = await lstat(ownerPath);
    if (!ownerInfo.isFile() || ownerInfo.isSymbolicLink() || ownerInfo.size > 4_096) {
      throw new Error('Legacy state ownership marker is unsafe.');
    }
    const owner = JSON.parse(await readFile(ownerPath, 'utf8')) as { version?: unknown; budgetKey?: unknown };
    if (owner.version !== 1 || typeof owner.budgetKey !== 'string' || !/^[a-f0-9]{64}$/.test(owner.budgetKey)) {
      throw new Error('Legacy state ownership marker is invalid.');
    }
    ownerKey = owner.budgetKey;
  } else if (await hasLegacyState(legacyDirectory)) {
    try {
      await writeFile(ownerPath, JSON.stringify({ version: 1, budgetKey: key }) + '\n', { flag: 'wx', mode: 0o600 });
      await chmod(ownerPath, 0o600).catch(() => undefined);
      ownerKey = key;
    } catch (error) {
      if (!isMissing(error) && !(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      const owner = JSON.parse(await readFile(ownerPath, 'utf8')) as { version?: unknown; budgetKey?: unknown };
      if (owner.version !== 1 || typeof owner.budgetKey !== 'string' || !/^[a-f0-9]{64}$/.test(owner.budgetKey)) {
        throw new Error('Legacy state ownership marker is invalid.');
      }
      ownerKey = owner.budgetKey;
    }
  }
  await safeCopyLegacyState(legacyDirectory, target, key, ownerKey === key);
  return target;
}

export class BudgetContextManager {
  private adapter: ActualBudgetAdapter | null = null;
  private activeBudgetId: string | null = null;
  private activeBudgetKey: string | null = null;
  private localBudgets: LocalBudgetRecord[] = [];
  private switchQueue: Promise<void> = Promise.resolve();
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
              property === 'importTransactions') return undefined;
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

  public async refreshBudgets(): Promise<readonly LocalBudgetOption[]> {
    if (!this.initialized) await this.initialize();
    if (this.hasActiveBudget) return this.listBudgets();

    const probe = this.adapter ?? this.createAdapter();
    this.adapter = probe;
    const available = [...await probe.listLocalBudgets()];
    if (new Set(available.map((budget) => budget.cloudFileId)).size !== available.length) {
      throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Actual Budget returned an ambiguous local budget inventory.');
    }
    this.localBudgets = available;
    const configuredMatches = this.options.initialBudgetId
      ? available.filter((budget) => budget.cloudFileId === this.options.initialBudgetId)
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
  }
  public get hasActiveBudget(): boolean { return this.activeBudgetId !== null && this.adapter !== null; }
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

  public async switchBudget(key: string): Promise<LocalBudgetOption> {
    const result = this.switchQueue.then(async () => {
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
    this.switchQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  public async close(): Promise<void> {
    await this.switchQueue;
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
    const candidate = this.createAdapter(budget.cloudFileId);
    try {
      const setup = await candidate.getSetupInfo();
      if (!setup.budgetNameAvailable || !setup.activeBudgetName || setup.activeBudgetName !== budget.name.trim().slice(0, 120)) {
        throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Actual Budget did not confirm the requested local budget.');
      }
      await ensureBudgetStatePartition(this.options.stateDirectory, this.options.legacyStateDirectory, key);
      this.adapter = candidate;
      this.activeBudgetId = budget.cloudFileId;
      this.activeBudgetKey = key;
    } catch (error) {
      await candidate.close().catch(() => undefined);
      throw error;
    }
  }
}
