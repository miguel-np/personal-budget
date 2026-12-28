import type { LedgerAction } from '@personal-budget/finance-core';
import { balanceAt, directory, prepareAction } from './management.js';
import {listBudgetInventory} from './budget-inventory.js';
import { readReopenReview, writeAccountReopen } from './account-reopen.js';
import type { AccountReopenReceipt, AccountReopenReview } from '@personal-budget/finance-core';
import { readAccountRenameReview, writeAccountRename } from './account-rename.js';
import type { AccountRenameInput, AccountRenameReceipt, AccountRenameReview } from '@personal-budget/finance-core';
import { readCategoryCatalog, writeCategoryCatalog } from './category-catalog.js';
import type { BudgetCatalogSnapshot, CategoryCatalogMutation } from '@personal-budget/finance-core';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { AccountCreationInput, AccountCreationResult, BudgetAccount, BudgetAllocation, BudgetCategory, BudgetMonthRecord, BudgetRepository, BudgetTransaction, ImportRecord, ImportResult, TransactionCategoryBatchChange, TransactionCategoryBatchResult, TransactionStructureUpdate, TransactionUpdate, TransactionWriteResult } from '@personal-budget/finance-core';
import { BudgetRepositoryError, isIsoDate, validatePeriod } from '@personal-budget/finance-core';
import { z } from 'zod';
import type { ActualAdapterConfig, ActualApiContract, ActualServerVersionRecord, ActualSyncedPreferencesRecord } from './actual-api-contract.js';
import { readActualAccountInventory } from './account-inventory.js';
import { mapActualCategory } from './actual-api-contract.js';
import { applyImportedUpdates, planImportedRecords, transactionMatchesUpdate } from './import-reconciliation.js';

import { ActualAdapterError } from './actual-adapter-error.js';
import { assertAccountCreationSupported, createVerifiedAccount } from './account-creation.js';
import { readVerifiedRestoreInventory } from './restore-server-inventory.js';
import type { ActualRemoteBudgetRecord } from './actual-api-contract.js';
import { createAdditionalBudget, verifyAdditionalBudget, inspectFirstDownload, assertEmptyBudgetInventory, createBudgetWithSdk, FirstBudgetInputSchema, verifyDownloadedBudget, type FirstBudgetInput, type FirstBudgetIdentity } from './first-budget-creation.js';

import { assertExistingBudgetSession, downloadExistingBudget, inspectExistingBudgets, listLocalBudgetRecords, openVerifiedLocalBudget, verifyExistingLocalCandidate, type ExistingBudgetIdentity, type ExistingBudgetCandidate, type ExistingBudgetDownload, type ExistingBudgetLocalIdentity } from './existing-budget-download.js';

export { ActualAdapterError } from './actual-adapter-error.js';

