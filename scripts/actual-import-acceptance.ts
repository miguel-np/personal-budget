import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { registerAccountReopenRoutes } from '../services/api/src/account-reopen-routes.js';
import type { AccountRenameReceipt, AccountReopenReceipt, BudgetTransaction } from '@personal-budget/finance-core';
import { buildCsvRecords, decodeOfxBytes, detectColumns, parseCsv, parseOfx, parseQfxBytes } from '@personal-budget/statement-import';
import { assertHardenedAcceptanceFixture } from './hardened-candidate-fixture.js';
import { ActualBudgetAdapter } from '../services/actual-adapter/src/actual-budget-adapter.js';
import type { ActualApiContract } from '../services/actual-adapter/src/actual-api-contract.js';

interface ImportRecord {
  readonly date: string;
  readonly amount: number;
  readonly payee_name: string;
  readonly imported_payee: string;
  readonly imported_id: string;
  readonly category?: string;
  readonly notes?: string;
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
  createAccount(account: { name: string; offbudget: boolean; closed?: boolean }, initialBalance: number): Promise<string>;
  getPayees(): Promise<readonly { id: string; name: string; transfer_acct?: string | null }[]>;
  deleteTransaction(transactionId: string): Promise<unknown>;
  addTransactions(accountId: string, transactions: readonly Record<string, unknown>[]): Promise<unknown>;
}

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
if (process.env.PERSONAL_BUDGET_RUN_SYNTHETIC_ACTUAL_IMPORT_ACCEPTANCE !== '1') {
  throw new Error('Synthetic import acceptance requires its explicit CI opt-in.');
}
const { directory: acceptanceDirectory, sdkUrl } = await assertHardenedAcceptanceFixture(root);
const ActualApiNamespace = await import(sdkUrl);
const api = ActualApiNamespace as unknown as ActualImportApi;
const fixturePath = join(acceptanceDirectory, 'expected-inventory.json');
const clientCache = join(acceptanceDirectory, 'import-acceptance-cache');
const serverURL = 'http://127.0.0.1:5006';
const serverPassword = process.env.ACTUAL_SERVER_PASSWORD;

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

async function verifyHistoricalAccount(adapter: ActualBudgetAdapter): Promise<string> {
  acceptancePhase = 'new account with historical opening balance';
  const initial = { name: 'Cuenta sintética importación nueva', offBudget: false,
    openingBalanceMinor: 12345, openingDate: '2026-08-20', currency: 'EUR' };
  const account = await adapter.createAccount(initial);
  if (!account.id || account.name !== initial.name || account.offBudget !== initial.offBudget ||
      account.openingBalanceMinor !== initial.openingBalanceMinor || account.openingDate !== initial.openingDate ||
      account.currency !== initial.currency) throw new Error('The adapter did not confirm the requested synthetic account.');
  const accounts = await adapter.listAccounts();
  if (accounts.filter(item => item.id === account.id && item.name === initial.name && !item.closed && !item.offBudget && item.currentBalanceMinor === initial.openingBalanceMinor).length !== 1) {
    throw new Error('The new synthetic account is not consistently visible.');
  }
  const openingRows = await adapter.listTransactions(account.id, initial.openingDate, initial.openingDate);
  if (openingRows.length !== 1 || openingRows[0]?.account !== account.id ||
      openingRows[0]?.date !== initial.openingDate || openingRows[0]?.amount !== initial.openingBalanceMinor || openingRows[0]?.starting_balance_flag !== true) {
    throw new Error('The opening balance was not recorded once at the requested historical date.');
  }
  return account.id;
}

async function verifyNewAccountCsv(adapter: ActualBudgetAdapter, accountId: string): Promise<void> {
  acceptancePhase = 'validate CSV for the newly created account';
  const [header, ...rows] = parseCsv('Fecha;Concepto;Importe\n2026-08-21;Compra sintética;-12,50', ';');
  if (!header) throw new Error('Synthetic CSV has no header.');
  const parsed = await buildCsvRecords(rows, [], { accountId, expectedColumns: header.length,
    columns: detectColumns(header), dateFormat: 'iso', decimalSeparator: ',', invertSign: false });
  const record = parsed.records[0];
  if (parsed.rejected.length || parsed.duplicateGroups.length || parsed.records.length !== 1 || !record?.imported_id ||
      record.amount !== -1250 || !record.imported_payee || !record.payee_name) throw new Error('Synthetic CSV did not parse into the expected record.');
  const importRecord = { ...record, imported_id: record.imported_id, imported_payee: record.imported_payee, payee_name: record.payee_name };
  const importedId = await verifyDryRunAndCommit(adapter, accountId, importRecord);
  await verifySameIdReimport(adapter, accountId, importRecord, importedId);
  acceptancePhase = 'opening balance and CSV total reconciliation';
  const complete = await adapter.listTransactions(accountId, '2026-08-20', importRecord.date);
  if (complete.length !== 2 || complete.filter(item => item.starting_balance_flag === true).length !== 1 ||
      complete.reduce((sum, item) => sum + item.amount, 0) !== 11095) {
    throw new Error('The new account does not contain exactly the opening and CSV movements.');
  }
  if ((await adapter.listAccounts()).find(item => item.id === accountId)?.currentBalanceMinor !== 11095) {
    throw new Error('The current ledger balance does not match the opening and CSV movements.');
  }
}

