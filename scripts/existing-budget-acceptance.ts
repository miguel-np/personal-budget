import { mkdtemp, mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type * as ActualApiNamespace from '@actual-app/api';
import { ActualBudgetAdapter, createActualApiContract, type ExistingBudgetDownload, type ExistingBudgetIdentity } from '@personal-budget/actual-adapter';
import { BudgetContextManager } from '../services/api/src/budget-context.js';
import { buildApp } from '../services/api/src/app.js';
import { loadConfig } from '../services/api/src/config.js';
import { assertHardenedAcceptanceFixture } from './hardened-candidate-fixture.js';

type ExpectedLedger = {
  readonly syncId: string;
  readonly accountId: string;
  readonly transactions: readonly { readonly id: string; readonly date: string; readonly amount: number }[];
};

function exactTransactions(rows: readonly { readonly id: string; readonly date: string; readonly amount: number }[]) {
  return JSON.stringify(rows.map(({ id, date, amount }) => ({ id, date, amount })).sort((a, b) => a.id.localeCompare(b.id)));
}

type AcceptanceApp = Awaited<ReturnType<typeof buildApp>>;
type ObservedCalls = () => { downloads: number; loads: number; syncs: number };

async function reviewedSelection(app: AcceptanceApp, context: BudgetContextManager, name: string, calls: ObservedCalls): Promise<{ key: string; reviewToken: string }> {
  const empty = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
  if (empty.statusCode !== 200 || empty.json().data.length !== 0 || context.hasActiveBudget) throw new Error('Attachment fixture cache is not pristine.');
  const inventory = await app.inject({ method: 'GET', url: '/api/v1/budgets/existing' });
  const data = inventory.json().data;
  if (inventory.statusCode !== 200 || data.length !== 1 || data[0]?.name !== name || data[0].encrypted !== false ||
      typeof data[0].key !== 'string' || !/^[a-f0-9]{64}$/u.test(data[0].key) || Object.keys(data[0]).sort().join(',') !== 'encrypted,key,name') throw new Error('Remote budget was not exposed as an opaque selection.');
  const key: string = data[0].key;
  const review = await app.inject({ method: 'POST', url: '/api/v1/budgets/existing/preview', payload: { key } });
  if (review.statusCode !== 200 || review.json().data?.name !== name || typeof review.json().data?.reviewToken !== 'string' ||
      calls().downloads !== 0 || calls().loads !== 0 || context.hasActiveBudget) throw new Error('Discovery or review activated a remote budget.');
  return { key, reviewToken: review.json().data.reviewToken };
}

async function attachReviewed(app: AcceptanceApp, context: BudgetContextManager, review: { key: string; reviewToken: string }, calls: ObservedCalls, assertLedger: (context: BudgetContextManager) => Promise<void>): Promise<void> {
  const payload = { ...review, confirmed: true };
  const receipt = await app.inject({ method: 'POST', url: '/api/v1/budgets/existing', payload });
  if (receipt.statusCode !== 201 || receipt.json().data?.key !== review.key || receipt.json().data?.active !== true ||
      calls().downloads !== 2 || calls().loads !== 1 || !context.hasActiveBudget) throw new Error('Existing budget attachment was not independently verified and activated.');
  await assertLedger(context);
  if ((await app.inject({ method: 'POST', url: '/api/v1/budgets/existing', payload })).statusCode !== 409 ||
      calls().downloads !== 2 || calls().loads !== 1) throw new Error('Existing budget attachment could be replayed.');
}

async function reopenAttached(app: AcceptanceApp, context: BudgetContextManager, key: string, calls: ObservedCalls, assertLedger: (context: BudgetContextManager) => Promise<void>): Promise<void> {
  const listing = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
  if (listing.statusCode !== 200 || listing.json().data.length !== 1 || listing.json().data[0]?.key !== key ||
      listing.json().data[0]?.active !== false || context.hasActiveBudget || calls().downloads !== 2 || calls().loads !== 1) throw new Error('Attachment was automatically reopened.');
  const selection = await app.inject({ method: 'POST', url: '/api/v1/budgets/active', payload: { key } });
  if (selection.statusCode !== 200 || !context.hasActiveBudget || calls().downloads !== 2 || calls().loads !== 2) throw new Error('Explicit local reopen did not verify the attachment.');
  await assertLedger(context);
}

async function refuseImplicitReload(createAdapter: (id?: string, dir?: string) => ActualBudgetAdapter, directory: string, expected: ExistingBudgetDownload, calls: ObservedCalls): Promise<void> {
  const before = JSON.stringify(calls());
  const candidate = createAdapter(expected.syncId, directory);
  let rejected = false;
  try { await candidate.verifyExistingBudgetReadback(expected); }
  catch { rejected = true; }
  finally { await candidate.closeWithoutBudgetSync(); }
  if (!rejected || JSON.stringify(calls()) !== before) throw new Error('Unverified local cache attempted a download, load or synchronization.');
}

async function verifyNegativeCacheWitness(base: string, cacheDirectory: string, stateDirectory: string, identity: ExistingBudgetIdentity,
  createAdapter: (id?: string, dir?: string) => ActualBudgetAdapter, calls: ObservedCalls): Promise<void> {
  const marker = JSON.parse(await readFile(join(stateDirectory, '.first-budget-creation.json'), 'utf8')) as {
    version?: unknown; status?: unknown; localId?: unknown; currency?: unknown;
  };
  const names = await readdir(cacheDirectory);
  if (marker.version !== 2 || marker.status !== 'completed' || marker.currency !== 'EUR' || typeof marker.localId !== 'string' ||
      names.length !== 1 || names[0] !== marker.localId) throw new Error('Verified canonical local identity and currency were not persisted.');
  const expected = { ...identity, localId: marker.localId, currency: 'EUR' };
  const empty = await mkdtemp(join(base, 'empty-cache-'));
  await refuseImplicitReload(createAdapter, empty, expected, calls);
  const different = await mkdtemp(join(base, 'different-cache-'));
  const stage = createAdapter(undefined, different);
  let downloaded: ExistingBudgetDownload;
  try { downloaded = await stage.downloadExistingBudget(identity); }
  finally { await stage.closeWithoutBudgetSync(); }
  if (downloaded.localId === expected.localId) throw new Error('Independent SDK cache reused the same local ID.');
  await refuseImplicitReload(createAdapter, different, expected, calls);
}

/** Exercised only on the already-guarded synthetic hardened server after
 * the first budget and its transactions have been seeded. */
export async function verifyExistingBudgetAcceptance(root: string, name: string, expected: ExpectedLedger): Promise<void> {
  const { directory, sdkUrl } = await assertHardenedAcceptanceFixture(root);
  const sdk = await import(sdkUrl) as typeof ActualApiNamespace;
  const password = process.env.ACTUAL_SERVER_PASSWORD;
  if (!password) throw new Error('Synthetic attachment requires a fixture password.');
  const serverURL = 'http://127.0.0.1:5006';
  const base = await mkdtemp(join(directory, 'existing-budget-acceptance-'));
  const cacheDirectory = join(base, 'cache'), stateDirectory = join(base, 'state'), legacyStateDirectory = cacheDirectory;
  // Match local-api-runtime's production alias; no separate legacy state.
  await mkdir(cacheDirectory, { mode: 0o700 });
  const inventoryDirectory = join(base, 'inventory');
  await mkdir(inventoryDirectory, { mode: 0o700 });
  const remoteInventory = async () => {
    const client = createActualApiContract(sdk);
    await client.init({ dataDir: inventoryDirectory, serverURL, password });
    try {
      await client.verifySingleUserServer!();
      return await client.getRemoteBudgets!();
    } finally { await client.shutdownWithoutBudgetSync!(); }
  };
  const initial = await remoteInventory();
  if (initial.length !== 1 || initial[0]?.name !== name || initial[0]?.groupId !== expected.syncId ||
      initial[0].deleted || initial[0].encryptKeyId !== null) throw new Error('Synthetic remote budget identity could not be verified.');
  let downloads = 0, loads = 0, syncs = 0;
  const contextOptions = {
    serverURL, password, cacheDirectory, stateDirectory, legacyStateDirectory,
    createAdapter: (budgetId?: string, dataDir = cacheDirectory) => {
      const client = createActualApiContract(sdk);
      const download = client.downloadBudget;
      client.downloadBudget = async id => { downloads += 1; await download(id); };
      const load = client.loadBudget;
      if (!load) throw new Error('Pinned SDK exact local load unavailable.');
      client.loadBudget = async id => { loads += 1; await load(id); };
      const sync = client.sync;
      client.sync = async () => { syncs += 1; await sync(); };
      return new ActualBudgetAdapter({ serverURL, password, dataDir, ...(budgetId ? { budgetId } : {}) }, client);
    },
  };
  const config = loadConfig({
    NODE_ENV: 'test', ACTUAL_SERVER_URL: serverURL, ACTUAL_SERVER_PASSWORD: password,
    ACTUAL_DATA_DIR: cacheDirectory, APP_STATE_DIR: stateDirectory, BUDGET_CURRENCY: 'EUR',
    AI_ENABLED: 'false', WEB_SEARCH_ENABLED: 'false',
  });
  const appFor = (context: BudgetContextManager) => buildApp({
    repository: context.repository, config: { ...config, get actualDataDir() { return context.getStateDirectory(); } },
    budgetContext: context, logger: false,
  });
  const assertLedger = async (context: BudgetContextManager) => {
    const accounts = await context.repository.listAccounts();
    const setup = await context.getSetupInfo();
    if (setup.actualDefaultCurrencyCode !== 'EUR' || accounts.length !== 1 || accounts[0]?.id !== expected.accountId ||
        exactTransactions(await context.repository.listTransactions(expected.accountId, '2026-01-01', '2026-01-31')) !== exactTransactions(expected.transactions)) {
      throw new Error('Attached synthetic budget ledger differs from its seeded identity.');
    }
  };
  const context = new BudgetContextManager(contextOptions);
  await context.initialize();
  const app = await appFor(context);
  let key: string;
  try {
    const review = await reviewedSelection(app, context, name, () => ({ downloads, loads, syncs }));
    key = review.key;
    await attachReviewed(app, context, review, () => ({ downloads, loads, syncs }), assertLedger);
  } finally { try { await app.close(); } finally { await context.close(); } }
  const reopened = new BudgetContextManager(contextOptions);
  await reopened.initialize();
  const next = await appFor(reopened);
  try {
    await reopenAttached(next, reopened, key, () => ({ downloads, loads, syncs }), assertLedger);
  } finally { try { await next.close(); } finally { await reopened.close(); } }
  await verifyNegativeCacheWitness(base, cacheDirectory, stateDirectory, {
    cloudFileId: initial[0].fileId, syncId: initial[0].groupId, name,
  }, contextOptions.createAdapter, () => ({ downloads, loads, syncs }));
  if (JSON.stringify(await remoteInventory()) !== JSON.stringify(initial)) throw new Error('The original synthetic server budget inventory changed.');
  process.stdout.write('ACTUAL_EXISTING_BUDGET_CONNECTION_OK: explicit review, independent download, preserved ledger, no replay, exact local reopen and absent/mismatched cache refusal.\n');
}
