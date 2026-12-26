import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertHardenedAcceptanceFixture } from './hardened-candidate-fixture.js';
import { reviewCategoryCatalog, type BudgetCatalogSnapshot, type BudgetTransaction, type CatalogCategory, type CategoryCatalogMutation, type TransactionCategoryBatchChange } from '@personal-budget/finance-core';
import { ActualBudgetAdapter } from '../services/actual-adapter/src/actual-budget-adapter.js';
import type { ActualAdapterConfig, ActualApiContract } from '../services/actual-adapter/src/actual-api-contract.js';

interface AcceptanceFixture {
  readonly syncId: string;
  readonly accountId: string;
  readonly transactionIds: readonly string[];
  readonly transactions: readonly { readonly id: string; readonly date: string; readonly amount: number }[];
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const serverURL = 'http://127.0.0.1:5006';
const serverPassword = process.env.ACTUAL_SERVER_PASSWORD;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function categoryOf(transaction: BudgetTransaction): string | null {
  return transaction.category ?? null;
}

function byId(transactions: readonly BudgetTransaction[], id: string): BudgetTransaction {
  const transaction = transactions.find((candidate) => candidate.id === id);
  assert(transaction, 'Expected synthetic transaction was not returned by Actual.');
  return transaction;
}

async function commitCatalog(adapter: ActualBudgetAdapter, mutation: CategoryCatalogMutation): Promise<string> {
  const review = reviewCategoryCatalog(await adapter.listCategoryCatalog(), mutation);
  return adapter.commitCategoryCatalog(mutation, review.snapshot);
}

function catalogRecord(catalog: BudgetCatalogSnapshot, id: string): CatalogCategory {
  const record = catalog.categories.find(category => category.id === id);
  assert(record, 'Synthetic catalog category is missing.');
  return record;
}

function historySnapshot(rows: readonly BudgetTransaction[], ids: readonly string[]): readonly BudgetTransaction[] {
  return ids.map(id => byId(rows, id));
}

async function budgetSnapshot(adapter: ActualBudgetAdapter, id: string, groupId: string) {
  const budget = await adapter.getBudgetMonth('2026-01');
  const group = budget.categoryGroups.find(row => row.id === groupId);
  const category = group?.categories?.find(row => row.id === id);
  assert(category && category.budgeted === 15_000 && typeof category.spent === 'number' &&
    typeof category.balance === 'number', 'Synthetic category budget allocation or history is missing.');
  return { id: category.id, budgeted: category.budgeted, spent: category.spent, balance: category.balance };
}

interface CatalogEvidence {
  readonly expense: CatalogCategory;
  readonly income: CatalogCategory;
  readonly group: { readonly id: string; readonly name: string; readonly isIncome: boolean; readonly hidden: boolean };
  readonly history: readonly BudgetTransaction[];
  readonly budget: Awaited<ReturnType<typeof budgetSnapshot>>;
}

async function verifyCatalogEvidence(adapter: ActualBudgetAdapter, fixture: AcceptanceFixture, expected: CatalogEvidence): Promise<void> {
  const catalog = await adapter.listCategoryCatalog();
  const group = catalog.groups.find(row => row.id === expected.group.id);
  assert(JSON.stringify(group) === JSON.stringify(expected.group), 'Synthetic expense group metadata changed.');
  assert(JSON.stringify(catalogRecord(catalog, expected.expense.id)) === JSON.stringify(expected.expense),
    'Synthetic expense category identity or metadata changed.');
  assert(JSON.stringify(catalogRecord(catalog, expected.income.id)) === JSON.stringify(expected.income),
    'Synthetic income category identity or metadata changed.');
  const rows = await adapter.listTransactions(fixture.accountId, '2026-01-01', '2026-01-31');
  assert(JSON.stringify(historySnapshot(rows, fixture.transactionIds)) === JSON.stringify(expected.history),
    'Renaming the synthetic catalog changed transaction history.');
  assert(JSON.stringify(await budgetSnapshot(adapter, expected.expense.id, expected.group.id)) === JSON.stringify(expected.budget),
    'Renaming the synthetic catalog changed budget allocations or recorded expense totals.');
}

async function main(): Promise<void> {
  const { directory, sdkUrl } = await assertHardenedAcceptanceFixture(root);
  const ActualApiNamespace = await import(sdkUrl);
  const fixturePath = join(directory, 'expected-inventory.json');
  const dataDir = join(directory, 'category-batch-cache');
  const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as AcceptanceFixture;
  assert(fixture.syncId && fixture.accountId && fixture.transactionIds.length >= 3,
    'Synthetic update acceptance fixture is incomplete.');

  await rm(dataDir, { recursive: true, force: true });
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const config: ActualAdapterConfig = {
    serverURL,
    dataDir,
    budgetId: fixture.syncId,
    ...(serverPassword ? { password: serverPassword } : {}),
  };
  const adapter = new ActualBudgetAdapter(config, ActualApiNamespace as unknown as ActualApiContract);
  let catalogEvidence: CatalogEvidence;
  try {
    const accounts = await adapter.listAccounts();
    assert(accounts.some((account) => account.id === fixture.accountId),
      'Synthetic source account is missing from the live Actual budget.');

    // Create an isolated expense group and destination category. The fixture must not
    // depend on any default categories or automatic category learning in Actual.
    const suffix = randomUUID();
    const groupName = 'Synthetic category batch group ' + suffix;
    const expenseName = 'Synthetic category batch ' + suffix;
    const expenseGroupId = await commitCatalog(adapter, { action: 'create-group', name: groupName });
    const targetCategoryId = await commitCatalog(adapter, {
      action: 'create-category', name: expenseName, groupId: expenseGroupId,
    });
    const catalog = await adapter.listCategoryCatalog();
    const group = catalog.groups.find(row => row.id === expenseGroupId);
    assert(group && group.name === groupName && !group.isIncome && !group.hidden, 'Created expense group is not visible or is not for expenses.');
    const expense = catalogRecord(catalog, targetCategoryId);
    assert(expense.name === expenseName && !expense.isIncome && !expense.hidden &&
      expense.groupId === expenseGroupId && !expense.groupHidden, 'Created expense category metadata is incorrect.');
    const incomeGroup = catalog.groups.find(row => row.isIncome && !row.hidden);
    assert(incomeGroup, 'Synthetic budget has no visible native income group; income category creation cannot be verified.');
    const incomeName = 'Synthetic catalog income ' + suffix;
    const incomeId = await commitCatalog(adapter, { action: 'create-category', name: incomeName, groupId: incomeGroup.id });
    const income = catalogRecord(await adapter.listCategoryCatalog(), incomeId);
    assert(income.name === incomeName && income.isIncome && !income.hidden && !income.groupHidden && income.groupId === incomeGroup.id,
      'Created income category metadata is incorrect.');
    const target = (await adapter.listCategories()).find((category) => category.id === targetCategoryId);
    assert(target && !target.isIncome, 'Actual did not persist the synthetic expense category.');

    const transactions = await adapter.listTransactions(fixture.accountId, '2026-01-01', '2026-01-31');
    const expenses = fixture.transactions
      .filter((item) => item.amount < 0)
      .map((item) => byId(transactions, item.id));
    assert(expenses.length >= 2, 'At least two synthetic expense transactions are required for batch acceptance.');
    assert(expenses.every((transaction) => categoryOf(transaction) !== targetCategoryId),
      'The new synthetic category must differ from the starting category of every test transaction.');

    const [first, second] = expenses;
    assert(first && second, 'Synthetic batch rows are missing.');
    const staleExpectedCategory = categoryOf(second) === null ? target.id : null;
    assert(staleExpectedCategory !== categoryOf(second), 'Could not construct a guaranteed stale preview baseline.');

    const staleResult = await adapter.updateTransactionCategoriesBatch([
      {
        transactionId: first.id, categoryId: target.id, accountId: fixture.accountId,
        date: first.date, expectedCategoryId: categoryOf(first),
      },
      {
        transactionId: second.id, categoryId: target.id, accountId: fixture.accountId,
        date: second.date, expectedCategoryId: staleExpectedCategory,
      },
    ]);
    assert(staleResult.updatedTransactionIds.length === 0,
      'A stale item in the batch must prevent every write, not partially apply the first item.');
    assert(staleResult.conflictTransactionId === second.id,
      'The stale preflight must identify the conflicting synthetic transaction.');

    const afterPreflight = await adapter.listTransactions(fixture.accountId, '2026-01-01', '2026-01-31');
    assert(categoryOf(byId(afterPreflight, first.id)) === categoryOf(first),
      'Preflight failure unexpectedly changed the first transaction.');
    assert(categoryOf(byId(afterPreflight, second.id)) === categoryOf(second),
      'Preflight failure unexpectedly changed the conflicting transaction.');

    const changes: TransactionCategoryBatchChange[] = expenses.slice(0, 2).map((transaction) => ({
      transactionId: transaction.id,
      categoryId: target.id,
      accountId: fixture.accountId,
      date: transaction.date,
      expectedCategoryId: categoryOf(transaction),
    }));
    const applied = await adapter.updateTransactionCategoriesBatch(changes);
    assert(applied.persisted === true &&
      JSON.stringify(applied.updatedTransactionIds) === JSON.stringify(changes.map((change) => change.transactionId)),
    'Actual did not confirm persistence of every synthetic category change in order.');

    // Retry with the target as the preview baseline: it must act as a verified no-op,
    // not issue duplicate writes after a client loses the original response.
    const retryChanges: TransactionCategoryBatchChange[] = changes.map((change) => ({
      ...change,
      expectedCategoryId: target.id,
    }));
    const retried = await adapter.updateTransactionCategoriesBatch(retryChanges);
    assert(retried.persisted === true &&
      JSON.stringify(retried.updatedTransactionIds) === JSON.stringify(retryChanges.map((change) => change.transactionId)),
    'A repeated category batch did not resolve as an idempotent verified success.');

    await adapter.setBudgetAmount('2026-01', targetCategoryId, 15_000);
    const history = historySnapshot(await adapter.listTransactions(fixture.accountId, '2026-01-01', '2026-01-31'), fixture.transactionIds);
    assert(changes.every(change => categoryOf(byId(history, change.transactionId)) === targetCategoryId),
      'Synthetic expense history does not reference the newly created category.');
    assert(fixture.transactions.every(item => {
      const row = byId(history, item.id);
      return row.amount === item.amount && row.date === item.date && row.account === fixture.accountId;
    }), 'Synthetic fixture transaction amounts, dates or account identity changed.');
    const budget = await budgetSnapshot(adapter, targetCategoryId, expenseGroupId);
    assert(budget.spent === changes.reduce((sum, change) => sum + byId(history, change.transactionId).amount, 0),
      'Synthetic category spending does not match the recorded expenses.');
    const renamedGroup = groupName + ' renamed';
    const renamedExpense = expenseName + ' renamed';
    assert(await commitCatalog(adapter, { action: 'rename-group', id: expenseGroupId, name: renamedGroup }) === expenseGroupId,
      'Renaming the expense group changed its identifier.');
    assert(await commitCatalog(adapter, { action: 'rename-category', id: targetCategoryId, name: renamedExpense }) === targetCategoryId,
      'Renaming the expense category changed its identifier.');
    catalogEvidence = {
      group: { ...group, name: renamedGroup },
      expense: { ...expense, name: renamedExpense },
      income, history, budget,
    };
    await verifyCatalogEvidence(adapter, fixture, catalogEvidence);
    process.stdout.write('CATEGORY_CATALOG_LIVE_OK: expense and income creation, rename identity, transaction history and allocation verified.\n');

    process.stdout.write('CATEGORY_BATCH_LIVE_OK: stale preflight made zero writes; successful batch persisted; retry was an idempotent no-op.\n');
  } finally {
    await adapter.close();
  }

  // Validate persisted state from a separate local client cache, not the writer's in-memory view.
  const verifyDir = join(directory, 'category-batch-verify-cache');
  await rm(verifyDir, { recursive: true, force: true });
  await mkdir(verifyDir, { recursive: true, mode: 0o700 });
  const verifier = new ActualBudgetAdapter({ ...config, dataDir: verifyDir }, ActualApiNamespace as unknown as ActualApiContract);
  try {
    const rows = await verifier.listTransactions(fixture.accountId, '2026-01-01', '2026-01-31');
    const transactions = fixture.transactions.filter((item) => item.amount < 0).slice(0, 2);
    assert(transactions.length === 2, 'Synthetic acceptance fixture must contain two expenses.');
    const categories = await verifier.listCategories();
    const targetIds = new Set(categories.filter((category) =>
      transactions.every((item) => {
        const current = rows.find((row) => row.id === item.id);
        return current && categoryOf(current) === category.id;
      })).map((category) => category.id));
    assert(targetIds.size === 1,
      'Fresh Actual client could not verify that all synthetic batch changes persisted remotely.');
    await verifyCatalogEvidence(verifier, fixture, catalogEvidence);
    process.stdout.write('CATEGORY_CATALOG_SYNC_OK: renamed catalog, transaction history and allocation verified from a fresh cache.\n');
    process.stdout.write('CATEGORY_BATCH_SYNC_OK: category changes were visible after a fresh budget download.\n');
  } finally {
    await verifier.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Category batch acceptance failed.';
  process.stderr.write('Synthetic category batch acceptance failed: ' + message + '\n');
  process.exitCode = 1;
});