async function verifyLedgerStock(adapter: ActualBudgetAdapter, accountId: string): Promise<void> {
  acceptancePhase = 'ledger stock excludes future and deleted records and counts split once';
  const date = '2026-08-22';
  const future = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const parentId = randomUUID();
  const deletedId = randomUUID();
  const category = (await adapter.listCategories()).find(item => !item.isIncome)?.id;
  if (!category) throw new Error('Synthetic stock acceptance requires a category.');
  await api.addTransactions(accountId, [
    { id: randomUUID(), date: future, amount: -300, payee_name: 'Futuro sintético' },
    { id: deletedId, date, amount: -200, payee_name: 'Eliminado sintético' },
    { id: parentId, date, amount: -500, payee_name: 'Dividido sintético', is_parent: true, subtransactions: [
      { id: randomUUID(), account: accountId, date, amount: -200, parent_id: parentId, is_child: true, is_parent: false, category },
      { id: randomUUID(), account: accountId, date, amount: -300, parent_id: parentId, is_child: true, is_parent: false, category },
    ] },
  ]);
  await api.sync();
  const balance = async () => (await adapter.listAccounts()).find(item => item.id === accountId)?.currentBalanceMinor;
  const split = (await adapter.listTransactions(accountId, date, date)).find(item => item.id === parentId);
  if (split?.subtransactions?.length !== 2 || split.amount !== -500 || await balance() !== 10395) {
    throw new Error('The ledger stock included a future movement or counted a split incorrectly.');
  }
  await api.deleteTransaction(deletedId);
  await api.sync();
  if (await balance() !== 10595) throw new Error('The ledger stock included a deleted movement.');
}

async function verifyZeroAccount(adapter: ActualBudgetAdapter): Promise<void> {
  acceptancePhase = 'new zero-balance account';
  const zero = await adapter.createAccount({ name: 'Cuenta sintética saldo cero', offBudget: true,
    openingBalanceMinor: 0, openingDate: '2026-08-20', currency: 'EUR' });
  const zeroAccounts = await adapter.listAccounts();
  if (zeroAccounts.filter(item => item.id === zero.id && item.name === zero.name && item.offBudget && !item.closed && item.currentBalanceMinor === 0).length !== 1 ||
      (await adapter.listTransactions(zero.id, '2026-01-01', new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10))).length) {
    throw new Error('A zero-balance synthetic account was not created without an opening movement.');
  }
}

interface RenameEvidence {
  readonly receipt: AccountRenameReceipt;
  readonly end: string;
  readonly group: string | null;
  readonly rows: readonly BudgetTransaction[];
}

async function renameHistory(adapter: ActualBudgetAdapter, id: string, end: string): Promise<readonly BudgetTransaction[]> {
  return [...await adapter.listTransactions(id, '2026-08-20', end)].sort((a, b) => a.id.localeCompare(b.id));
}

async function rawAccountGroup(id: string): Promise<string | null> {
  const account = (await api.getAccounts()).find(row => row.id === id);
  if (!account) throw new Error('Synthetic renamed account disappeared.');
  return account.account_group_id ?? null;
}

async function verifyRenameEvidence(adapter: ActualBudgetAdapter, expected: RenameEvidence): Promise<void> {
  const { receipt, group, rows, end } = expected;
  const account = (await adapter.listAccounts()).find(item => item.id === receipt.id);
  if (!account || account.name !== receipt.name || account.closed !== receipt.closed || account.offBudget !== receipt.offBudget ||
      account.currentBalanceMinor !== 10595 || (account.currencyCode ?? null) !== receipt.currencyCode || await rawAccountGroup(receipt.id) !== group) {
    throw new Error('Synthetic account rename changed its identity, metadata or current stock.');
  }
  if (JSON.stringify(await renameHistory(adapter, receipt.id, end)) !== JSON.stringify(rows)) {
    throw new Error('Synthetic account rename changed a movement identity, split or opening balance.');
  }
}

