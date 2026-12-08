import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { BudgetAccount, BudgetAllocation, BudgetCategory, BudgetMonthRecord, BudgetRepository, BudgetRepositoryErrorCode, BudgetTransaction, ImportRecord, ImportResult, TransactionCategoryBatchChange, TransactionCategoryBatchResult, TransactionStructureUpdate, TransactionUpdate, TransactionWriteResult } from '@personal-budget/finance-core';
import { BudgetRepositoryError, isIsoDate, validatePeriod } from '@personal-budget/finance-core';
import { z } from 'zod';
import type { ActualAdapterConfig, ActualApiContract } from './actual-api-contract.js';
import { mapActualAccount, mapActualCategory } from './actual-api-contract.js';

export class ActualAdapterError extends BudgetRepositoryError {
  public constructor(code: BudgetRepositoryErrorCode, message: string) {
    super(code, message);
    this.name = 'ActualAdapterError';
  }
}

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

function transactionMatchesUpdate(actual: BudgetTransaction, expected: TransactionStructureUpdate): boolean {
  if (expected.date !== undefined && actual.date !== expected.date) return false;
  if (expected.amount !== undefined && actual.amount !== expected.amount) return false;
  if (expected.imported_payee !== undefined && actual.imported_payee !== expected.imported_payee) return false;
  if (expected.category !== undefined && (actual.category ?? null) !== expected.category) return false;
  if (expected.notes !== undefined && (actual.notes ?? '') !== expected.notes) return false;
  if (expected.cleared !== undefined && Boolean(actual.cleared) !== expected.cleared) return false;
  if (expected.is_parent !== undefined && Boolean(actual.is_parent) !== expected.is_parent) return false;
  if (expected.subtransactions !== undefined) {
    const actualChildren = actual.subtransactions ?? [];
    if (actualChildren.length !== expected.subtransactions.length) return false;
    const byId = new Map(actualChildren.map((child) => [child.id, child]));
    for (const child of expected.subtransactions) {
      const saved = byId.get(child.id);
      if (!saved || saved.account !== child.account || saved.date !== child.date || saved.amount !== child.amount ||
          (saved.category ?? null) !== (child.category ?? null) || (saved.notes ?? '') !== (child.notes ?? '') ||
          (saved.parent_id ?? null) !== (child.parent_id ?? null) ||
          (child.is_child !== undefined && Boolean(saved.is_child) !== child.is_child) ||
          (child.is_parent !== undefined && Boolean(saved.is_parent) !== child.is_parent) ||
          (child.cleared !== undefined && Boolean(saved.cleared) !== child.cleared) ||
          (child.imported_payee !== undefined && (saved.imported_payee ?? null) !== child.imported_payee) ||
          (child.payee_name !== undefined && (saved.payee_name ?? null) !== child.payee_name)) return false;
    }
  }
  return true;
}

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

interface PlannedImportUpdate {
  readonly transaction: BudgetTransaction;
  readonly fields: TransactionStructureUpdate;
}

interface ImportPreflightPlan {
  readonly recordsToImport: readonly ImportRecord[];
  readonly updates: readonly PlannedImportUpdate[];
  readonly errors: readonly unknown[];
}

function equivalentImportRecords(left: ImportRecord, right: ImportRecord): boolean {
  return left.date === right.date && left.amount === right.amount &&
    (left.payee_name ?? null) === (right.payee_name ?? null) &&
    (left.imported_payee ?? null) === (right.imported_payee ?? null) &&
    (left.category ?? null) === (right.category ?? null) &&
    (left.notes ?? null) === (right.notes ?? null) &&
    (left.cleared ?? null) === (right.cleared ?? null);
}

