import { mkdtemp, rm, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { BudgetRepository } from '@personal-budget/finance-core';
import { BudgetRepositoryError } from '@personal-budget/finance-core';
import { ActualBudgetAdapter, createActualApiContract, assertVerifiedLocalCache, inspectRestoreServerFileIds, FirstBudgetInputSchema, type FirstBudgetInput, type ExistingBudgetCandidate, type ExistingBudgetIdentity } from '@personal-budget/actual-adapter';
import { installAdditionalPartition, assertAttachedBudgetStatePartition, assertExistingRestoredBudgetPartition, ensureBudgetStatePartition } from './budget-state-migration.js';
import { recoverInitialBudget } from './initial-recovery.js';
import { recoverableIntent, assertFirstBudgetDirectoriesEmpty, firstBudgetIntentState, completedExistingBudgetIdentity, type AttachedBudgetIdentity } from './first-budget-intent.js';
import {assertRestoredSdkAdmissionAuthority,type RestoredSdkAdmissionIdentity} from './restored-sdk-admission-authority.js';
import { prepareRestoredSdkContext } from './restored-sdk-startup.js';
import { createVerifiedFirstBudget } from './first-budget-service.js';
import { connectVerifiedExistingBudget } from './existing-budget-service.js';
import { opaqueBudgetKey } from './budget-identity.js';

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
  /** Conservative internal policy, supplied only by verified restored-cache resolver. */
  readonly explicitSelectionOnly?:boolean;
  readonly createAdapter?: (budgetId?: string, cacheDirectory?: string) => ActualBudgetAdapter;
}

const optionalRepositoryMethods = new Set<PropertyKey>([
  'updateTransactionSafely', 'updateTransactionCategoriesBatch', 'updateTransactionCategory', 'updateTransaction',
  'getBudgetMonth', 'getBudgetAllocations', 'setBudgetAmount', 'listTransferPayees', 'importTransactions', 'createAccount',
  'ledgerDirectory', 'reviewLedgerAction', 'commitLedgerAction', 'balanceAt', 'reviewAccountRename', 'renameAccount', 'reviewAccountReopen', 'reopenAccount', 'listCategoryCatalog', 'commitCategoryCatalog',
]);

function assertUniqueBudgetRecords(records: readonly LocalBudgetRecord[]): void {
  if (new Set(records.map(budget => budget.cloudFileId)).size !== records.length) {
    throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Actual Budget returned an ambiguous local budget inventory.');
  }
}

export class BudgetContextManager {
  private adapter: ActualBudgetAdapter | null = null;
  private activeBudgetId: string | null = null;
  private activeBudgetKey: string | null = null;
  private activationRevision = 0;
  private localBudgets: LocalBudgetRecord[] = [];
  private contextQueue: Promise<void> = Promise.resolve();
  private initialized = false;
  private firstBudgetCreationPoisoned = false;
  private restoreInspectionOnly = false;
  private restoredAdmission:{identity:RestoredSdkAdmissionIdentity;assertCacheState:()=>Promise<void>;activateOrdinary:()=>void;attempted:boolean}|undefined;
  private explicitSelectionOnly:boolean;
  private initializationStarted = false;
  public readonly repository: BudgetRepository;

  public constructor(private readonly options: BudgetContextOptions) {
    this.explicitSelectionOnly=options.explicitSelectionOnly===true;
    this.repository = new Proxy({} as BudgetRepository, {
      get: (_target, property) => {
        if (property === 'isConfigured') return Boolean(this.adapter && this.activeBudgetId && this.adapter.isConfigured);
        const adapter = this.adapter;
        if (!adapter || !this.activeBudgetId) {
          if (optionalRepositoryMethods.has(property)) return undefined;
          return () => Promise.reject(new BudgetRepositoryError('NOT_CONFIGURED', 'Select a local Actual Budget before requesting financial data.'));
        }
        const value = Reflect.get(adapter, property, adapter) as unknown;
        return typeof value === 'function' ? value.bind(adapter) : value;
      },
    });
  }