async function verifyAccountRename(adapter: ActualBudgetAdapter, accountId: string): Promise<RenameEvidence> {
  acceptancePhase = 'name-only account rename with complete synthetic history';
  const end = new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10);
  const rows = await renameHistory(adapter, accountId, end);
  if (rows.length !== 4 || rows.filter(row => row.starting_balance_flag === true).length !== 1 ||
      rows.filter(row => row.is_parent && row.subtransactions?.length === 2).length !== 1) {
    throw new Error('Synthetic rename baseline lacks the expected opening, imported, split and future movements.');
  }
  const input = { accountId, name: 'Cuenta sintética renombrada ' + randomUUID() };
  const reviewed = await adapter.reviewAccountRename(input);
  const group = await rawAccountGroup(accountId);
  const receipt = await adapter.renameAccount(input, reviewed.snapshot);
  if (JSON.stringify(receipt) !== JSON.stringify(reviewed.receipt) || receipt.id !== accountId || receipt.name !== input.name ||
      receipt.previousName === receipt.name || receipt.closed || receipt.offBudget) {
    throw new Error('The adapter did not acknowledge a name-only rename of the reviewed synthetic account.');
  }
  const evidence = { receipt, group, rows, end };
  await verifyRenameEvidence(adapter, evidence);
  return evidence;
}

async function verifyAccountCreationAndCsv(adapter: ActualBudgetAdapter): Promise<RenameEvidence> {
  const accountId = await verifyHistoricalAccount(adapter);
  await verifyNewAccountCsv(adapter, accountId);
  await verifyLedgerStock(adapter, accountId);
  await verifyZeroAccount(adapter);
  process.stdout.write('ACTUAL_ACCOUNT_CREATE_AND_CSV_OK: historical opening, zero balance, CSV preview, commit and reimport verified with synthetic data.\n');
  return verifyAccountRename(adapter, accountId);
}

interface ReopenEvidence {
  readonly receipt: AccountReopenReceipt;
  readonly group: string | null;
  readonly payeeId: string;
  readonly stock: number;
  readonly start: string;
  readonly end: string;
  readonly rows: readonly BudgetTransaction[];
}

async function transferPayeeId(id: string): Promise<string> {
  const payees = (await api.getPayees()).filter(payee => payee.transfer_acct === id);
  if (payees.length !== 1 || !payees[0]?.id) throw new Error('Synthetic account transfer payee is missing or ambiguous.');
  return payees[0].id;
}

async function reopenHistory(adapter: ActualBudgetAdapter, id: string, start: string, end: string): Promise<readonly BudgetTransaction[]> {
  return [...await adapter.listTransactions(id, start, end)].sort((a, b) => a.id.localeCompare(b.id));
}

async function verifyReopenEvidence(adapter: ActualBudgetAdapter, expected: ReopenEvidence): Promise<void> {
  const { receipt, group, payeeId, stock, start, end, rows } = expected;
  const account = (await adapter.listAccounts()).find(item => item.id === receipt.id);
  if (!account || account.name !== receipt.name || account.closed !== false || account.offBudget !== receipt.offBudget ||
      account.currentBalanceMinor !== stock || (account.currencyCode ?? null) !== receipt.currencyCode || await rawAccountGroup(receipt.id) !== group ||
      await transferPayeeId(receipt.id) !== payeeId) throw new Error('Synthetic reopened account metadata or stock changed.');
  if (JSON.stringify(await reopenHistory(adapter, receipt.id, start, end)) !== JSON.stringify(rows)) {
    throw new Error('Synthetic reopening changed movement history.');
  }
}

async function verifyClosedSeed(adapter: ActualBudgetAdapter, id: string, name: string, offBudget: boolean, stock: number, start: string, end: string) {
  const account = (await adapter.listAccounts()).find(row => row.id === id);
  const rows = await reopenHistory(adapter, id, start, end);
  if (!account || !account.closed || account.name !== name || account.offBudget !== offBudget || account.currentBalanceMinor !== stock ||
      rows.length !== (stock === 0 ? 0 : 1) || (stock !== 0 && (rows[0]?.starting_balance_flag !== true || rows[0]?.amount !== stock || rows[0]?.cleared !== true))) {
    throw new Error('The native synthetic closed account baseline is not verified.');
  }
  return { account, rows };
}