function buildImportedRecordUpdate(
  existing: BudgetTransaction,
  incoming: ImportRecord,
): TransactionStructureUpdate | null {
  const fields: TransactionStructureUpdate = {
    ...(existing.date === incoming.date ? {} : { date: incoming.date }),
    ...(existing.amount === incoming.amount ? {} : { amount: incoming.amount }),
    ...((incoming.imported_payee ?? incoming.payee_name) === undefined ||
        (existing.imported_payee ?? existing.payee_name ?? '') === (incoming.imported_payee ?? incoming.payee_name)
      ? {} : { imported_payee: incoming.imported_payee ?? incoming.payee_name! }),
    ...(incoming.category === undefined || (existing.category ?? null) === incoming.category
      ? {} : { category: incoming.category }),
    ...(incoming.notes === undefined || (existing.notes ?? null) === incoming.notes
      ? {} : { notes: incoming.notes }),
    ...(incoming.cleared === undefined || Boolean(existing.cleared) === incoming.cleared
      ? {} : { cleared: incoming.cleared }),
  };
  return Object.keys(fields).length === 0 ? null : fields;
}

async function planImportedRecords(
  api: ActualApiContract,
  accountId: string,
  records: readonly ImportRecord[],
): Promise<ImportPreflightPlan> {
  const uniqueRecords: ImportRecord[] = [];
  const seenIncoming = new Map<string, ImportRecord>();
  for (const record of records) {
    if (!record.imported_id) {
      uniqueRecords.push(record);
      continue;
    }
    const previous = seenIncoming.get(record.imported_id);
    if (previous) {
      if (!equivalentImportRecords(previous, record)) {
        throw new ActualAdapterError('INVALID_INPUT', 'An import batch reuses an imported_id for different transaction data.');
      }
      continue;
    }
    seenIncoming.set(record.imported_id, record);
    uniqueRecords.push(record);
  }

  const identified = uniqueRecords.filter((record) => record.imported_id !== undefined);
  if (identified.length === 0) return { recordsToImport: uniqueRecords, updates: [], errors: [] };

  const startDate = identified.reduce((date, record) => record.date < date ? record.date : date, identified[0]!.date);
  const endDate = identified.reduce((date, record) => record.date > date ? record.date : date, identified[0]!.date);
  const existingRows = await api.getTransactions(accountId, startDate, endDate);
  const existingByImportedId = new Map<string, BudgetTransaction[]>();
  for (const row of existingRows) {
    if (row.imported_id) {
      const group = existingByImportedId.get(row.imported_id) ?? [];
      group.push(row);
      existingByImportedId.set(row.imported_id, group);
    }
  }

  const recordsToImport: ImportRecord[] = [];
  const updates: PlannedImportUpdate[] = [];
  for (const record of uniqueRecords) {
    if (!record.imported_id) {
      recordsToImport.push(record);
      continue;
    }
    const matches = existingByImportedId.get(record.imported_id) ?? [];
    if (matches.length > 1) {
      return {
        recordsToImport: [],
        updates: [],
        errors: [{ message: 'Actual already contains multiple transactions with the same imported identifier; manual reconciliation is required.' }],
      };
    }
    const existing = matches[0];
    if (!existing) {
      recordsToImport.push(record);
      continue;
    }
    const fields = buildImportedRecordUpdate(existing, record);
    if (fields) updates.push({ transaction: existing, fields });
  }
  return { recordsToImport, updates, errors: [] };
}

async function waitForImportedUpdates(
  api: ActualApiContract,
  accountId: string,
  updates: readonly PlannedImportUpdate[],
): Promise<Set<string>> {
  const from = updates.reduce((date, update) => {
    const next = update.fields.date ?? update.transaction.date;
    return next < date ? next : date;
  }, updates[0]!.transaction.date);
  const to = updates.reduce((date, update) => {
    const next = update.fields.date ?? update.transaction.date;
    return next > date ? next : date;
  }, updates[0]!.transaction.date);
  const verified = new Set<string>();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const rows = await api.getTransactions(accountId, from, to);
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const update of updates) {
        const saved = byId.get(update.transaction.id);
        if (saved && transactionMatchesUpdate(saved, update.fields)) verified.add(saved.id);
      }
      if (verified.size === updates.length) return verified;
    } catch {
      // The local read model may lag briefly behind an accepted update.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  return verified;
}

