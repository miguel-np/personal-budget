import { createRequire } from 'node:module';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ActualBudgetAdapter } from '../services/actual-adapter/src/actual-budget-adapter.js';
import type { ActualApiContract } from '../services/actual-adapter/src/actual-api-contract.js';

interface ImportRecord {
  readonly date: string;
  readonly amount: number;
  readonly payee_name: string;
  readonly imported_payee: string;
  readonly imported_id: string;
  readonly category?: string;
}
interface ActualImportResult {
  readonly errors: readonly unknown[];
  readonly added: readonly string[];
  readonly updated: readonly string[];
}
interface AcceptanceContext {
  readonly syncId: string;
  readonly accountId: string;
}
interface ActualImportApi extends ActualApiContract {
  deleteTransaction(transactionId: string): Promise<null>;
}

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const apiPackageDirectory = resolve(process.env.ACTUAL_API_PACKAGE_DIR ?? root);
const apiRequire = createRequire(join(apiPackageDirectory, '__actual_import_acceptance_loader.cjs'));
const ActualApiNamespace = await import(pathToFileURL(apiRequire.resolve('@actual-app/api')).href);
const api = ActualApiNamespace as unknown as ActualImportApi;
const acceptanceDirectory = join(root, '.local', 'update-acceptance');
const fixturePath = join(acceptanceDirectory, 'expected-inventory.json');
const clientCache = join(acceptanceDirectory, 'import-acceptance-cache');
const serverURL = process.env.ACTUAL_SERVER_URL ?? 'http://127.0.0.1:5006';
const serverPassword = process.env.ACTUAL_SERVER_PASSWORD;

function assertSyntheticCiContext(): void {
  if (process.env.CI !== 'true' || process.env.NODE_ENV !== 'test' ||
      process.env.PERSONAL_BUDGET_RUN_SYNTHETIC_ACTUAL_IMPORT_ACCEPTANCE !== '1') {
    throw new Error('Synthetic Actual import acceptance may only run from its explicitly opted-in CI job.');
  }
  let hostname: string;
  try {
    hostname = new URL(serverURL).hostname;
  } catch {
    throw new Error('Synthetic Actual import acceptance requires a valid loopback server URL.');
  }
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname)) {
    throw new Error('Synthetic Actual import acceptance refuses non-loopback Actual servers.');
  }
}
async function getAcceptanceContext(): Promise<AcceptanceContext> {
  const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as Partial<AcceptanceContext>;
  if (typeof fixture.syncId !== 'string' || !fixture.syncId || typeof fixture.accountId !== 'string' || !fixture.accountId) {
    throw new Error('The synthetic Actual acceptance fixture is incomplete.');
  }
  return { syncId: fixture.syncId, accountId: fixture.accountId };
}

function requireNoErrors(result: ActualImportResult, phase: string): void {
  if (result.errors.length > 0) throw new Error('Actual returned an error during synthetic import ' + phase + '.');
}

let acceptancePhase = 'startup';

async function verifyDryRunAndCommit(
  adapter: ActualBudgetAdapter,
  accountId: string,
  record: ImportRecord,
): Promise<string> {
  acceptancePhase = 'baseline transaction lookup';
  const baseline = await adapter.listTransactions(accountId, record.date, record.date);
  if (baseline.some((transaction) => transaction.imported_id === record.imported_id)) {
    throw new Error('Synthetic acceptance identifier already exists.');
  }

  acceptancePhase = 'dry-run preview';
  const preview = await adapter.importTransactions(accountId, [record]);
  requireNoErrors(preview, 'dry-run preview');

  acceptancePhase = 'dry-run persistence check';
  const afterPreview = await adapter.listTransactions(accountId, record.date, record.date);
  if (afterPreview.some((transaction) => transaction.imported_id === record.imported_id)) {
    throw new Error('Actual persisted a transaction during dry-run preview.');
  }

  acceptancePhase = 'explicit import commit';
  const commit = await adapter.importTransactions(accountId, [record], { dryRun: false });
  requireNoErrors(commit, 'explicit commit');
  if (commit.added.length !== 1) throw new Error('Actual did not acknowledge one new synthetic import.');

  acceptancePhase = 'committed transaction verification';
  const afterCommit = await adapter.listTransactions(accountId, record.date, record.date);
  const committed = afterCommit.filter((transaction) => transaction.imported_id === record.imported_id);
  if (committed.length !== 1 || committed[0]?.amount !== record.amount ||
      committed[0]?.imported_payee !== record.imported_payee) {
    throw new Error('Actual did not persist the committed synthetic import exactly once.');
  }
  return committed[0].id;
}

async function verifySameIdReimport(
  adapter: ActualBudgetAdapter,
  accountId: string,
  record: ImportRecord,
  originalTransactionId: string,
): Promise<void> {
  acceptancePhase = 'same-ID reimport';
  const repeated = await adapter.importTransactions(accountId, [record], { dryRun: false });
  requireNoErrors(repeated, 'same-ID reimport');
  const afterRepeated = await adapter.listTransactions(accountId, record.date, record.date);
  const matches = afterRepeated.filter((transaction) => transaction.imported_id === record.imported_id);
  if (repeated.added.length !== 0 || repeated.updated.length !== 0 ||
      matches.length !== 1 || matches[0]?.id !== originalTransactionId) {
    throw new Error('The adapter did not treat the same imported_id as an idempotent no-op.');
  }
}

