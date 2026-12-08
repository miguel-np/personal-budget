import type {
  BudgetTransaction, ImportRecord, TransactionStructureUpdate,
} from '@personal-budget/finance-core';
import type { ActualApiContract } from './actual-api-contract.js';

export function transactionMatchesUpdate(actual: BudgetTransaction, expected: TransactionStructureUpdate): boolean {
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

async function findExistingImportedTransactions(
  api: ActualApiContract,
  accountId: string,
  records: readonly ImportRecord[],
): Promise<{ readonly rows: readonly BudgetTransaction[]; readonly errors: readonly unknown[] }> {
  const importedIds = [...new Set(records.flatMap((record) => record.imported_id ? [record.imported_id] : []))];
  if (importedIds.length === 0) return { rows: [], errors: [] };

  if (api.q && api.aqlQuery) {
    const rows: BudgetTransaction[] = [];
    for (let offset = 0; offset < importedIds.length; offset += 100) {
      const idBatch = importedIds.slice(offset, offset + 100);
      const query = api.q('transactions')
        .filter({
          $and: [
            { account: accountId },
            { $or: idBatch.map((importedId) => ({ imported_id: importedId })) },
          ],
        })
        .select(['id', 'account', 'date', 'amount', 'payee_name', 'imported_payee', 'imported_id', 'category', 'notes', 'cleared'])
        .limit(10_001);
      const result = await api.aqlQuery(query);
      if (result.data.length > 10_000) {
        return {
          rows: [],
          errors: [{ message: 'Actual returned too many matches for the imported identifiers; manual reconciliation is required.' }],
        };
      }
      rows.push(...result.data);
    }
    return { rows, errors: [] };
  }

  const identified = records.filter((record) => record.imported_id !== undefined);
  const startDate = identified.reduce((date, record) => record.date < date ? record.date : date, identified[0]!.date);
  const endDate = identified.reduce((date, record) => record.date > date ? record.date : date, identified[0]!.date);
  return { rows: await api.getTransactions(accountId, startDate, endDate), errors: [] };
}

export async function planImportedRecords(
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
        return { recordsToImport: [], updates: [], errors: [{ message: 'An import batch reuses an imported identifier for different transaction data.' }] };
      }
      continue;
    }
    seenIncoming.set(record.imported_id, record);
    uniqueRecords.push(record);
  }

  const lookup = await findExistingImportedTransactions(api, accountId, uniqueRecords);
  if (lookup.errors.length > 0) return { recordsToImport: [], updates: [], errors: lookup.errors };
  const existingRows = lookup.rows;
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

export async function applyImportedUpdates(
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