async function applyImportedUpdates(
  api: ActualApiContract,
  accountId: string,
  updates: readonly PlannedImportUpdate[],
): Promise<{ readonly updated: readonly string[]; readonly errors: readonly unknown[] }> {
  if (updates.length === 0) return { updated: [], errors: [] };
  if (!api.updateTransaction) {
    return { updated: [], errors: [{ message: 'The Actual API client cannot safely update an existing imported transaction.' }] };
  }
  for (const update of updates) {
    try {
      await api.updateTransaction(update.transaction.id, update.fields);
    } catch {
      // Read-after-write verification below determines whether the update was applied.
    }
  }
  let verified = await waitForImportedUpdates(api, accountId, updates);
  if (verified.size !== updates.length) {
    try {
      await api.sync();
    } catch {
      return { updated: [...verified], errors: [{ message: 'Actual could not synchronize all existing imported transactions.' }] };
    }
    verified = await waitForImportedUpdates(api, accountId, updates);
  }
  try {
    await api.sync();
  } catch {
    return { updated: [], errors: [{ message: 'Actual did not confirm synchronization of existing imported transactions.' }] };
  }
  verified = await waitForImportedUpdates(api, accountId, updates);
  return verified.size === updates.length
    ? { updated: [...verified], errors: [] }
    : { updated: [...verified], errors: [{ message: 'Actual could not verify every existing imported transaction update.' }] };
}

/**
 * Serializes operations because the official Actual API owns one active budget
 * session. Raw upstream failures are intentionally replaced with safe errors.
 */
export class ActualBudgetAdapter implements BudgetRepository {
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

  public async listAccounts(): Promise<readonly BudgetAccount[]> {
    return this.enqueue(async () => (await this.api.getAccounts()).map(mapActualAccount));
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
      await this.api.sync();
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
        try { await this.api.sync(); } catch { return { persisted: false, verified: false }; }
        if (!await waitUntilVisible()) return { persisted: false, verified: false };
      }
      try {
        await this.api.sync();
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
      await this.api.sync();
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
            await this.api.sync();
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
          await this.api.sync();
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
      if (!dryRun) await this.api.sync();
      return {
        errors: result.errors,
        added: result.added,
        updated: [...new Set([...result.updated, ...updateResult.updated])],
      };
    });
  }

  public async close(): Promise<void> {
    if (this.closed) return;
    this.closing = true;
    await this.operationQueue;
    if (this.initialized) {
      try {
        await this.api.shutdown();
      } catch {
        this.closed = true;
        throw new ActualAdapterError('UPSTREAM_FAILURE', 'Actual Budget session could not shut down cleanly.');
      }
    }
    this.closed = true;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(async () => {
      if (this.closing || this.closed) throw new ActualAdapterError('CLOSED', 'Actual Budget adapter is closed.');
      await this.ensureInitialized();
      try {
        await this.api.sync();
        return await operation();
      } catch {
        throw new ActualAdapterError('UPSTREAM_FAILURE', 'Actual Budget operation failed.');
      }
    });
    this.operationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (!this.isConfigured) {
      throw new ActualAdapterError('NOT_CONFIGURED', 'Set ACTUAL_SERVER_URL and ACTUAL_BUDGET_ID before reading financial data.');
    }
    try {
      await mkdir(this.dataDir, { recursive: true });
      await this.api.init({
        dataDir: this.dataDir,
        serverURL: this.config.serverURL,
        ...(this.config.password === undefined ? {} : { password: this.config.password }),
      });
      await this.api.downloadBudget(this.config.budgetId as string);
      this.initialized = true;
    } catch {
      try { await this.api.shutdown(); } catch { /* Best-effort cleanup. */ }
      throw new ActualAdapterError('UPSTREAM_FAILURE', 'Could not initialize the local Actual Budget session. Check server and budget configuration.');
    }
  }
}
