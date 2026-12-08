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
}
interface ActualTransaction {
  readonly id: string;
  readonly date: string;
  readonly amount: number;
  readonly payee_name?: string | null;
  readonly imported_payee?: string | null;
  readonly imported_id?: string | null;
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
const options = {
  dryRun: true,
  reimportDeleted: false,
  defaultCleared: false,
  payeeNameNormalization: 'original',
} as const;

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

async function verifyImports(): Promise<void> {
  assertSyntheticCiContext();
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

    const baseline = await adapter.listTransactions(expected.accountId, '2026-08-21', '2026-08-22');
    if (baseline.some((transaction) => transaction.imported_id === firstRecord.imported_id ||
      transaction.imported_id === deletedRecord.imported_id)) {
      throw new Error('Synthetic import acceptance IDs already exist in the target budget.');
    }

    const preview = await adapter.importTransactions(expected.accountId, [firstRecord]);
    requireNoErrors(preview, 'dry-run preview');
    const afterPreview = await adapter.listTransactions(expected.accountId, '2026-08-21', '2026-08-21');
    if (afterPreview.some((transaction) => transaction.imported_id === firstRecord.imported_id)) {
      throw new Error('Actual persisted a transaction during dry-run import preview.');
    }

    const commit = await adapter.importTransactions(expected.accountId, [firstRecord], { dryRun: false });
    requireNoErrors(commit, 'explicit commit');
    if (commit.added.length !== 1) throw new Error('Actual did not acknowledge exactly one new synthetic import.');
    const afterCommit = await adapter.listTransactions(expected.accountId, '2026-08-21', '2026-08-21');
    const committed = afterCommit.filter((transaction) => transaction.imported_id === firstRecord.imported_id);
    if (committed.length !== 1 || committed[0]?.amount !== firstRecord.amount ||
      committed[0]?.payee_name !== firstRecord.payee_name) {
      throw new Error('Actual did not persist the committed synthetic import exactly once.');
    }

    const repeated = await adapter.importTransactions(expected.accountId, [firstRecord], { dryRun: false });
    requireNoErrors(repeated, 'same-ID reimport');
    const afterRepeatedImport = await adapter.listTransactions(expected.accountId, '2026-08-21', '2026-08-21');
    const repeatedMatches = afterRepeatedImport.filter((transaction) => transaction.imported_id === firstRecord.imported_id);
    if (repeated.added.length !== 0 || repeated.updated.length !== 0 ||
      repeatedMatches.length !== 1 || repeatedMatches[0]?.id !== committed[0]?.id) {
      throw new Error('The adapter did not treat the same imported_id as an idempotent no-op.');
    }

    const deletedCommit = await adapter.importTransactions(expected.accountId, [deletedRecord], { dryRun: false });
    requireNoErrors(deletedCommit, 'second explicit commit');
    if (deletedCommit.added.length !== 1) throw new Error('Actual did not acknowledge the second synthetic import.');
    const beforeDelete = await adapter.listTransactions(expected.accountId, '2026-08-22', '2026-08-22');
    const deleted = beforeDelete.find((transaction) => transaction.imported_id === deletedRecord.imported_id);
    if (!deleted) throw new Error('Actual did not persist the second synthetic import before deletion.');

    await api.deleteTransaction(deleted.id);
    await api.sync();
    const afterDelete = await adapter.listTransactions(expected.accountId, '2026-08-22', '2026-08-22');
    if (afterDelete.some((transaction) => transaction.imported_id === deletedRecord.imported_id)) {
      throw new Error('Actual still returned the synthetic transaction after explicit deletion.');
    }

    const deletedReimport = await adapter.importTransactions(expected.accountId, [deletedRecord], { dryRun: false });
    requireNoErrors(deletedReimport, 'reimport of a deleted transaction');
    const afterDeletedReimport = await adapter.listTransactions(expected.accountId, '2026-08-22', '2026-08-22');
    if (deletedReimport.added.length !== 0 ||
      afterDeletedReimport.some((transaction) => transaction.imported_id === deletedRecord.imported_id)) {
      throw new Error('A previously deleted transaction was reimported despite reimportDeleted=false.');
    }

    process.stdout.write('ACTUAL_IMPORT_IDEMPOTENCY_OK: adapter dry-run, explicit commit, same-ID no-op, and deleted-transaction exclusion verified with synthetic data.\n');
  } finally {
    await adapter.close().catch(() => undefined);
    await rm(clientCache, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyImports().catch(() => {
    process.stderr.write('Synthetic Actual import acceptance failed. Review the isolated CI job; error details are intentionally not logged.\n');
    process.exitCode = 1;
  });
}
