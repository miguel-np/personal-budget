import type {
  BudgetTransaction, ImportRecord, TransactionStructureUpdate,
} from '@personal-budget/finance-core';
import type { ActualApiContract } from './actual-api-contract.js';

type BudgetSubtransaction = NonNullable<BudgetTransaction['subtransactions']>[number];
type ImportSubtransactionUpdate = NonNullable<TransactionStructureUpdate['subtransactions']>[number];

function matchesSubtransactionFields(actual: BudgetSubtransaction, expected: ImportSubtransactionUpdate): boolean {
  return actual.account === expected.account && actual.date === expected.date &&
    actual.amount === expected.amount && (actual.category ?? null) === (expected.category ?? null) &&
    (actual.notes ?? '') === (expected.notes ?? '') &&
    (actual.parent_id ?? null) === (expected.parent_id ?? null);
}

function matchesSubtransactionFlags(actual: BudgetSubtransaction, expected: ImportSubtransactionUpdate): boolean {
  const checks = [
    expected.is_child === undefined || Boolean(actual.is_child) === expected.is_child,
    expected.is_parent === undefined || Boolean(actual.is_parent) === expected.is_parent,
    expected.cleared === undefined || Boolean(actual.cleared) === expected.cleared,
    expected.imported_payee === undefined || (actual.imported_payee ?? null) === expected.imported_payee,
    expected.payee_name === undefined || (actual.payee_name ?? null) === expected.payee_name,
  ];
  return checks.every(Boolean);
}

function matchesSubtransaction(actual: BudgetSubtransaction, expected: ImportSubtransactionUpdate): boolean {
  return matchesSubtransactionFields(actual, expected) && matchesSubtransactionFlags(actual, expected);
}

function matchesSubtransactions(
  actual: BudgetTransaction,
  expected: TransactionStructureUpdate,
): boolean {
  if (expected.subtransactions === undefined) return true;
  const children = actual.subtransactions ?? [];
  if (children.length !== expected.subtransactions.length) return false;
  const byId = new Map(children.map((child) => [child.id, child]));
  return expected.subtransactions.every((child) => {
    const saved = byId.get(child.id);
    return saved !== undefined && matchesSubtransaction(saved, child);
  });
}

export function transactionMatchesUpdate(actual: BudgetTransaction, expected: TransactionStructureUpdate): boolean {
  return (expected.date === undefined || actual.date === expected.date) &&
    (expected.amount === undefined || actual.amount === expected.amount) &&
    (expected.imported_payee === undefined || actual.imported_payee === expected.imported_payee) &&
    (expected.category === undefined || (actual.category ?? null) === expected.category) &&
    (expected.notes === undefined || (actual.notes ?? '') === expected.notes) &&
    (expected.cleared === undefined || Boolean(actual.cleared) === expected.cleared) &&
    (expected.is_parent === undefined || Boolean(actual.is_parent) === expected.is_parent) &&
    matchesSubtransactions(actual, expected);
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

  if (!api.q || !api.aqlQuery) {
    return {
      rows: [],
      errors: [{ message: 'Actual does not support safe lookup of imported transaction identifiers; no import was attempted.' }],
    };
  }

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
      .select(['id', 'account', 'date', 'amount', 'imported_payee', 'imported_id', 'category', 'notes', 'cleared'])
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
