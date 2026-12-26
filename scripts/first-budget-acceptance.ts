import { join } from 'node:path';
import type * as ActualApiNamespace from '@actual-app/api';
import { mkdir } from 'node:fs/promises';
import { ActualBudgetAdapter, createActualApiContract } from '../services/actual-adapter/src/index.js';
import { BudgetContextManager } from '../services/api/src/budget-context.js';
import { buildApp } from '../services/api/src/app.js';
import { loadConfig } from '../services/api/src/config.js';
import { assertHardenedAcceptanceFixture } from './hardened-candidate-fixture.js';
import { firstBudgetAcceptanceDiagnostics, syntheticFirstBudgetIntentEvidence } from './first-budget-acceptance-diagnostics.js';
import { withNativeRunImportPersistence } from './first-budget-acceptance-sdk.js';

type SDK = typeof ActualApiNamespace;

function readToken(response: { statusCode: number; json(): unknown }, name: string): string {
  const result = response.json() as { data?: { name?: unknown; currency?: unknown; reviewToken?: unknown } };
  if (response.statusCode !== 200 || result.data?.name !== name || result.data.currency !== 'EUR' ||
      typeof result.data.reviewToken !== 'string') throw new Error('First budget review was not verified.');
  return result.data.reviewToken;
}

function receiptErrorCode(response: { json(): unknown }): string {
  const result = response.json() as { error?: { code?: unknown } };
  const code = result?.error?.code;
  return typeof code === 'string' && [
    'BUDGET_CREATION_NOT_EMPTY', 'BUDGET_CREATION_UNAVAILABLE', 'BUDGET_CREATION_PENDING',
    'BUDGET_CREATION_UNCERTAIN', 'BUDGET_CREATION_REVIEW_REQUIRED',
  ].includes(code) ? code : 'OTHER';
}

function requireCreationReceipt(response: { statusCode: number; json(): unknown }, name: string): string {
  const result = response.json() as { data?: { name?: unknown; active?: unknown; key?: unknown }; movementContext?: unknown };
  if (response.statusCode !== 201 || result.data?.name !== name || result.data.active !== true ||
      typeof result.data.key !== 'string' || typeof result.movementContext !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(result.movementContext)) throw new Error('First budget creation was not confirmed after the independent download.');
  return result.data.key;
}

/** Called only inside existing guarded, fresh, bootstrapped native fixture seed. */
export async function verifyFirstBudgetAcceptance(root: string): Promise<void> {
  const { directory, sdkUrl } = await assertHardenedAcceptanceFixture(root);
  const sdk = await import(sdkUrl) as SDK;
  const password = process.env.ACTUAL_SERVER_PASSWORD;
  if (!password) throw new Error('Synthetic first-budget acceptance requires a fixture password.');
  const cacheDirectory = join(directory, 'seed-cache');
  const name = 'Personal Budget Synthetic Update Acceptance';
  const stateDirectory = join(directory, 'first-budget-app-state');
  const legacyStateDirectory = join(directory, 'first-budget-legacy');
  await mkdir(stateDirectory, { mode: 0o700 });
  await mkdir(legacyStateDirectory, { mode: 0o700 });
  const serverURL = 'http://127.0.0.1:5006';
  const diagnostics = firstBudgetAcceptanceDiagnostics(name, 'EUR');
  const context = new BudgetContextManager({
    serverURL, password, cacheDirectory, stateDirectory, legacyStateDirectory,
    createAdapter: (budgetId, dataDir = cacheDirectory) => new ActualBudgetAdapter({
      serverURL, password, dataDir, ...(budgetId ? { budgetId } : {}),
    }, diagnostics.observe(withNativeRunImportPersistence(createActualApiContract(sdk)))),
  });
  await context.initialize();
  const config = loadConfig({
    NODE_ENV: 'test', ACTUAL_SERVER_URL: serverURL, ACTUAL_SERVER_PASSWORD: password,
    ACTUAL_DATA_DIR: cacheDirectory, APP_STATE_DIR: stateDirectory, BUDGET_CURRENCY: 'EUR',
    AI_ENABLED: 'false', WEB_SEARCH_ENABLED: 'false',
  });
  const app = await buildApp({ repository: context.repository, config: { ...config, get actualDataDir() { return context.getStateDirectory(); } }, budgetContext: context, logger: false });
  try {
    const initial = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
    if (initial.statusCode !== 200 || initial.json().data.length !== 0 || context.hasActiveBudget) throw new Error('First budget fixture must start without any selected budget.');
    const preview = await app.inject({ method: 'POST', url: '/api/v1/budgets/preview', payload: { name } });
    const reviewToken = readToken(preview, name);
    // The guarded review also verifies the canonical password ADMIN inventory
    // is empty before the first Personal Budget write.
    console.log('ACTUAL_FRESH_BOOTSTRAP_EMPTY_INVENTORY_OK');
    const payload = { name, reviewToken, confirmed: true };
    const created = await app.inject({ method: 'POST', url: '/api/v1/budgets', payload });
    let key: string;
    try { key = requireCreationReceipt(created, name); }
    catch (error) {
      // Only a guarded, disposable native fixture can reach this observer.
      // No response body, identifiers, names, balances or raw errors are logged.
      const intent = await syntheticFirstBudgetIntentEvidence(stateDirectory);
      process.stderr.write('SYNTHETIC_FIRST_BUDGET_STAGE: ' + JSON.stringify({
        receiptStatus: created.statusCode, receiptCode: receiptErrorCode(created), intent, stages: diagnostics.snapshot(),
      }) + '\n');
      throw error;
    }
    if (!context.hasActiveBudget) throw new Error('The verified new budget is not active.');
    const after = await app.inject({ method: 'GET', url: '/api/v1/budgets' });
    const list = after.json().data;
    if (after.statusCode !== 200 || list.length !== 1 || list[0]?.key !== key || list[0]?.active !== true) throw new Error('First budget is not the unique active budget.');
    const accounts = await app.inject({ method: 'GET', url: '/api/v1/accounts' });
    if (accounts.statusCode !== 200 || accounts.json().data.length !== 0 || (await context.getSetupInfo()).actualDefaultCurrencyCode !== 'EUR') throw new Error('First budget does not have confirmed empty accounts and the reviewed currency.');
    if ((await app.inject({ method: 'POST', url: '/api/v1/budgets', payload })).statusCode !== 409 ||
        (await app.inject({ method: 'POST', url: '/api/v1/budgets/preview', payload: { name } })).statusCode !== 409) throw new Error('First budget creation could be replayed.');
    process.stdout.write('SYNTHETIC_FIRST_BUDGET_OK: unique verified first budget, independent download, currency, no replay.\n');
  } finally { try { await app.close(); } finally { await context.close(); } }
}