async function verifyChangedImport(
  adapter: ActualBudgetAdapter,
  accountId: string,
  record: ImportRecord,
  transactionId: string,
): Promise<ImportRecord> {
  acceptancePhase = 'changed imported transaction reconciliation';
  const categories = await adapter.listCategories();
  const categoryId = categories[0]?.id;
  if (!categoryId) throw new Error('The synthetic Actual budget has no category for update acceptance.');
  const changedRecord: ImportRecord = { ...record, date: '2026-08-23', category: categoryId };
  const result = await adapter.importTransactions(accountId, [changedRecord], { dryRun: false });
  requireNoErrors(result, 'changed import reconciliation');
  if (result.added.length !== 0 || !result.updated.includes(transactionId)) {
    throw new Error('The adapter did not update the existing synthetic transaction by imported_id.');
  }
  acceptancePhase = 'changed imported transaction verification';
  const rows = await adapter.listTransactions(accountId, changedRecord.date, changedRecord.date);
  const saved = rows.find((transaction) => transaction.id === transactionId);
  if (!saved || saved.imported_id !== changedRecord.imported_id ||
      saved.amount !== changedRecord.amount || saved.category !== categoryId) {
    throw new Error('Actual did not persist the updated synthetic transaction fields.');
  }
  return changedRecord;
}

async function verifyDeletedReimport(
  adapter: ActualBudgetAdapter,
  accountId: string,
  record: ImportRecord,
): Promise<void> {
  acceptancePhase = 'second synthetic import';
  const commit = await adapter.importTransactions(accountId, [record], { dryRun: false });
  requireNoErrors(commit, 'second explicit commit');
  if (commit.added.length !== 1) throw new Error('Actual did not acknowledge the second synthetic import.');

  acceptancePhase = 'pre-delete transaction verification';
  const beforeDelete = await adapter.listTransactions(accountId, record.date, record.date);
  const deleted = beforeDelete.find((transaction) => transaction.imported_id === record.imported_id);
  if (!deleted) throw new Error('Actual did not persist the second synthetic import before deletion.');

  acceptancePhase = 'explicit transaction deletion';
  await api.deleteTransaction(deleted.id);
  await api.sync();

  acceptancePhase = 'deleted transaction verification';
  const afterDelete = await adapter.listTransactions(accountId, record.date, record.date);
  if (afterDelete.some((transaction) => transaction.imported_id === record.imported_id)) {
    throw new Error('Actual still returned the synthetic transaction after explicit deletion.');
  }

  acceptancePhase = 'deleted transaction reimport';
  const reimport = await adapter.importTransactions(accountId, [record], { dryRun: false });
  requireNoErrors(reimport, 'reimport of a deleted transaction');
  const afterReimport = await adapter.listTransactions(accountId, record.date, record.date);
  if (reimport.added.length !== 0 || afterReimport.some((transaction) => transaction.imported_id === record.imported_id)) {
    throw new Error('A previously deleted transaction was reimported despite reimportDeleted=false.');
  }
}

async function verifyImports(): Promise<void> {
  assertSyntheticCiContext();
  acceptancePhase = 'load synthetic acceptance fixture';
  const expected = await getAcceptanceContext();
  await mkdir(acceptanceDirectory, { recursive: true, mode: 0o700 });
  await rm(clientCache, { recursive: true, force: true });
  await mkdir(clientCache, { recursive: true, mode: 0o700 });
  const adapter = new ActualBudgetAdapter({
    dataDir: clientCache,
    serverURL,
    ...(serverPassword ? { password: serverPassword } : {}),
    budgetId: expected.syncId,
  }, api as ActualApiContract);
  try {
    const firstRecord: ImportRecord = {
      date: '2026-08-21',
      amount: -1_250,
      payee_name: 'Compra sintética idempotencia A',
      imported_payee: 'Compra sintética idempotencia A',
      imported_id: 'personal-budget-acceptance:import:synthetic-a',
    };
    const deletedRecord: ImportRecord = {
      date: '2026-08-22',
      amount: -2_350,
      payee_name: 'Compra sintética eliminada B',
      imported_payee: 'Compra sintética eliminada B',
      imported_id: 'personal-budget-acceptance:import:synthetic-deleted-b',
    };

    const transactionId = await verifyDryRunAndCommit(adapter, expected.accountId, firstRecord);
    await verifySameIdReimport(adapter, expected.accountId, firstRecord, transactionId);
    const changedRecord = await verifyChangedImport(adapter, expected.accountId, firstRecord, transactionId);
    await verifySameIdReimport(adapter, expected.accountId, changedRecord, transactionId);
    await verifyDeletedReimport(adapter, expected.accountId, deletedRecord);
    process.stdout.write('ACTUAL_IMPORT_IDEMPOTENCY_OK: adapter dry-run, explicit commit, same-ID no-op, changed-record update, and deleted-transaction exclusion verified with synthetic data.\n');
  } finally {
    await adapter.close().catch(() => undefined);
    await rm(clientCache, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyImports().catch(() => {
    process.stderr.write('Synthetic Actual import acceptance failed during phase: ' + acceptancePhase + '. No financial payload was logged.\n');
    process.exitCode = 1;
  });
}