  private createAdapter(budgetId?: string, cacheDirectory = this.options.cacheDirectory): ActualBudgetAdapter {
    if (this.options.createAdapter) return this.options.createAdapter(budgetId, cacheDirectory);
    return new ActualBudgetAdapter({
      serverURL: this.options.serverURL,
      dataDir: cacheDirectory,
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
    if(this.restoreInspectionOnly)throw new BudgetRepositoryError('UPSTREAM_FAILURE','Restore inventory inspection cannot activate a budget.');
    if (this.initialized) return;
    this.initializationStarted = true;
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
    if (!await this.firstBudgetCreationPending()) this.adapter = this.createAdapter();
    this.initialized = true;
  }

  public async firstBudgetCreationPending(): Promise<boolean> {
    return this.firstBudgetCreationPoisoned || await firstBudgetIntentState(this.options.stateDirectory) === 'pending';
  }

  public additionalBudget(input: FirstBudgetInput, reviewed?: string) {
    return this.enqueueContextAction(async () => {
      const current = this.adapter;
      const { stateDirectory, cacheDirectory } = this.options;
      const parsed = FirstBudgetInputSchema.parse(input);
      if (!current || !this.hasActiveBudget || this.explicitSelectionOnly || this.restoreInspectionOnly ||
          this.options.initialBudgetId || this.options.serverURL !== 'http://127.0.0.1:5006' || !this.options.password ||
          await this.firstBudgetCreationPending() || await completedExistingBudgetIdentity(stateDirectory)) throw new Error();
      const inventory = await current.additionalInventory();
      if (!inventory.some(row => row.fileId === this.activeBudgetId) || inventory.length >= 998 ||
          inventory.some(row => row.name.trim().toLowerCase() === parsed.name.toLowerCase())) throw new Error();
      const snapshot = JSON.stringify([parsed, this.activeBudgetKey, this.activationRevision, inventory]);
      if (reviewed === undefined) return { snapshot };
      if (reviewed !== snapshot) throw new Error();
      const stage = await mkdtemp(join(cacheDirectory, '.additional-'));
      this.adapter = null;
      this.activeBudgetId = null;
      this.activeBudgetKey = null;
      this.activationRevision++;
      try {
        await current.close();
        const creator = this.createAdapter(undefined, stage);
        const identity = await creator.createAdditional(parsed, inventory).finally(() => creator.closeWithoutBudgetSync());
        const key = opaqueBudgetKey(identity.cloudFileId);
        await installAdditionalPartition(stateDirectory, key);
        const selected = this.createAdapter(identity.syncId);
        try {
          await selected.verifyAdditional(identity);
          const local = [...await selected.listLocalBudgets()];
          assertUniqueBudgetRecords(local);
          if (!local.some(item => item.cloudFileId === identity.cloudFileId && item.syncId === identity.syncId && item.name === parsed.name)) throw new Error();
          await rm(stage, { recursive: true, force: true });
          this.localBudgets = local;
          this.activeBudgetId = identity.cloudFileId;
          this.activeBudgetKey = key;
          this.adapter = selected;
          return { snapshot, key };
        } catch (error) {
          await selected.closeWithoutBudgetSync();
          throw error;
        }
      } catch (error) {
        // Never start another SDK singleton after an uncertain shutdown.
        this.firstBudgetCreationPoisoned = true;
        throw error;
      }
    });
  }

  public initialRecovery(reviewed?: string) {
    return this.enqueueContextAction(async () => {
      if (!this.initialized) await this.initialize();
      const { stateDirectory, legacyStateDirectory, cacheDirectory } = this.options;
      if (this.firstBudgetCreationPoisoned || this.adapter || this.hasActiveBudget || this.activationRevision ||
          this.explicitSelectionOnly || this.restoreInspectionOnly || this.options.initialBudgetId ||
          this.options.serverURL !== 'http://127.0.0.1:5006' || !this.options.password) throw new Error();
      const pending = await recoverableIntent(stateDirectory, legacyStateDirectory);
      const review = { name: pending.identity.name, snapshot: JSON.stringify(pending) };
      if (reviewed !== undefined) {
        if (reviewed !== review.snapshot) throw new Error();
        try {
          await recoverInitialBudget(pending, stateDirectory, legacyStateDirectory, cacheDirectory, (id, dir) => this.createAdapter(id, dir));
        } catch (error) { this.firstBudgetCreationPoisoned = true; throw error; }
      }
      return review;
    });
  }

  private async firstBudgetProbe(): Promise<ActualBudgetAdapter> {
    if (!this.initialized) await this.initialize();
    const status = await firstBudgetIntentState(this.options.stateDirectory);
    if (this.firstBudgetCreationPoisoned || status === 'pending') throw new BudgetRepositoryError('BUDGET_CREATION_PENDING', 'An earlier budget creation requires verification.');
    if (status === 'completed' || this.hasActiveBudget || this.activationRevision > 0) throw new BudgetRepositoryError('BUDGET_CREATION_NOT_EMPTY', 'The first budget already exists.');
    if (this.options.initialBudgetId || this.options.serverURL !== 'http://127.0.0.1:5006' || !this.options.password) {
      throw new BudgetRepositoryError('BUDGET_CREATION_UNAVAILABLE', 'First budget creation requires the configured local server and no selected budget.');
    }
    await assertFirstBudgetDirectoriesEmpty(this.options.stateDirectory, this.options.cacheDirectory, this.options.legacyStateDirectory);
    const probe = this.adapter ?? this.createAdapter();
    this.adapter = probe;
    await probe.inspectFirstBudgetInventory();
    return probe;
  }

  public inspectFirstBudgetCreation(): Promise<void> {
    return this.enqueueContextAction(async () => { await this.firstBudgetProbe(); });
  }

  public createFirstBudget(input: FirstBudgetInput): Promise<LocalBudgetOption> {
    return this.enqueueContextAction(async () => {
      const parsed = FirstBudgetInputSchema.safeParse(input);
      if (!parsed.success) throw new BudgetRepositoryError('INVALID_INPUT', 'Invalid first budget details.');
      const probe = await this.firstBudgetProbe();
      // No other handler can select the SDK session during exclusive admission.
      this.adapter = null;
      const verified = await createVerifiedFirstBudget(probe, parsed.data, {
        ...this.options,
        createAdapter: (id, directory) => this.createAdapter(id, directory),
        budgetKey: opaqueBudgetKey,
      }).catch((error: unknown) => {
        // Even a double failure writing the marker and unloading the SDK must
        // never allow another SDK singleton in this process.
        this.firstBudgetCreationPoisoned = true;
        throw error;
      });
      this.adapter = verified.adapter;
      this.activeBudgetId = verified.identity.cloudFileId;
      this.activeBudgetKey = verified.key;
      this.activationRevision += 1;
      this.localBudgets = [{ cloudFileId: verified.identity.cloudFileId, syncId: verified.identity.syncId, name: verified.identity.name }];
      return { key: verified.key, name: verified.identity.name, active: true };
    });
  }

  private async existingBudgetProbe(): Promise<{ readonly probe: ActualBudgetAdapter; readonly candidates: readonly ExistingBudgetCandidate[] }> {
    if (!this.initialized) await this.initialize();
    const status = await firstBudgetIntentState(this.options.stateDirectory);
    if (this.firstBudgetCreationPoisoned || status === 'pending') throw new BudgetRepositoryError('BUDGET_CREATION_PENDING', 'An earlier budget initialization requires verification.');
    if (status === 'completed' || this.hasActiveBudget || this.activationRevision > 0) throw new BudgetRepositoryError('BUDGET_CREATION_NOT_EMPTY', 'A budget is already initialized.');
    if (this.options.initialBudgetId || this.options.serverURL !== 'http://127.0.0.1:5006' || !this.options.password) {
      throw new BudgetRepositoryError('BUDGET_CREATION_UNAVAILABLE', 'Existing budget connection requires the configured local server and no selected budget.');
    }
    await assertFirstBudgetDirectoriesEmpty(this.options.stateDirectory, this.options.cacheDirectory, this.options.legacyStateDirectory);
    const probe = this.adapter ?? this.createAdapter();
    this.adapter = probe;
    const candidates = await probe.inspectExistingBudgetCandidates();
    return { probe, candidates };
  }

  public inspectExistingBudgetConnections(): Promise<readonly { readonly key: string; readonly name: string; readonly encrypted: boolean }[]> {
    return this.enqueueContextAction(async () => {
      const { candidates } = await this.existingBudgetProbe();
      return candidates.map(item => ({ key: opaqueBudgetKey(item.cloudFileId), name: item.name, encrypted: item.encrypted }));
    });
  }

  public inspectExistingBudgetConnection(key: string): Promise<ExistingBudgetIdentity> {
    return this.enqueueContextAction(async () => {
      const { candidates } = await this.existingBudgetProbe();
      return this.selectExistingBudgetCandidate(candidates, key);
    });
  }

  private selectExistingBudgetCandidate(candidates: readonly ExistingBudgetCandidate[], key: string): ExistingBudgetIdentity {
    const matches = candidates.filter(item => opaqueBudgetKey(item.cloudFileId) === key);
    const selected = matches[0];
    if (matches.length !== 1 || !selected || selected.encrypted || candidates.filter(item => item.name === selected.name).length !== 1) throw new BudgetRepositoryError('INVALID_INPUT', 'The existing budget is not available for connection.');
    return { cloudFileId: selected.cloudFileId, syncId: selected.syncId, name: selected.name };
  }

  public connectExistingBudget(key: string, expected: ExistingBudgetIdentity): Promise<LocalBudgetOption> {
    return this.enqueueContextAction(async () => {
      const { probe, candidates } = await this.existingBudgetProbe();
      const identity = this.selectExistingBudgetCandidate(candidates, key);
      if (identity.cloudFileId !== expected.cloudFileId || identity.syncId !== expected.syncId || identity.name !== expected.name) {
        throw new BudgetRepositoryError('INVALID_INPUT', 'The reviewed budget identity changed.');
      }
      this.adapter = null;
      const connected = await connectVerifiedExistingBudget(probe, identity, {
        ...this.options, createAdapter: (id, directory) => this.createAdapter(id, directory),
      }).catch((error: unknown) => {
        this.firstBudgetCreationPoisoned = true;
        throw error;
      });
      this.adapter = connected.adapter;
      this.activeBudgetId = identity.cloudFileId;
      this.activeBudgetKey = connected.key;
      this.activationRevision += 1;
      this.localBudgets = [identity];
      return { key: connected.key, name: identity.name, active: true };
    });
  }

  /** A dedicated, one-use inspection instance, never an activating manager.
   * No production restore caller exists: actual activation must later receive
   * a verified installed-disk capability and a pristine separate SDK cache.
   * Return only opaque keys and a proposed selection, not names or sync IDs. */
  public inspectRestoredBudgetSelection(previousKey:string):Promise<{
    readonly inventoryKeys:readonly string[];
    readonly selection:{readonly kind:'require-previous';readonly key:string}|{readonly kind:'selection-required'};
  }> {
    return this.enqueueContextAction(async()=>{
      const unavailable=()=>new BudgetRepositoryError('UPSTREAM_FAILURE','Restored budget selection could not be verified.');
      if(process.platform!=='linux'||typeof process.getuid!=='function'||typeof process.getgid!=='function'||
        this.initializationStarted||this.initialized||this.restoreInspectionOnly||this.adapter||this.activationRevision!==0||
        !/^[a-f0-9]{64}$/u.test(previousKey))throw unavailable();
      this.restoreInspectionOnly=true;
      const cache=resolve(this.options.cacheDirectory),state=resolve(this.options.stateDirectory),legacy=resolve(this.options.legacyStateDirectory);
      const includes=(a:string,b:string)=>{const path=relative(a,b);return path===''||(!isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep));};
      if([state,legacy].some(path=>includes(cache,path)||includes(path,cache))||
        await realpath(cache)!==cache||await realpath(state)!==state||await realpath(legacy)!==legacy||
        await this.firstBudgetCreationPending())throw unavailable();
      if(!this.options.password||this.options.serverURL!=='http://127.0.0.1:5006')throw unavailable();
      const ids=await inspectRestoreServerFileIds({serverURL:this.options.serverURL,dataDir:cache,password:this.options.password},createActualApiContract());
      if(await this.firstBudgetCreationPending())throw unavailable();
      const inventoryKeys=Object.freeze(ids.map(opaqueBudgetKey).sort());
      if(new Set(inventoryKeys).size!==inventoryKeys.length)throw unavailable();
      return Object.freeze({inventoryKeys,selection:inventoryKeys.includes(previousKey)?
        Object.freeze({kind:'require-previous' as const,key:previousKey}):Object.freeze({kind:'selection-required' as const})});
    });
  }

  /** Fenced restored SDK startup; ordinary initialization remains unavailable. */
  public prepareRestoredSdkStartup(permit:unknown):Promise<{readonly status:'configured'|'budget_selection_required';readonly contextKey:string|null;readonly inventoryDigest:string;readonly inventoryKeys:readonly string[];readonly cacheLocalId:string|null;readonly assertCacheState:()=>Promise<void>}>{
    return this.enqueueContextAction(async()=>{
      if(this.initializationStarted||this.initialized||this.restoreInspectionOnly||this.adapter||this.activationRevision!==0)throw Error('Restored SDK startup unavailable.');
      this.restoreInspectionOnly=true;
      if(await this.firstBudgetCreationPending())throw Error('Restored SDK startup unavailable.');
      const prepared=await prepareRestoredSdkContext(this.options,permit);
      try{
        if(await this.firstBudgetCreationPending())throw Error('Restored SDK startup unavailable.');
        if(prepared.selected){
          const selectedKey=opaqueBudgetKey(prepared.selected.fileId);
          await assertExistingRestoredBudgetPartition(this.options.stateDirectory,selectedKey);
          if(!prepared.adapter)throw Error('Restored SDK startup unavailable.');
          this.adapter=prepared.adapter;this.activeBudgetId=prepared.selected.fileId;this.activeBudgetKey=selectedKey;this.activationRevision++;
        }
        this.localBudgets=prepared.rows.map(row=>({cloudFileId:row.fileId,syncId:row.groupId,name:row.name})).sort((a,b)=>opaqueBudgetKey(a.cloudFileId).localeCompare(opaqueBudgetKey(b.cloudFileId)));
        const identity:RestoredSdkAdmissionIdentity=Object.freeze({...prepared.startupIdentity,status:this.hasActiveBudget?'configured':'budget_selection_required',contextKey:this.getActiveBudgetKey(),inventoryDigest:prepared.inventoryDigest,cacheLocalId:prepared.cacheLocalId});
        this.restoredAdmission={identity,assertCacheState:prepared.assertCacheState,activateOrdinary:prepared.activateOrdinary,attempted:false};
        return Object.freeze({status:identity.status,contextKey:identity.contextKey,inventoryDigest:identity.inventoryDigest,inventoryKeys:Object.freeze(this.localBudgets.map(row=>opaqueBudgetKey(row.cloudFileId))),cacheLocalId:identity.cacheLocalId,assertCacheState:prepared.assertCacheState});
      }catch(error){await prepared.adapter?.closeWithoutBudgetSync();throw error;}
    });
  }

  /** Separate final retirement-bound child admission. A new boot cannot
   * become operational merely because its cache or inventory looks valid. */
  public admitRestoredSdkContext(permit:unknown):Promise<void>{
    return this.enqueueContextAction(async()=>{
      const restored=this.restoredAdmission;
      if(!restored||restored.attempted||!this.restoreInspectionOnly||this.initialized||this.initializationStarted||this.getActiveBudgetKey()!==restored.identity.contextKey||
        this.hasActiveBudget!==(restored.identity.status==='configured'))throw Error('Restored SDK admission unavailable.');
      restored.attempted=true;
      await assertRestoredSdkAdmissionAuthority(permit,restored.identity);
      if(await this.firstBudgetCreationPending())throw Error('Restored SDK admission unavailable.');
      await restored.assertCacheState();
      restored.activateOrdinary();this.explicitSelectionOnly=true;this.initialized=true;this.initializationStarted=true;this.restoreInspectionOnly=false;this.restoredAdmission=undefined;
    });
  }

  public refreshBudgets(): Promise<readonly LocalBudgetOption[]> {
    return this.enqueueContextAction(async () => {
    if (!this.initialized) await this.initialize();
    if (await this.firstBudgetCreationPending()) {
      // Rechecking a pending creation is deliberately status-only. Never
      // expose or activate a partially created ledger or stale context.
      await this.adapter?.closeWithoutBudgetSync().catch(() => undefined);
      this.adapter = null;
      this.activeBudgetId = null;
      this.activeBudgetKey = null;
      this.localBudgets = [];
      return [];
    }
    const attached = await this.assertAttachedCache();
    if (this.hasActiveBudget && this.adapter) {
      const refreshed = [...await this.adapter.listLocalBudgets(this.explicitSelectionOnly)];
      assertUniqueBudgetRecords(refreshed);
      await this.assertAttachedLocalInventory(refreshed, attached);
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
    const available = [...await probe.listLocalBudgets(this.explicitSelectionOnly)];
    assertUniqueBudgetRecords(available);
    await this.assertAttachedLocalInventory(available, attached);
    if (attached && (await probe.verifyExistingLocalCandidate(available[0]!)).localId !== attached.localId) {
      throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'The previously verified local cache identity changed.');
    }
    this.localBudgets = available;
    // Both verified attachment and restored cache policies require explicit selection.
    if (attached || this.explicitSelectionOnly) return this.listBudgets();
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
  private async assertAttachedCache(): Promise<AttachedBudgetIdentity | null> {
    const attached = await completedExistingBudgetIdentity(this.options.stateDirectory);
    if (attached) await assertVerifiedLocalCache(this.options.cacheDirectory, attached.localId);
    return attached;
  }
  private async assertAttachedLocalInventory(available: readonly LocalBudgetRecord[], attached: AttachedBudgetIdentity | null): Promise<void> {
    if (!attached) return;
    const local = available[0];
    if (available.length !== 1 || !local || local.cloudFileId !== attached.cloudFileId || local.syncId !== attached.syncId) {
      throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'The previously verified budget is not uniquely available locally.');
    }
    await assertAttachedBudgetStatePartition(this.options.stateDirectory, opaqueBudgetKey(attached.cloudFileId));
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
      if(this.restoreInspectionOnly)throw new BudgetRepositoryError('UPSTREAM_FAILURE','Restored context remains fenced.');
      if (await this.firstBudgetCreationPending()) throw new BudgetRepositoryError('BUDGET_CREATION_PENDING', 'An earlier budget creation requires verification.');
      const matching = this.listBudgets().filter((budget) => budget.key === key);
      if (matching.length !== 1) throw new BudgetRepositoryError('INVALID_INPUT', 'The selected local budget is not available.');
      const selected = this.findBudgetByKey(key);
      if (selected.cloudFileId === this.activeBudgetId) return matching[0]!;
      const previousId = this.activeBudgetId;
      const previousAdapter = this.adapter;
      const attached = await this.assertAttachedCache();
      let attachedLocalId: string | undefined;
      if (attached) {
        if (!previousAdapter) throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'The attached budget must be reopened from its verified cache.');
        const fresh = await previousAdapter.listLocalBudgets();
        await this.assertAttachedLocalInventory(fresh, attached);
        if (fresh[0]?.name !== selected.name) throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'The attached local budget name changed. Refresh the selection.');
        attachedLocalId = (await previousAdapter.verifyExistingLocalCandidate(selected)).localId;
        if (attachedLocalId !== attached.localId) throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Verified local cache identity changed.');
      }
      try {
        if (previousAdapter) {
          if (attached) {
            try { await previousAdapter.closeWithoutBudgetSync(); }
            catch (error) { this.firstBudgetCreationPoisoned = true; throw error; }
          } else await previousAdapter.close();
        }
        this.adapter = null;
        await this.activate(selected, attachedLocalId);
        return this.listBudgets().find((budget) => budget.key === key)!;
      } catch (error) {
        if (this.firstBudgetCreationPoisoned) {
          this.adapter = null;
          this.activeBudgetId = null;
          this.activeBudgetKey = null;
          throw error;
        }
        if (this.adapter) await this.adapter.close().catch(() => undefined);
        this.adapter = null;
        if (previousId) {
          try { await this.activate(this.findBudgetByActualId(previousId)); }
          catch { this.adapter = null; this.activeBudgetId = null; this.activeBudgetKey = null;  }
        } else {
          const probe = this.createAdapter();
          try { await probe.listLocalBudgets(this.explicitSelectionOnly); this.adapter = probe; }
          catch { await probe.close().catch(() => undefined); }
        }
        throw error;
      }
    });
  }

  public async close(): Promise<void> {
    await this.contextQueue;
    if (this.adapter) {
      if (this.restoreInspectionOnly||await this.firstBudgetCreationPending()) await this.adapter.closeWithoutBudgetSync();
      else await this.adapter.close();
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
  private async activate(budget: LocalBudgetRecord, attachedLocalId?: string): Promise<void> {
    const key = opaqueBudgetKey(budget.cloudFileId);
    const attached = await completedExistingBudgetIdentity(this.options.stateDirectory);
    const candidate = this.createAdapter(budget.syncId);
    try {
      if (attached) {
        if (attached.cloudFileId !== budget.cloudFileId || attached.syncId !== budget.syncId) throw new Error('Attached local budget identity changed.');
        if (!attachedLocalId || attachedLocalId !== attached.localId) throw new Error('Attached local cache identity not verified.');
        const proof = await candidate.verifyExistingBudgetReadback({ ...budget, localId: attachedLocalId, currency: attached.currency });
        if (!attachedLocalId || proof.localId !== attachedLocalId || proof.localId !== attached.localId ||
            proof.currency !== attached.currency) throw new Error('Attached local budget cache or currency identity changed.');
        await assertAttachedBudgetStatePartition(this.options.stateDirectory, key);
      } else {
        const setup = await candidate.getSetupInfo();
        if (!setup.budgetNameAvailable || !setup.activeBudgetName || setup.activeBudgetName !== budget.name.trim().slice(0, 120)) {
          throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Actual Budget did not confirm the requested local budget.');
        }
        await ensureBudgetStatePartition(this.options.stateDirectory, this.options.legacyStateDirectory, key);
      }
      this.adapter = candidate;
      // A successful selection of a different budget revokes earlier reviews, even after returning.
      if (this.activeBudgetId !== budget.cloudFileId) this.activationRevision += 1;
      this.activeBudgetId = budget.cloudFileId;
      this.activeBudgetKey = key;
    } catch (error) {
      if (attached) {
        try { await candidate.closeWithoutBudgetSync(); }
        catch { this.firstBudgetCreationPoisoned = true; }
      } else await candidate.close().catch(() => undefined);
      throw error;
    }
  }
}