async function commitNativeReopen(adapter: ActualBudgetAdapter, expected: AccountReopenReceipt): Promise<void> {
  const app = Fastify();
  const context = 'a'.repeat(64);
  const scope = { mode: 'selected', accountIds: [expected.id] } as const;
  await registerAccountReopenRoutes(app, adapter, () => context, async () => scope);
  const input = { accountId: expected.id, expectedMovementContext: context };
  try {
    const preview = await app.inject({ method: 'POST', url: '/api/v1/accounts/reopen/preview', payload: input });
    const data = preview.json().data;
    if (preview.statusCode !== 200 || data?.id !== expected.id || data.closed !== true || data.includedAfterReopen !== true ||
        (await adapter.listAccounts()).find(row => row.id === expected.id)?.closed !== true) throw new Error('Reopen preview was not a verified read-only review.');
    const payload = { ...input, reviewToken: data.reviewToken, confirmed: true };
    const committed = await app.inject({ method: 'POST', url: '/api/v1/accounts/reopen', payload });
    const saved = committed.json().data;
    if (committed.statusCode !== 200 || saved?.id !== expected.id || saved.name !== expected.name || saved.closed !== false ||
        saved.offBudget !== expected.offBudget || saved.currencyCode !== expected.currencyCode || JSON.stringify(saved.scope) !== JSON.stringify(scope) ||
        saved.includedAfterReopen !== true) throw new Error('Native reopen did not return the exact receipt.');
    const replay = await app.inject({ method: 'POST', url: '/api/v1/accounts/reopen', payload });
    if (replay.statusCode !== 409) throw new Error('Native reopen unexpectedly accepted a replay.');
  } finally { await app.close(); }
}

async function verifyClosedReopen(adapter: ActualBudgetAdapter, stock: number): Promise<ReopenEvidence> {
  acceptancePhase = 'seed isolated closed account and verify one explicit reopen';
  // The official pinned createAccount supports closed:true directly for synthetic fixtures.
  const name = 'Cuenta sintética cerrada ' + randomUUID();
  const offBudget = stock !== 0;
  const id = await api.createAccount({ name, offbudget: offBudget, closed: true }, stock);
  await api.sync();
  const start = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const end = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const { account, rows } = await verifyClosedSeed(adapter, id, name, offBudget, stock, start, end);
  const group = await rawAccountGroup(id);
  const payeeId = await transferPayeeId(id);
  const receipt = { id, name, closed: false, offBudget, currencyCode: account.currencyCode ?? null };
  await commitNativeReopen(adapter, receipt);
  const evidence = { receipt, group, payeeId, stock, start, end, rows };
  await verifyReopenEvidence(adapter, evidence);
  return evidence;
}