const IdentifierSchema = z.string().trim().min(1).max(128);
const TransactionUpdateSchema = z.object({
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date').optional(),
  amount: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer').refine((value) => value !== 0, 'amount cannot be zero').optional(),
  imported_payee: z.string().max(500).transform((value) => value.trim()).optional(),
  category: IdentifierSchema.nullable().optional(),
  notes: z.string().max(2_000).optional(),
  cleared: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one supported transaction field is required');

const TransactionStructureUpdateSchema = z.object({
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date').optional(),
  amount: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer').refine((value) => value !== 0, 'amount cannot be zero').optional(),
  imported_payee: z.string().max(500).transform((value) => value.trim()).optional(),
  category: IdentifierSchema.nullable().optional(),
  notes: z.string().max(2_000).optional(),
  cleared: z.boolean().optional(),
  is_parent: z.boolean().optional(),
  subtransactions: z.array(z.object({
    id: IdentifierSchema,
    account: IdentifierSchema,
    date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date'),
    amount: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer'),
    parent_id: IdentifierSchema.nullable().optional(),
    is_child: z.boolean().optional(),
    is_parent: z.boolean().optional(),
    category: IdentifierSchema.nullable().optional(),
    notes: z.string().max(2_000).optional(),
  }).passthrough()).min(1).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one supported transaction field is required');


const CategoryBatchSchema = z.array(z.object({
  transactionId: IdentifierSchema,
  categoryId: IdentifierSchema,
  accountId: IdentifierSchema,
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date'),
  expectedCategoryId: IdentifierSchema.nullable(),
}).strict()).min(1).max(200).superRefine((changes, context) => {
  const seen = new Set<string>();
  for (const [index, change] of changes.entries()) {
    if (seen.has(change.transactionId)) context.addIssue({ code: 'custom', path: [index, 'transactionId'], message: 'Transaction ids must be unique within a batch.' });
    seen.add(change.transactionId);
  }
});
const ImportRecordSchema = z.object({
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date'),
  amount: z.number().int().safe(),
  payee_name: z.string().trim().max(500).optional(),
  imported_payee: z.string().trim().max(500).optional(),
  category: IdentifierSchema.optional(),
  notes: z.string().max(2_000).optional(),
  imported_id: z.string().trim().max(500).optional(),
  cleared: z.boolean().optional(),
}).strict();

function omitUndefinedImportFields(
  record: z.infer<typeof ImportRecordSchema>,
): ImportRecord {
  return {
    date: record.date,
    amount: record.amount,
    ...(record.payee_name === undefined ? {} : { payee_name: record.payee_name }),
    ...(record.imported_payee === undefined ? {} : { imported_payee: record.imported_payee }),
    ...(record.category === undefined ? {} : { category: record.category }),
    ...(record.notes === undefined ? {} : { notes: record.notes }),
    ...(record.imported_id === undefined ? {} : { imported_id: record.imported_id }),
    ...(record.cleared === undefined ? {} : { cleared: record.cleared }),
  };
}


export class ActualBudgetAdapter implements BudgetRepository {
  private lastSuccessfulSyncAt: string | null = null;
  private readonly dataDir: string;
  private operationQueue: Promise<void> = Promise.resolve();
  private initialized = false;
  private closing = false;
  private closed = false;

  public constructor(private readonly config: ActualAdapterConfig, private readonly api: ActualApiContract) {
    this.dataDir = resolve(config.dataDir);
  }

  public get isConfigured(): boolean {
    return Boolean(this.config.serverURL && this.config.budgetId?.trim());
  }

  /** Read-only metadata for setup; provider identifiers never cross this boundary. */
  public async listLocalBudgets(verifiedRemote = false): Promise<readonly { readonly cloudFileId: string; readonly syncId: string; readonly name: string }[]> {
    return this.enqueueSession(() => verifiedRemote ? listBudgetInventory(this.api, true) : listLocalBudgetRecords(this.api), verifiedRemote);
  }

  public async inspectExistingBudgetCandidates(): Promise<readonly ExistingBudgetCandidate[]> {
    return this.existingBudgetOperation(() => inspectExistingBudgets(this.api));
  }
  public async downloadExistingBudget(identity: ExistingBudgetIdentity): Promise<ExistingBudgetDownload> {
    return this.existingBudgetOperation(() => downloadExistingBudget(this.api, this.dataDir, identity));
  }
  public async verifyExistingLocalCandidate(identity: ExistingBudgetIdentity): Promise<ExistingBudgetLocalIdentity> {
    return this.existingBudgetOperation(() => verifyExistingLocalCandidate(this.api, this.dataDir, identity));
  }
  public async verifyExistingBudgetReadback(identity: ExistingBudgetDownload): Promise<ExistingBudgetDownload> {
    return this.existingBudgetOperation(() => openVerifiedLocalBudget(this.api, this.dataDir, identity), identity.syncId);
  }
  private existingBudgetOperation<T>(operation: () => Promise<T>, syncId?: string): Promise<T> {
    assertExistingBudgetSession(this.config, this.api, syncId);
    return this.enqueueSession(operation, true, syncId !== undefined);
  }
  public additionalInventory() {
    return this.enqueue(async () => {
      const remote = await readVerifiedRestoreInventory(this.api);
      const local = (await this.api.getBudgets!()).filter(row => row.state !== 'remote');
      if (!local.length || local.some(row => !row.id || !remote.some(item => item.fileId === row.cloudFileId &&
          item.groupId === row.groupId && item.name === row.name && !item.encryptKeyId)) ||
          new Set(local.map(row => row.groupId)).size !== local.length) throw new Error();
      return remote;
    });
  }

  public createAdditional(input: FirstBudgetInput, previous: readonly ActualRemoteBudgetRecord[]) {
    this.assertUnselectedForCreation();
    return this.enqueueSession(() => createAdditionalBudget(this.api, FirstBudgetInputSchema.parse(input), previous), true);
  }

  public verifyAdditional(expected: FirstBudgetIdentity) {
    if (this.config.budgetId !== expected.syncId) throw new Error();
    return this.enqueueSession(async () => {
      const remote = await readVerifiedRestoreInventory(this.api);
      if (!remote.some(row => row.fileId === expected.cloudFileId && row.groupId === expected.syncId &&
          row.name === expected.name && !row.encryptKeyId) || (await this.api.getBudgets!()).some(row =>
          row.state !== 'remote' && (row.cloudFileId === expected.cloudFileId || row.groupId === expected.syncId))) throw new Error();
      await this.api.downloadBudget(expected.syncId);
      await verifyAdditionalBudget(this.api, expected);
    }, true, true);
  }

  public async inspectFirstBudgetInventory(): Promise<void> {
    this.assertUnselectedForCreation();
    return this.enqueueSession(() => assertEmptyBudgetInventory(this.api), true);
  }
  public async createFirstBudget(input: FirstBudgetInput): Promise<FirstBudgetIdentity> {
    this.assertUnselectedForCreation();
    const parsed = FirstBudgetInputSchema.safeParse(input);
    if (!parsed.success) throw new ActualAdapterError('INVALID_INPUT', 'Invalid first budget details.');
    return this.enqueueSession(() => createBudgetWithSdk(this.api, parsed.data), true);
  }
  public inspectFirstDownload(expected: Omit<FirstBudgetIdentity, 'categorySignature'>, localId?: string) {
    if (expected.syncId !== this.config.budgetId) throw new Error();
    return this.enqueueSession(async () => {
      if (localId) await this.api.loadBudget!(localId);
      return inspectFirstDownload(this.api, expected);
    }, true, Boolean(localId));
  }
  public async verifyFirstBudgetDownload(expected: FirstBudgetIdentity): Promise<void> {
    if (this.config.budgetId !== expected.syncId) throw new ActualAdapterError('BUDGET_CREATION_UNCERTAIN', 'Downloaded budget identity differs.');
    return this.enqueueSession(() => verifyDownloadedBudget(this.api, expected), true);
  }
  private assertUnselectedForCreation(): void {
    if (this.config.budgetId || this.config.serverURL !== 'http://127.0.0.1:5006' || !this.config.password || !this.api.shutdownWithoutBudgetSync) {
      throw new ActualAdapterError('BUDGET_CREATION_UNAVAILABLE', 'First budget creation requires the configured local server and no selected budget.');
    }
  }

  public async getSetupInfo(): Promise<{
    readonly activeBudgetName: string | null;
    readonly budgetNameAvailable: boolean;
    readonly actualDefaultCurrencyCode: string | null;
    readonly serverVersion: string | null;
    readonly lastSuccessfulSyncAt: string | null;
  }> {
    return this.enqueue(async () => {
      const [budgetsResult, preferencesResult, versionResult] = await Promise.allSettled([
        this.api.getBudgets ? this.api.getBudgets() : Promise.resolve([]),
        this.api.getPreferences ? this.api.getPreferences() : Promise.resolve({} as ActualSyncedPreferencesRecord),
        this.api.getServerVersion ? this.api.getServerVersion() : Promise.resolve({} as ActualServerVersionRecord),
      ]);
      const budgets = budgetsResult.status === 'fulfilled' ? budgetsResult.value : [];
      const matchingBudgets = budgets.filter((budget) =>
        budget.state !== 'remote' && budget.groupId === this.config.budgetId,
      );
      const activeBudgetName = matchingBudgets.length === 1
        ? matchingBudgets[0]?.name.trim().slice(0, 120) || null
        : null;
      const defaultCurrency = preferencesResult.status === 'fulfilled'
        ? preferencesResult.value.defaultCurrencyCode?.trim().toUpperCase()
        : undefined;
      const serverVersion = versionResult.status === 'fulfilled' && !versionResult.value.error
        ? versionResult.value.version?.trim().slice(0, 64) || null
        : null;
      return {
        activeBudgetName,
        budgetNameAvailable: this.api.getBudgets !== undefined && budgetsResult.status === 'fulfilled',
        actualDefaultCurrencyCode: defaultCurrency && /^[A-Z]{3}$/.test(defaultCurrency) ? defaultCurrency : null,
        serverVersion,
        lastSuccessfulSyncAt: this.lastSuccessfulSyncAt,
      };
    });
  }

  public async listAccounts(): Promise<readonly BudgetAccount[]> {
    return this.enqueue(() => readActualAccountInventory(this.api));
  }

  /** Creates a new ledger account, and only dates its own verified starting-balance transaction. */
  public async createAccount(input: AccountCreationInput): Promise<AccountCreationResult> {
    const today = assertAccountCreationSupported(this.api, input);
    return this.enqueue(() => createVerifiedAccount(this.api, input, today, () => this.sync()));
  }


  public reviewAccountRename(input: AccountRenameInput): Promise<AccountRenameReview> {
    return this.enqueue(() => readAccountRenameReview(this.api, input));
  }

  public renameAccount(input: AccountRenameInput, reviewed: string): Promise<AccountRenameReceipt> {
    return this.enqueue(() => writeAccountRename(this.api, input, reviewed, () => this.sync()));
  }

  public reviewAccountReopen(accountId: string): Promise<AccountReopenReview> {
    return this.enqueue(() => readReopenReview(this.api, accountId));
  }

  public reopenAccount(accountId: string, reviewed: string): Promise<AccountReopenReceipt> {
    return this.enqueue(() => writeAccountReopen(this.api, accountId, reviewed, () => this.sync()));
  }

  public ledgerDirectory() { return this.enqueue(() => directory(this.api)); }

  public balanceAt(account: string, date: string) {
    return this.enqueue(() => balanceAt(this.api, account, date));
  }

  public reviewLedgerAction(input: LedgerAction) {
    return this.enqueue(async () => {
      const { summary, snapshot, currency, affectedIds, relatedAccount } = await prepareAction(this.api, input);
      return { summary, snapshot, ...(affectedIds ? { affectedIds } : {}), ...(relatedAccount ? { relatedAccount } : {}), ...(currency ? { currency } : {}) };
    });
  }

  public commitLedgerAction(input: LedgerAction, snapshot: string) {
    return this.enqueue(async () => {
      const plan = await prepareAction(this.api, input);
      if (snapshot !== plan.snapshot) throw new ActualAdapterError('INVALID_INPUT', 'Han cambiado los datos. Vuelve a revisar la operación.');
      await plan.write();
      await this.sync();
      if (!await plan.verify()) throw new Error('Ledger change could not be verified.');
    });
  }

  public listCategoryCatalog(): Promise<BudgetCatalogSnapshot> {
    return this.enqueue(() => readCategoryCatalog(this.api));
  }

  public commitCategoryCatalog(input: CategoryCatalogMutation, reviewed: string): Promise<string> {
    return this.enqueue(() => writeCategoryCatalog(this.api, input, reviewed, () => this.sync()));
  }

  public async listCategories(): Promise<readonly BudgetCategory[]> {
    return this.enqueue(async () => (await this.api.getCategories()).map(mapActualCategory));
  }

  public async listTransferPayees(): Promise<readonly { readonly name: string; readonly accountId: string }[]> {
    if (!this.api.getPayees) {
      throw new ActualAdapterError('UPSTREAM_FAILURE', 'The configured Actual API client does not support transfer payee lookup.');
    }
    return this.enqueue(async () => (await this.api.getPayees!()).flatMap((payee) => {
      const name = payee.name.trim();
      const accountId = payee.transfer_acct?.trim();
      return name && accountId ? [{ name, accountId }] : [];
    }));
  }

  public async getBudgetMonth(month: string): Promise<BudgetMonthRecord> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new ActualAdapterError('INVALID_INPUT', 'Budget month must use YYYY-MM.');
    }
    if (!this.api.getBudgetMonth) {
      throw new ActualAdapterError('UPSTREAM_FAILURE', 'The configured Actual API client does not support budget queries.');
    }
    return this.enqueue(async () => this.api.getBudgetMonth!(month));
  }

  public async getBudgetAllocations(month: string): Promise<readonly BudgetAllocation[]> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new ActualAdapterError('INVALID_INPUT', 'Budget month must use YYYY-MM.');
    }
    if (!this.api.getBudgetAllocations) {
      throw new ActualAdapterError('UPSTREAM_FAILURE', 'The configured Actual API client does not support explicit budget allocation lookup.');
    }
    return this.enqueue(async () => this.api.getBudgetAllocations!(month));
  }

  public async setBudgetAmount(month: string, categoryId: string, amount: number): Promise<void> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new ActualAdapterError('INVALID_INPUT', 'Budget month must use YYYY-MM.');
    }
    const parsedCategoryId = IdentifierSchema.safeParse(categoryId);
    if (!parsedCategoryId.success || !Number.isSafeInteger(amount) || amount < 0) {
      throw new ActualAdapterError('INVALID_INPUT', 'Budget category or amount is invalid.');
    }
    if (!this.api.setBudgetAmount) {
      throw new ActualAdapterError('UPSTREAM_FAILURE', 'The configured Actual API client does not support budget updates.');
    }
    await this.enqueue(async () => {
      await this.api.setBudgetAmount!(month, parsedCategoryId.data, amount);
      await this.sync();
    });
  }

  /**
   * Updates one Actual transaction only after its new state is observable, then syncs and
   * verifies it again. This deliberately works around API versions where updateTransaction
   * can resolve before the underlying batch write (notably transfer/split-related updates).
   */
  public async updateTransactionSafely(
    transactionId: string,
    accountId: string,
    beforeDate: string,
    fields: TransactionStructureUpdate,
  ): Promise<TransactionWriteResult> {
    const parsedId = IdentifierSchema.safeParse(transactionId);
    const parsedAccount = IdentifierSchema.safeParse(accountId);
    const parsedDate = z.string().refine(isIsoDate).safeParse(beforeDate);
    const parsedFields = TransactionStructureUpdateSchema.safeParse(fields);
    if (!parsedId.success || !parsedAccount.success || !parsedDate.success || !parsedFields.success) {
      throw new ActualAdapterError('INVALID_INPUT', 'Transaction id, account, date, or update fields are invalid.');
    }
    if (!this.api.updateTransaction) {
      throw new ActualAdapterError('UPSTREAM_FAILURE', 'The configured Actual API client does not support transaction updates.');
    }
    return this.enqueue(async () => {
      const expected = parsedFields.data as TransactionStructureUpdate;
      const afterDate = expected.date ?? parsedDate.data;
      const startDate = parsedDate.data < afterDate ? parsedDate.data : afterDate;
      const endDate = parsedDate.data > afterDate ? parsedDate.data : afterDate;
      const waitUntilVisible = async (): Promise<boolean> => {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          try {
            const rows = await this.api.getTransactions(parsedAccount.data, startDate, endDate);
            const saved = rows.find((row) => row.id === parsedId.data);
            if (saved && transactionMatchesUpdate(saved, expected)) return true;
          } catch {
            // The local database may be between applying an update and exposing its read model.
          }
          await new Promise((resolveWait) => setTimeout(resolveWait, 50));
        }
        return false;
      };

      try {
        await this.api.updateTransaction!(parsedId.data, expected);
      } catch {
        return { persisted: false, verified: false };
      }
      // Do not sync while a detached update is still running; that can interrupt it.
      if (!await waitUntilVisible()) {
        try { await this.sync(); } catch { return { persisted: false, verified: false }; }
        if (!await waitUntilVisible()) return { persisted: false, verified: false };
      }
      try {
        await this.sync();
      } catch {
        return { persisted: false, verified: false };
      }
      const verified = await waitUntilVisible();
      return { persisted: verified, verified };
    });
  }

  public async updateTransaction(transactionId: string, fields: TransactionUpdate): Promise<void> {
    const parsedTransactionId = IdentifierSchema.safeParse(transactionId);
    const parsedFields = TransactionUpdateSchema.safeParse(fields);
    if (!parsedTransactionId.success || !parsedFields.success) {
      throw new ActualAdapterError('INVALID_INPUT', 'Transaction id or supported update fields are invalid.');
    }
    if (!this.api.updateTransaction) {
      throw new ActualAdapterError('UPSTREAM_FAILURE', 'The configured Actual API client does not support transaction updates.');
    }
    await this.enqueue(async () => {
      const update: TransactionUpdate = {
        ...(parsedFields.data.date === undefined ? {} : { date: parsedFields.data.date }),
        ...(parsedFields.data.amount === undefined ? {} : { amount: parsedFields.data.amount }),
        ...(parsedFields.data.imported_payee === undefined ? {} : { imported_payee: parsedFields.data.imported_payee }),
        ...(parsedFields.data.category === undefined ? {} : { category: parsedFields.data.category }),
        ...(parsedFields.data.notes === undefined ? {} : { notes: parsedFields.data.notes }),
        ...(parsedFields.data.cleared === undefined ? {} : { cleared: parsedFields.data.cleared }),
      };
      await this.api.updateTransaction!(parsedTransactionId.data, update);
      await this.sync();
    });
  }

  public async updateTransactionCategory(transactionId: string, categoryId: string): Promise<void> {
    const parsedTransactionId = IdentifierSchema.safeParse(transactionId);
    const parsedCategoryId = IdentifierSchema.safeParse(categoryId);
    if (!parsedTransactionId.success || !parsedCategoryId.success) {
      throw new ActualAdapterError('INVALID_INPUT', 'Transaction or category id is invalid.');
    }
    await this.updateTransaction(parsedTransactionId.data, { category: parsedCategoryId.data });
  }

  /**
   * The official client does not promise database-level atomicity. Validate the complete batch
   * before queueing any writes, perform the updates in one serialized session, then sync once.
   * Partial results are reported explicitly; no compensating write is claimed as an undo.
   */
  public async updateTransactionCategoriesBatch(changes: readonly TransactionCategoryBatchChange[]): Promise<TransactionCategoryBatchResult> {
    const parsed = CategoryBatchSchema.safeParse(changes);
    if (!parsed.success) throw new ActualAdapterError('INVALID_INPUT', 'Category batch is invalid, missing verification scope, or contains duplicate transaction ids.');
    if (!this.api.updateTransaction) {
      throw new ActualAdapterError('UPSTREAM_FAILURE', 'The configured Actual API client does not support transaction updates.');
    }
    return this.enqueue(async () => {
      const updatedTransactionIds: string[] = [];
      const waitForCategory = async (change: z.infer<typeof CategoryBatchSchema>[number]): Promise<boolean> => {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          try {
            const rows = await this.api.getTransactions(change.accountId, change.date, change.date);
            const saved = rows.find((row) => row.id === change.transactionId && row.account === change.accountId);
            if (saved && (saved.category ?? null) === change.categoryId) return true;
          } catch {
            // The official API may expose an asynchronously applied update slightly later.
          }
          await new Promise((resolveWait) => setTimeout(resolveWait, 50));
        }
        return false;
      };

      // Preflight every item before the first write. Actual does not expose an atomic
      // transaction-category batch update, so a stale item must not leave earlier items
      // modified merely because its conflict was discovered late in the loop.
      for (const change of parsed.data) {
        let before: BudgetTransaction | undefined;
        try {
          const rows = await this.api.getTransactions(change.accountId, change.date, change.date);
          before = rows.find((row) => row.id === change.transactionId && row.account === change.accountId);
        } catch {
          return {
            requested: parsed.data.length,
            updatedTransactionIds: [],
            failedTransactionId: change.transactionId,
            persisted: false,
          };
        }
        if (!before || (before.category ?? null) !== change.expectedCategoryId) {
          return {
            requested: parsed.data.length,
            updatedTransactionIds: [],
            failedTransactionId: change.transactionId,
            conflictTransactionId: change.transactionId,
            // The operation queue's initial sync succeeded and no writes were attempted.
            persisted: true,
          };
        }
      }

      for (const change of parsed.data) {
        // Compare the preview baseline again immediately before each write so a newer
        // category edit is surfaced rather than silently overwritten by a stale batch.
        let before: BudgetTransaction | undefined;
        try {
          const rows = await this.api.getTransactions(change.accountId, change.date, change.date);
          before = rows.find((row) => row.id === change.transactionId && row.account === change.accountId);
        } catch {
          return {
            requested: parsed.data.length,
            updatedTransactionIds,
            failedTransactionId: change.transactionId,
            persisted: false,
          };
        }
        if (!before) {
          return {
            requested: parsed.data.length,
            updatedTransactionIds,
            failedTransactionId: change.transactionId,
            persisted: true,
          };
        }
        if ((before.category ?? null) !== change.expectedCategoryId) {
          return {
            requested: parsed.data.length,
            updatedTransactionIds,
            failedTransactionId: change.transactionId,
            conflictTransactionId: change.transactionId,
            persisted: true,
          };
        }
        // A retried request is a safe no-op when the requested category is already
        // the verified current category and the preview baseline still matches.
        if ((before.category ?? null) === change.categoryId) {
          // A no-op must still sync: a previous attempt may have changed the local cache
          // but failed to confirm remote persistence. Re-verify before acknowledging retry.
          try {
            await this.sync();
          } catch {
            return {
              requested: parsed.data.length,
              updatedTransactionIds,
              failedTransactionId: change.transactionId,
              persisted: false,
            };
          }
          if (!await waitForCategory(change)) {
            return {
              requested: parsed.data.length,
              updatedTransactionIds,
              failedTransactionId: change.transactionId,
              persisted: false,
            };
          }
          updatedTransactionIds.push(change.transactionId);
          continue;
        }
        try {
          await this.api.updateTransaction!(change.transactionId, { category: change.categoryId });
        } catch {
          return {
            requested: parsed.data.length,
            updatedTransactionIds,
            failedTransactionId: change.transactionId,
            persisted: false,
          };
        }

        // Wait until Actual exposes the new value before syncing or scheduling another write.
        // Syncing while updateTransaction's batch is still running can interrupt the write.
        if (!await waitForCategory(change)) {
          return {
            requested: parsed.data.length,
            updatedTransactionIds,
            failedTransactionId: change.transactionId,
            persisted: false,
          };
        }
        try {
          await this.sync();
        } catch {
          return {
            requested: parsed.data.length,
            updatedTransactionIds,
            failedTransactionId: change.transactionId,
            persisted: false,
          };
        }
        if (!await waitForCategory(change)) {
          return {
            requested: parsed.data.length,
            updatedTransactionIds,
            failedTransactionId: change.transactionId,
            persisted: false,
          };
        }
        updatedTransactionIds.push(change.transactionId);
      }

      return { requested: parsed.data.length, updatedTransactionIds, persisted: true };
    });
  }

  public async listTransactions(accountId: string, startDate: string, endDate: string): Promise<readonly BudgetTransaction[]> {
    const parsedAccountId = IdentifierSchema.safeParse(accountId);
    if (!parsedAccountId.success) throw new ActualAdapterError('INVALID_INPUT', 'accountId is invalid.');
    try {
      validatePeriod({ startDate, endDate });
    } catch {
      throw new ActualAdapterError('INVALID_INPUT', 'Date range is invalid.');
    }
    return this.enqueue(async () => this.api.getTransactions(parsedAccountId.data, startDate, endDate));
  }

  /** Dry-run is the default; persistence requires an explicit caller choice. */
  public async importTransactions(
    accountId: string,
    records: readonly ImportRecord[],
    options: { readonly dryRun?: boolean } = {},
  ): Promise<ImportResult> {
    const parsedAccountId = IdentifierSchema.safeParse(accountId);
    if (!parsedAccountId.success) throw new ActualAdapterError('INVALID_INPUT', 'accountId is invalid.');
    const parsedRecords = z.array(ImportRecordSchema).max(10_000).safeParse(records);
    if (!parsedRecords.success) throw new ActualAdapterError('INVALID_INPUT', 'One or more import records are invalid.');

    return this.enqueue(async () => {
      const dryRun = options.dryRun ?? true;
      const normalizedRecords = parsedRecords.data.map(omitUndefinedImportFields);
      const plan = await planImportedRecords(this.api, parsedAccountId.data, normalizedRecords);
      if (plan.errors.length > 0) return { errors: plan.errors, added: [], updated: [] };

      const updateResult = dryRun
        ? { updated: plan.updates.map((update) => update.transaction.id), errors: [] }
        : await applyImportedUpdates(this.api, parsedAccountId.data, plan.updates);
      if (updateResult.errors.length > 0) {
        return { errors: updateResult.errors, added: [], updated: updateResult.updated };
      }

      if (plan.recordsToImport.length === 0) {
        return { errors: [], added: [], updated: updateResult.updated };
      }
      const result = await this.api.importTransactions(parsedAccountId.data, plan.recordsToImport, {
        dryRun,
        reimportDeleted: false,
        defaultCleared: false,
        payeeNameNormalization: 'original',
      });
      if (!dryRun) await this.sync();
      return {
        errors: result.errors,
        added: result.added,
        updated: [...new Set([...result.updated, ...updateResult.updated])],
      };
    });
  }

  public async close(): Promise<void> { await this.closeSession(false); }

  public async closeWithoutBudgetSync(): Promise<void> { await this.closeSession(true); }

  private async closeSession(skipBudgetSync: boolean): Promise<void> {
    if (this.closed) return;
    this.closing = true;
    await this.operationQueue;
    if (this.initialized) {
      try {
        await this.shutdownApi(skipBudgetSync);
      } catch {
        this.closed = true;
        throw new ActualAdapterError('UPSTREAM_FAILURE', 'Actual Budget session could not shut down cleanly.');
      }
    }
    this.closed = true;
  }

  private enqueueSession<T>(operation: () => Promise<T>, skipBudgetSync = false, deferBudgetLoad = false): Promise<T> {
    const result = this.operationQueue.then(async () => {
      if (this.closing || this.closed) throw new ActualAdapterError('CLOSED', 'Actual Budget adapter is closed.');
      await this.ensureInitialized(skipBudgetSync, deferBudgetLoad);
      return operation();
    });
    this.operationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(async () => {
      if (this.closing || this.closed) throw new ActualAdapterError('CLOSED', 'Actual Budget adapter is closed.');
      await this.ensureInitialized();
      if (!this.config.budgetId?.trim()) throw new ActualAdapterError('NOT_CONFIGURED', 'Select a local Actual Budget before requesting financial data.');
      try {
        await this.sync();
        return await operation();
      } catch (error) {
        if (error instanceof BudgetRepositoryError && ['CATEGORY_NAME_EXISTS', 'CATEGORY_REVIEW_REQUIRED', 'CATEGORY_MUTATION_UNCERTAIN', 'TARGET_NOT_AVAILABLE', 'INVALID_INPUT', 'ACCOUNT_NAME_EXISTS', 'ACCOUNT_REVIEW_REQUIRED', 'ACCOUNT_RENAME_UNCERTAIN', 'ACCOUNT_ALREADY_OPEN', 'ACCOUNT_REOPEN_UNCERTAIN', 'ACCOUNT_CREATION_UNCERTAIN', 'ACCOUNT_CURRENCY_CHANGED'].includes(error.code)) throw error;
        throw new ActualAdapterError('UPSTREAM_FAILURE', 'Actual Budget operation failed.');
      }
    });
    this.operationQueue = result.then(() => undefined, () => undefined);
    return result;
  }


  private async shutdownApi(skipBudgetSync: boolean): Promise<void> {
    if (skipBudgetSync) {
      if (!this.api.shutdownWithoutBudgetSync) throw new Error('Verified Actual budget unload is not supported.');
      await this.api.shutdownWithoutBudgetSync();
    } else await this.api.shutdown();
  }

  private async sync(): Promise<void> {
    await this.api.sync();
    this.lastSuccessfulSyncAt = new Date().toISOString();
  }

  private async ensureInitialized(skipBudgetSync = false, deferBudgetLoad = false): Promise<void> {
    if (this.initialized) return;
    if (!this.config.serverURL) {
      throw new ActualAdapterError('NOT_CONFIGURED', 'Set ACTUAL_SERVER_URL before connecting to Actual Budget.');
    }
    try {
      await mkdir(this.dataDir, { recursive: true });
      await this.api.init({
        dataDir: this.dataDir,
        serverURL: this.config.serverURL,
        ...(this.config.password === undefined ? {} : { password: this.config.password }),
      });
      if (!deferBudgetLoad && this.config.budgetId?.trim()) await this.api.downloadBudget(this.config.budgetId);
      this.initialized = true;
    } catch {
      try { await this.shutdownApi(skipBudgetSync); }
      catch {
        // A failed safe unload poisons this session rather than reinitializing
        // a possibly still active SDK singleton.
        if (skipBudgetSync) this.closed = true;
      }
      throw new ActualAdapterError('UPSTREAM_FAILURE', 'Could not initialize the local Actual Budget session. Check server and budget configuration.');
    }
  }
}
