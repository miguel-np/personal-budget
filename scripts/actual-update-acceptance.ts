import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertHardenedAcceptanceFixture } from './hardened-candidate-fixture.js';
import { verifyFirstBudgetAcceptance } from './first-budget-acceptance.js';
import { verifyExistingBudgetAcceptance } from './existing-budget-acceptance.js';

interface AcceptanceSubtransaction {
  readonly id: string;
  readonly account: string;
  readonly date: string;
  readonly amount: number;
  readonly parent_id?: string | null;
  readonly is_child?: boolean;
  readonly is_parent?: boolean;
  readonly category?: string | null;
  readonly notes?: string | null;
}
interface AcceptanceTransaction {
  readonly id: string;
  readonly date: string;
  readonly amount: number;
  readonly account?: string;
  readonly transfer_id?: string | null;
  readonly payee?: string | null;
  readonly category?: string | null;
  readonly notes?: string | null;
  readonly cleared?: boolean;
  readonly is_parent?: boolean;
  readonly subtransactions?: readonly AcceptanceSubtransaction[];
}
interface AcceptanceCategory {
  readonly id: string;
  readonly name: string;
}
interface AcceptanceFixture {
  readonly syncId: string;
  readonly accountId: string;
  readonly transactionIds: readonly string[];
  readonly transactions: readonly AcceptanceTransaction[];
  readonly categories: readonly AcceptanceCategory[];
  readonly categoryId: string;
  readonly categoryName: string;
  readonly categoryGroupId: string;
  readonly categoryGroupName: string;
  readonly categoryTargetGroupId: string;
  readonly categoryTargetGroupName: string;
  readonly transactionBalanceMinor: number;
}
interface ActualBudgetListing {
  readonly name?: string;
  readonly groupId?: string;
  readonly cloudFileId?: string;
  readonly state?: string;
}
interface ActualApiClient {
  init(options: { readonly dataDir: string; readonly serverURL: string; readonly password?: string }): Promise<void>;
  shutdown(): Promise<void>;
  createAccount(account: { readonly name: string; readonly offbudget?: boolean }): Promise<string>;
  addTransactions(
    accountId: string,
    transactions: readonly Record<string, unknown>[],
    options?: { readonly runTransfers?: boolean; readonly learnCategories?: boolean },
  ): Promise<string>;
  getBudgets(): Promise<readonly ActualBudgetListing[]>;
  downloadBudget(syncId: string): Promise<void>;
  getAccounts(): Promise<readonly { readonly id: string; readonly name: string }[]>;
  getCategories(): Promise<readonly { readonly id: string; readonly name: string; readonly group_id?: string; readonly is_income?: boolean }[]>;
  createCategoryGroup(group: { readonly name: string; readonly is_income?: boolean }): Promise<string>;
  getCategoryGroups(options?: { readonly hidden?: boolean }): Promise<readonly { readonly id: string; readonly name: string; readonly is_income?: boolean }[]>;
  updateCategoryGroup(id: string, fields: Readonly<Record<string, unknown>>): Promise<string>;
  createCategory(category: { readonly name: string; readonly group_id: string; readonly is_income?: boolean }): Promise<string>;
  updateCategory(id: string, fields: Readonly<Record<string, unknown>>): Promise<null>;
  getPayees(): Promise<readonly { readonly id: string; readonly name: string; readonly transfer_acct?: string | null }[]>;
  getTransactions(accountId: string, startDate: string, endDate: string): Promise<readonly AcceptanceTransaction[]>;
  updateTransaction(transactionId: string, fields: Readonly<Record<string, unknown>>): Promise<unknown>;
  sync(): Promise<void>;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { directory: acceptanceDir, sdkUrl } = await assertHardenedAcceptanceFixture(root);
const ActualApiNamespace = await import(sdkUrl);
const api = ActualApiNamespace as unknown as ActualApiClient;
const fixturePath = join(acceptanceDir, 'expected-inventory.json');
const seedCache = join(acceptanceDir, 'seed-cache');
const verifyCache = join(acceptanceDir, 'verify-cache');
const transactionCache = join(acceptanceDir, 'transaction-edit-cache');
const transactionVerifyCache = join(acceptanceDir, 'transaction-edit-verify-cache');
const serverURL = 'http://127.0.0.1:5006';
const serverPassword = process.env.ACTUAL_SERVER_PASSWORD;
const budgetName = 'Personal Budget Synthetic Update Acceptance';
const accountName = 'Cuenta sintética de actualización';
const sourceTransactions = [
  { date: '2026-01-05', amount: 150_000, payee: 'Ingreso sintético' },
  { date: '2026-01-08', amount: -3_200, payee: 'Gasto sintético A' },
  { date: '2026-01-11', amount: -7_800, payee: 'Gasto sintético B' },
] as const;

async function seed(): Promise<void> {
  await mkdir(acceptanceDir, { recursive: true, mode: 0o700 });
  await rm(seedCache, { recursive: true, force: true });
  await mkdir(seedCache, { recursive: true, mode: 0o700 });
  await verifyFirstBudgetAcceptance(root);
  const categoryGroupName = 'Grupo sintético original';
  const categoryTargetGroupName = 'Grupo sintético destino';
  const categoryName = 'Categoría sintética actualización';
  let categoryGroupId = '';
  let categoryTargetGroupId = '';
  let categoryId = '';
  let accountId = '';
  let transactionIds: readonly string[] = [];
  let seededTransactions: readonly AcceptanceTransaction[] = [];
  await api.init({ dataDir: seedCache, serverURL, ...(serverPassword ? { password: serverPassword } : {}) });
  try {
    const initial = await api.getBudgets();
    const local = initial.filter(item => item.state !== 'remote');
    const remote = initial.filter(item => item.state === 'remote');
    if (local.length !== 1 || remote.length !== 1 || !local[0]?.groupId || local[0].name !== budgetName ||
        remote[0]?.groupId !== local[0].groupId || remote[0].cloudFileId !== local[0].cloudFileId) throw new Error('First synthetic budget identity differs.');
    await api.downloadBudget(local[0].groupId);
    accountId = await api.createAccount({ name: accountName, offbudget: false });
    await api.addTransactions(accountId, sourceTransactions.map(transaction => ({
      date: transaction.date, amount: transaction.amount, payee: transaction.payee,
    })));
    // Populate the already verified first budget; downstream fresh downloads
    // and cold restores still verify the complete original inventory and links.
    categoryGroupId = await api.createCategoryGroup({ name: categoryGroupName });
    categoryTargetGroupId = await api.createCategoryGroup({ name: categoryTargetGroupName });
    categoryId = await api.createCategory({ name: categoryName, group_id: categoryGroupId });
    await api.sync();
    seededTransactions = await api.getTransactions(accountId, '2026-01-01', '2026-01-31');
    transactionIds = seededTransactions.map(transaction => transaction.id);
    const seededCategories = await api.getCategories();
    const budgets = await api.getBudgets();
    const listing = budgets.find((budget) => budget.name === budgetName &&
      (typeof budget.groupId === 'string' || typeof budget.cloudFileId === 'string'));
    const syncId = listing?.groupId ?? listing?.cloudFileId;
    if (!syncId || !accountId || transactionIds.length !== sourceTransactions.length) {
      throw new Error('Synthetic update budget was created but its remote Sync ID or expected inventory could not be resolved.');
    }
    const expected: AcceptanceFixture = {
      syncId, accountId, transactionIds,
      // Capture the actual persisted representation. Actual may normalize fields during import;
      // the acceptance target is preservation across the version transition, not import behavior.
      transactions: seededTransactions.map((transaction) => ({
        id: transaction.id, date: transaction.date, amount: transaction.amount,
      })),
      categories: seededCategories.map((category) => ({ id: category.id, name: category.name })).sort((a, b) => a.id.localeCompare(b.id)),
      categoryId, categoryName, categoryGroupId, categoryGroupName, categoryTargetGroupId, categoryTargetGroupName,
      transactionBalanceMinor: seededTransactions.reduce((sum, transaction) => sum + transaction.amount, 0),
    };
    await writeFile(fixturePath, JSON.stringify(expected, null, 2) + '\n', { mode: 0o600 });
    process.stdout.write('Synthetic acceptance budget seeded: 1 account, ' + transactionIds.length + ' transactions.\n');
  } finally {
    await api.shutdown();
  }
  const expected = JSON.parse(await readFile(fixturePath, 'utf8')) as AcceptanceFixture;
  await verifyExistingBudgetAcceptance(root, budgetName, expected);
}

interface LinkedFixtureIds {
  readonly sourceId: string;
  readonly counterpartId: string;
  readonly counterpartAccountId: string;
  readonly splitParentId: string;
}
const linkedFixturePath = join(acceptanceDir, 'expected-linked-inventory.json');

async function readLinkedInventory(accountId: string, ids: LinkedFixtureIds) {
  const transfersFrom = await api.getTransactions(accountId, '2026-09-01', '2026-09-30');
  const transfersTo = await api.getTransactions(ids.counterpartAccountId, '2026-09-01', '2026-09-30');
  const source = transfersFrom.find((item) => item.id === ids.sourceId);
  const counterpart = transfersTo.find((item) => item.id === ids.counterpartId);
  const split = transfersFrom.find((item) => item.id === ids.splitParentId);
  if (!source || !counterpart || !split) throw new Error('Inherited transfer or split is missing.');
  if (source.transfer_id !== counterpart.id || counterpart.transfer_id !== source.id ||
      source.amount >= 0 || source.amount + counterpart.amount !== 0) {
    throw new Error('Inherited transfer legs are not reciprocal with opposite signed amounts.');
  }
  const children = [...(split.subtransactions ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  if (children.length !== 2 || children[0]!.id === children[1]!.id ||
      children.reduce((total, child) => total + child.amount, 0) !== split.amount) {
    throw new Error('Inherited split has invalid children or amounts.');
  }
  return {
    source: { id: source.id, date: source.date, amount: source.amount, linked: source.transfer_id },
    counterpart: { id: counterpart.id, date: counterpart.date, amount: counterpart.amount, linked: counterpart.transfer_id },
    split: { id: split.id, date: split.date, amount: split.amount, children: children.map((child) =>
      ({ id: child.id, amount: child.amount, parent: child.parent_id ?? null })) },
  };
}

async function verify(): Promise<void> {
  const expected = JSON.parse(await readFile(fixturePath, 'utf8')) as AcceptanceFixture;
  await rm(verifyCache, { recursive: true, force: true });
  // @actual-app/api expects its local data directory to exist before init.
  // Keep verification isolated from the seed cache so each check downloads a fresh copy.
  await mkdir(verifyCache, { recursive: true, mode: 0o700 });
  await api.init({ dataDir: verifyCache, serverURL, ...(serverPassword ? { password: serverPassword } : {}) });
  try {
    await api.downloadBudget(expected.syncId);
    await api.sync();
    const accounts = await api.getAccounts();
    const account = accounts.find((candidate) => candidate.name === accountName);
    if (!account) throw new Error('The synthetic account is missing after the server update or data restore.');
    if (account.id !== expected.accountId) throw new Error('The synthetic account ID changed during update or recovery.');
    const categories = (await api.getCategories()).map((category) => ({ id: category.id, name: category.name })).sort((a, b) => a.id.localeCompare(b.id));
    if (JSON.stringify(categories) !== JSON.stringify(expected.categories)) {
      throw new Error('Synthetic category IDs or names changed after update/recovery; expected ' +
        expected.categories.length + ', got ' + categories.length + '.');
    }
    const category = (await api.getCategories()).find((item) => item.id === expected.categoryId);
    if (!category || category.name !== expected.categoryName || category.group_id !== expected.categoryGroupId) {
      throw new Error('Synthetic category identity, name, or original group changed after update/recovery.');
    }
    const categoryGroups = await api.getCategoryGroups();
    for (const expectedGroup of [
      { id: expected.categoryGroupId, name: expected.categoryGroupName },
      { id: expected.categoryTargetGroupId, name: expected.categoryTargetGroupName },
    ]) {
      if (!categoryGroups.some((group) => group.id === expectedGroup.id && group.name === expectedGroup.name)) {
        throw new Error('Synthetic category group identity or name changed after update/recovery.');
      }
    }
    const actual = await api.getTransactions(account.id, '2026-01-01', '2026-01-31');
    const expectedIds = [...expected.transactionIds].sort();
    const actualIds = actual.map((transaction) => transaction.id).sort();
    if (JSON.stringify(actualIds) !== JSON.stringify(expectedIds)) {
      throw new Error('Synthetic transaction IDs differ after update or recovery; expected ' + expectedIds.length + ', got ' + actualIds.length + '.');
    }
    for (const item of expected.transactions) {
      const found = actual.find((transaction) => transaction.id === item.id);
      if (!found || found.date !== item.date || found.amount !== item.amount) {
        throw new Error('A synthetic transaction changed during update/recovery: ' + item.id +
          '; expected date=' + item.date + ', amount=' + item.amount +
          '; actual date=' + (found?.date ?? 'missing') + ', amount=' + (found?.amount ?? 'missing') + '.');
      }
    }
    const actualBalance = actual.reduce((sum, transaction) => sum + transaction.amount, 0);
    if (actualBalance !== expected.transactionBalanceMinor) {
      throw new Error('The synthetic transaction-derived balance changed during update/recovery.');
    }
    process.stdout.write('SYNTHETIC_INVENTORY_OK: account ID, ' + categories.length +
      ' categories, ' + actual.length + ' transaction IDs/dates/amounts, and transaction-derived balance are identical.\\n');
  } finally {
    await api.shutdown().catch(() => undefined);
  }
}

async function verifyLinkedTransactionEditing(): Promise<void> {
  const expected = JSON.parse(await readFile(fixturePath, 'utf8')) as AcceptanceFixture;
  await rm(transactionCache, { recursive: true, force: true });
  await mkdir(transactionCache, { recursive: true, mode: 0o700 });
  await api.init({ dataDir: transactionCache, serverURL, ...(serverPassword ? { password: serverPassword } : {}) });
  let sourceId = '';
  let counterpartId = '';
  let counterpartAccountId = '';
  let splitParentId = '';
  let splitChildIds: string[] = [];
  const sharedNotes = 'Nota compartida verificada';
  try {
    await api.downloadBudget(expected.syncId);
    await api.sync();
    const accounts = await api.getAccounts();
    const sourceAccount = accounts.find((candidate) => candidate.id === expected.accountId);
    if (!sourceAccount) throw new Error('Synthetic source account could not be downloaded for linked-edit acceptance.');

    // Actual 26.11.0 behavior must remain intact after the 26.12.0 upgrade: partial category/group updates do not require a name field.
    await api.updateCategory(expected.categoryId, { group_id: expected.categoryTargetGroupId });
    await api.sync();
    let category = (await api.getCategories()).find((item) => item.id === expected.categoryId);
    if (!category || category.name !== expected.categoryName || category.group_id !== expected.categoryTargetGroupId) {
      throw new Error('A partial category group_id update did not retain the category name and ID.');
    }
    await api.updateCategory(expected.categoryId, { group_id: expected.categoryGroupId });
    await api.updateCategoryGroup(expected.categoryTargetGroupId, { hidden: true });
    await api.sync();
    const hiddenTargetGroups = await api.getCategoryGroups({ hidden: true });
    if (!hiddenTargetGroups.some((group) => group.id === expected.categoryTargetGroupId && group.name === expected.categoryTargetGroupName)) {
      throw new Error('A partial category-group hidden update did not retain the group name and ID.');
    }
    await api.updateCategoryGroup(expected.categoryTargetGroupId, { hidden: false });
    await api.sync();
    const visibleTargetGroups = await api.getCategoryGroups({ hidden: false });
    if (!visibleTargetGroups.some((group) => group.id === expected.categoryTargetGroupId && group.name === expected.categoryTargetGroupName)) {
      throw new Error('The synthetic target category group did not become visible again after a partial update.');
    }
    category = (await api.getCategories()).find((item) => item.id === expected.categoryId);
    if (!category || category.name !== expected.categoryName || category.group_id !== expected.categoryGroupId) {
      throw new Error('The category was not restored to its original group after partial-update acceptance.');
    }
    counterpartAccountId = await api.createAccount({ name: 'Cuenta sintética contraparte ' + randomUUID().slice(0, 8), offbudget: true });
    await api.sync();
    const payees = await api.getPayees();
    const transferPayeeToCounterpart = payees.find((payee) => payee.transfer_acct === counterpartAccountId);
    if (!transferPayeeToCounterpart) {
      throw new Error('Actual did not expose a transfer payee for the synthetic off-budget account.');
    }

    // Create the transfer through the public API's transfer-payee path. runTransfers
    // lets Actual create the reciprocal leg; the on-budget side must retain its category.
    const addResult = await api.addTransactions(sourceAccount.id, [{
      date: '2026-09-01',
      amount: -4_200,
      category: expected.categoryId,
      payee: transferPayeeToCounterpart.id,
      notes: 'Nota inicial sintética',
      cleared: false,
    }], { runTransfers: true });
    if (addResult !== 'ok') {
      throw new Error('Actual did not acknowledge creation of the synthetic transfer transaction.');
    }
    await api.sync();
    const sourceRows = await api.getTransactions(sourceAccount.id, '2026-09-01', '2026-09-30');
    const createdSource = sourceRows.find((item) =>
      item.amount === -4_200 && item.category === expected.categoryId &&
      item.payee === transferPayeeToCounterpart.id &&
      typeof item.transfer_id === 'string' && item.transfer_id.length > 0);
    if (!createdSource) {
      throw new Error('Actual did not persist the synthetic source-account transfer with its requested payee, amount, category, and reciprocal link.');
    }
    sourceId = createdSource.id;
    counterpartId = createdSource.transfer_id ?? '';
    if (!counterpartId) {
      throw new Error('Actual did not create the reciprocal transfer leg for the off-budget account.');
    }

    const transferPair = async (): Promise<{ source: AcceptanceTransaction; counterpart: AcceptanceTransaction }> => {
      const [sourceRows, counterpartRows] = await Promise.all([
        api.getTransactions(sourceAccount.id, '2026-09-01', '2026-09-30'),
        api.getTransactions(counterpartAccountId, '2026-09-01', '2026-09-30'),
      ]);
      const source = sourceRows.find((item) => item.id === sourceId);
      const counterpart = counterpartRows.find((item) => item.id === counterpartId);
      if (!source || source.transfer_id !== counterpartId || !counterpart || counterpart.transfer_id !== sourceId || source.category !== expected.categoryId) {
        throw new Error('Actual did not persist the reciprocal synthetic transfer links.');
      }
      return { source, counterpart };
    };

    let pair = await transferPair();
    if (pair.source.amount !== -4_200 || pair.counterpart.amount !== 4_200) {
      throw new Error('Actual did not create a balanced synthetic transfer pair.');
    }
    await api.updateTransaction(sourceId, { amount: -5_100, notes: sharedNotes });
    await api.sync();
    await api.updateTransaction(counterpartId, { amount: 5_100, notes: sharedNotes });
    await api.sync();
    pair = await transferPair();
    if (pair.source.amount !== -5_100 || pair.counterpart.amount !== 5_100 || pair.source.category !== expected.categoryId ||
        pair.source.notes !== sharedNotes || pair.counterpart.notes !== sharedNotes) {
      throw new Error('Actual did not persist the explicit amount/note updates on both synthetic transfer legs.');
    }

    const counterpartOriginalDate = pair.counterpart.date;
    const independentDate = '2026-09-05';
    await api.updateTransaction(sourceId, { date: independentDate });
    await api.sync();
    pair = await transferPair();
    if (pair.source.date !== independentDate || pair.counterpart.date !== counterpartOriginalDate) {
      throw new Error('Changing one synthetic transfer date unexpectedly changed the counterpart date.');
    }
    await api.updateTransaction(counterpartId, { date: independentDate });
    await api.sync();
    pair = await transferPair();
    if (pair.source.date !== independentDate || pair.counterpart.date !== independentDate) {
      throw new Error('Explicit synthetic transfer date synchronization was not persisted on both sides.');
    }

    await api.updateTransaction(sourceId, { cleared: true });
    await api.sync();
    pair = await transferPair();
    if (!pair.source.cleared || Boolean(pair.counterpart.cleared)) {
      throw new Error('Synthetic transfer reconciliation status was not kept independent per account.');
    }

    splitParentId = randomUUID();
    splitChildIds = [randomUUID(), randomUUID()];
    await api.addTransactions(sourceAccount.id, [{
      id: splitParentId,
      date: '2026-09-10',
      amount: -7_000,
      payee_name: 'Compra dividida sintética',
      is_parent: true,
      subtransactions: [
        { id: splitChildIds[0], account: sourceAccount.id, date: '2026-09-10', amount: -3_000, parent_id: splitParentId, is_child: true, is_parent: false, category: expected.categoryId, notes: 'Parte sintética A' },
        { id: splitChildIds[1], account: sourceAccount.id, date: '2026-09-10', amount: -4_000, parent_id: splitParentId, is_child: true, is_parent: false, category: expected.categoryId, notes: 'Parte sintética B' },
      ],
    }]);
    await api.sync();

    const splitParent = async (): Promise<AcceptanceTransaction> => {
      const rows = await api.getTransactions(sourceAccount.id, '2026-09-10', '2026-09-10');
      const saved = rows.find((item) => item.id === splitParentId && item.is_parent === true);
      if (!saved?.subtransactions || saved.subtransactions.length !== 2) {
        throw new Error('Actual did not persist the complete synthetic split structure.');
      }
      return saved;
    };
    let split = await splitParent();
    if (split.amount !== -7_000 ||
        JSON.stringify(split.subtransactions?.map((item) => item.id).sort()) !== JSON.stringify([...splitChildIds].sort()) ||
        split.subtransactions?.reduce((sum, item) => sum + item.amount, 0) !== split.amount ||
        split.subtransactions?.some((item) => item.category !== expected.categoryId)) {
      throw new Error('The synthetic split baseline has missing IDs or a parent/child total mismatch.');
    }
    const changedChildren = split.subtransactions.map((child) => ({
      ...child,
      account: child.account || sourceAccount.id,
      date: child.date || split.date,
      parent_id: splitParentId,
      is_child: true,
      is_parent: false,
      ...(child.id === splitChildIds[0] ? { amount: -3_500, notes: 'Parte sintética A revisada' } : {}),
    }));
    await api.updateTransaction(splitParentId, {
      is_parent: true,
      amount: -7_500,
      subtransactions: changedChildren,
    });
    await api.sync();
    split = await splitParent();
    if (split.amount !== -7_500 ||
        JSON.stringify(split.subtransactions?.map((item) => item.id).sort()) !== JSON.stringify([...splitChildIds].sort()) ||
        split.subtransactions?.reduce((sum, item) => sum + item.amount, 0) !== split.amount ||
        split.subtransactions?.find((item) => item.id === splitChildIds[0])?.amount !== -3_500 ||
        split.subtransactions?.find((item) => item.id === splitChildIds[0])?.notes !== 'Parte sintética A revisada' ||
        split.subtransactions?.some((item) => item.category !== expected.categoryId)) {
      throw new Error('Actual did not persist the split edit without losing child IDs or parent/child balance.');
    }
    await api.updateTransaction(splitChildIds[0], { notes: 'Parte sintética A anotada parcialmente' });
    await api.sync();
    split = await splitParent();
    const partiallyUpdatedChild = split.subtransactions?.find((item) => item.id === splitChildIds[0]);
    if (split.amount !== -7_500 || !partiallyUpdatedChild || partiallyUpdatedChild.amount !== -3_500 ||
        partiallyUpdatedChild.category !== expected.categoryId || partiallyUpdatedChild.notes !== 'Parte sintética A anotada parcialmente' ||
        split.subtransactions?.reduce((sum, item) => sum + item.amount, 0) !== split.amount) {
      throw new Error('A partial child update lost its split amount/category or broke the parent/child total.');
    }
    process.stdout.write('LINKED_TRANSACTION_EDIT_OK: synthetic transfer fields, independent/synchronized dates, independent reconciliation, and split IDs/totals are verified in Actual.\n');
  } finally {
    await api.shutdown().catch(() => undefined);
  }

  // Re-download in a fresh client cache to prove the linked edits were synced to the server,
  // not just visible in the first in-memory Actual session.
  await rm(transactionVerifyCache, { recursive: true, force: true });
  await mkdir(transactionVerifyCache, { recursive: true, mode: 0o700 });
  await api.init({ dataDir: transactionVerifyCache, serverURL, ...(serverPassword ? { password: serverPassword } : {}) });
  try {
    await api.downloadBudget(expected.syncId);
    await api.sync();
    const sourceRows = await api.getTransactions(expected.accountId, '2026-09-01', '2026-09-30');
    const counterpartRows = await api.getTransactions(counterpartAccountId, '2026-09-01', '2026-09-30');
    const source = sourceRows.find((item) => item.id === sourceId);
    const counterpart = counterpartRows.find((item) => item.id === counterpartId);
    const splitRows = await api.getTransactions(expected.accountId, '2026-09-10', '2026-09-10');
    const split = splitRows.find((item) => item.id === splitParentId);
    const persistedChildIds = split?.subtransactions?.map((item) => item.id).sort() ?? [];
    const persistedTargetChild = split?.subtransactions?.find((item) => item.id === splitChildIds[0]);
    if (!source || source.amount !== -5_100 || source.date !== '2026-09-05' || source.category !== expected.categoryId || source.notes !== sharedNotes || !source.cleared ||
        !counterpart || counterpart.amount !== 5_100 || counterpart.date !== '2026-09-05' || counterpart.notes !== sharedNotes || Boolean(counterpart.cleared) ||
        !split || split.amount !== -7_500 ||
        JSON.stringify(persistedChildIds) !== JSON.stringify([...splitChildIds].sort()) ||
        split.subtransactions?.reduce((sum, item) => sum + item.amount, 0) !== split.amount ||
        persistedTargetChild?.amount !== -3_500 || persistedTargetChild.category !== expected.categoryId || persistedTargetChild.notes !== 'Parte sintética A anotada parcialmente') {
      throw new Error('A fresh Actual client could not verify linked edits after server synchronization.');
    }
    process.stdout.write('LINKED_TRANSACTION_SYNC_OK: updated transfer and split persisted after a fresh budget download.\n');
  } finally {
    await api.shutdown().catch(() => undefined);
  }
}

async function compareInheritedLinks(capture: boolean): Promise<void> {
  const expected = JSON.parse(await readFile(fixturePath, 'utf8')) as AcceptanceFixture;
  await rm(transactionVerifyCache, { recursive: true, force: true });
  await mkdir(transactionVerifyCache, { recursive: true, mode: 0o700 });
  await api.init({ dataDir: transactionVerifyCache, serverURL, ...(serverPassword ? { password: serverPassword } : {}) });
  try {
    await api.downloadBudget(expected.syncId);
    if (capture) {
      const accounts = (await api.getAccounts()).filter((item) => item.id !== expected.accountId &&
        item.name.startsWith('Cuenta sintética contraparte '));
      const rows = await api.getTransactions(expected.accountId, '2026-09-01', '2026-09-30');
      const source = rows.filter((item) => item.amount === -5_100 && item.date === '2026-09-05' && item.transfer_id);
      const split = rows.filter((item) => item.amount === -7_500 && item.date === '2026-09-10' && item.subtransactions?.length === 2);
      if (accounts.length !== 1 || source.length !== 1 || split.length !== 1) {
        throw new Error('Expected exactly one inherited transfer pair and one split in source fixture.');
      }
      const ids = { sourceId: source[0]!.id, counterpartId: source[0]!.transfer_id!,
        counterpartAccountId: accounts[0]!.id, splitParentId: split[0]!.id };
      const inventory = await readLinkedInventory(expected.accountId, ids);
      await writeFile(linkedFixturePath, JSON.stringify({ ids, inventory }) + '\n', { mode: 0o600 });
      return;
    }
    const fixture = JSON.parse(await readFile(linkedFixturePath, 'utf8')) as {
      ids: LinkedFixtureIds;
      inventory: Awaited<ReturnType<typeof readLinkedInventory>>;
    };
    const inherited = await readLinkedInventory(expected.accountId, fixture.ids);
    if (JSON.stringify(inherited) !== JSON.stringify(fixture.inventory)) {
      throw new Error('Inherited transfer or split IDs, links, dates or signed amounts changed.');
    }
    process.stdout.write('INHERITED_LINKED_INVENTORY_OK: transfer and split retained their IDs, links and amounts.\n');
  } finally {
    await api.shutdown().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const action = process.argv[2];
  if (action === 'seed') return seed();
  if (action === 'verify') return verify();
  if (action === 'transactions') return verifyLinkedTransactionEditing();
  if (action === 'migration-seed-links') {
    await verifyLinkedTransactionEditing();
    return compareInheritedLinks(true);
  }
  if (action === 'migration-verify-links') {
    await verify();
    return compareInheritedLinks(false);
  }
  throw new Error('Choose seed, verify, transactions, migration-seed-links, or migration-verify-links.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Synthetic update acceptance failed.';
    process.stderr.write('Synthetic Actual update acceptance failed: ' + message + '\n');
    process.exitCode = 1;
  });
}