interface QfxEvidence {
  readonly accountId: string;
  readonly id: string;
  readonly record: ImportRecord;
}
function equivalentQfxRecords(fitid: string, memo: string): { qfx: ImportRecord; ofx: ImportRecord } {
  const source = Buffer.from([
    'OFXHEADER:100', 'DATA:OFXSGML', 'VERSION:102', 'SECURITY:NONE', 'CHARSET:UTF-8', '',
    '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR',
    '<BANKACCTFROM><BANKID>synthetic-bank<ACCTID>synthetic-qfx-account</BANKACCTFROM>',
    '<BANKTRANLIST><DTSTART>20260801<DTEND>20260831',
    '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260824<TRNAMT>-12.50<FITID>' + fitid,
    '<NAME>Compra sintetica QFX<MEMO>' + memo,
    '</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
  ].join('\n'), 'utf8');
  const decoded = decodeOfxBytes(source);
  const strict = parseQfxBytes(source);
  const ordinary = parseOfx(decoded);
  if (strict.currencyCode !== 'EUR' || strict.controlCurrencyCode !== 'EUR' || strict.rejected.length ||
      strict.records.length !== 1 || JSON.stringify(strict.records) !== JSON.stringify(ordinary.records)) {
    throw new Error('Synthetic equivalent QFX and OFX records differ.');
  }
  const qfx = strict.records[0]!;
  const ofx = ordinary.records[0]!;
  if (!qfx.imported_payee || !ofx.imported_payee || qfx.date !== '2026-08-24' || qfx.amount !== -1250) throw new Error('Synthetic QFX normalization differs.');
  return { qfx: { ...qfx, imported_payee: qfx.imported_payee }, ofx: { ...ofx, imported_payee: ofx.imported_payee } };
}
async function verifyQfxImports(adapter: ActualBudgetAdapter): Promise<QfxEvidence> {
  acceptancePhase = 'compatible QFX account and exact record identity';
  const account = await adapter.createAccount({ name: 'Cuenta sintetica QFX', offBudget: false,
    openingBalanceMinor: 0, openingDate: '2026-08-20', currency: 'EUR' });
  const first = equivalentQfxRecords('synthetic-qfx-first', 'Memo inicial');
  const id = await verifyDryRunAndCommit(adapter, account.id, first.qfx);
  await verifySameIdReimport(adapter, account.id, first.ofx, id);
  const changed = equivalentQfxRecords('synthetic-qfx-first', 'Memo actualizado');
  acceptancePhase = 'changed compatible QFX reconciliation';
  const result = await adapter.importTransactions(account.id, [changed.qfx], { dryRun: false });
  requireNoErrors(result, 'QFX changed memo');
  if (result.added.length || !result.updated.includes(id)) throw new Error('Changed QFX did not update its original transaction.');
  await verifySameIdReimport(adapter, account.id, changed.ofx, id);
  const removed = equivalentQfxRecords('synthetic-qfx-deleted', 'Memo eliminado');
  await verifyDeletedReimport(adapter, account.id, removed.qfx);
  return { accountId: account.id, id, record: changed.ofx };
}
async function verifyQfxEvidence(adapter: ActualBudgetAdapter, evidence: QfxEvidence): Promise<void> {
  const rows = await adapter.listTransactions(evidence.accountId, evidence.record.date, evidence.record.date);
  const record = rows[0];
  if (rows.length !== 1 || record?.id !== evidence.id || record.imported_id !== evidence.record.imported_id ||
      record.imported_payee !== evidence.record.imported_payee || record.amount !== -1250 ||
      record.account !== evidence.accountId || record.date !== evidence.record.date || record.notes !== evidence.record.notes ||
      (await adapter.listAccounts()).find(item => item.id === evidence.accountId)?.currentBalanceMinor !== -1250) {
    throw new Error('Compatible QFX readback did not preserve the one expected transaction.');
  }
}

async function verifyImports(): Promise<void> {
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
  let renameEvidence: RenameEvidence;
  let reopenEvidence: ReopenEvidence[];
  let qfxEvidence: QfxEvidence;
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
    renameEvidence = await verifyAccountCreationAndCsv(adapter);
    reopenEvidence = [await verifyClosedReopen(adapter, 0), await verifyClosedReopen(adapter, 12345)];
    qfxEvidence = await verifyQfxImports(adapter);
    await adapter.close();
    process.stdout.write('ACTUAL_IMPORT_IDEMPOTENCY_OK: adapter dry-run, explicit commit, same-ID no-op, changed-record update, and deleted-transaction exclusion verified with synthetic data.\n');
  } finally {
    await adapter.close().catch(() => undefined);
    await rm(clientCache, { recursive: true, force: true });
  }
  acceptancePhase = 'renamed account readback from a fresh synthetic client';
  const freshCache = join(acceptanceDirectory, 'account-rename-verify-cache');
  await rm(freshCache, { recursive: true, force: true });
  await mkdir(freshCache, { recursive: true, mode: 0o700 });
  const reader = new ActualBudgetAdapter({
    dataDir: freshCache, serverURL,
    ...(serverPassword ? { password: serverPassword } : {}),
    budgetId: expected.syncId,
  }, api);
  try {
    await verifyRenameEvidence(reader, renameEvidence);
    for (const evidence of reopenEvidence) await verifyReopenEvidence(reader, evidence);
    process.stdout.write('ACTUAL_ACCOUNT_REOPEN_OK: empty and historical closed accounts retained identity, stock, history and transfer payee after fresh download.\n');
    await verifyQfxEvidence(reader, qfxEvidence);
    process.stdout.write('ACTUAL_QFX_COMPATIBILITY_OK: equivalent OFX/QFX identity, dry-run, commit, no-op, update, deleted exclusion and fresh readback verified.\n');
    process.stdout.write('ACTUAL_ACCOUNT_RENAME_OK: same account, opening, split, future movement and current ledger stock verified after a fresh download.\n');
  } finally {
    await reader.close();
    await rm(freshCache, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyImports().catch(() => {
    process.stderr.write('Synthetic Actual import acceptance failed during phase: ' + acceptancePhase + '. No financial payload was logged.\n');
    process.exitCode = 1;
  });
}
