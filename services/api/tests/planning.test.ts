import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BudgetAccount, BudgetCategory, BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import { ActualBudgetAdapter, type ActualApiContract } from '@personal-budget/actual-adapter';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/config.js';

const accounts: readonly BudgetAccount[] = [
  { id: 'account-1', name: 'Cuenta corriente', currencyCode: 'EUR', closed: false, offBudget: false, currentBalanceMinor: 250_000 },
];
const categories: readonly BudgetCategory[] = [
  { id: 'salary', name: 'Salario', groupId: 'income', isIncome: true },
  { id: 'food', name: 'Alimentación', groupId: 'spend', isIncome: false },
];
function futureMonth(months: number, day = 15): string {
  const now = new Date();
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, 1));
  date.setUTCDate(Math.min(day, new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()));
  return date.toISOString().slice(0, 10);
}
const historicalTransactions: readonly BudgetTransaction[] = [
  { id: 'income-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-01', amount: 200_000, category: 'salary' },
  { id: 'expense-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-02', amount: -30_000, category: 'food' },
  { id: 'transfer-1', account: 'account-1', currencyCode: 'EUR', date: '2026-10-03', amount: -10_000, transfer_id: 'transfer-counterpart' },
];
const openApps: Array<{ close: () => Promise<void> }> = [];
const temporaryDirectories: string[] = [];

function createRepository(overrides: Partial<BudgetRepository> = {}): BudgetRepository {
  return {
    isConfigured: true,
    listAccounts: vi.fn(async () => accounts),
    listCategories: vi.fn(async () => categories),
    listTransactions: vi.fn(async () => historicalTransactions),
    updateTransaction: vi.fn(async () => undefined),
    updateTransactionSafely: vi.fn(async () => ({ persisted: true, verified: true })),
    updateTransactionCategory: vi.fn(async () => undefined),
    updateTransactionCategoriesBatch: vi.fn(async () => ({ requested: 0, updatedTransactionIds: [], persisted: true })),
    ...overrides,
  };
}
function appConfig(dataDirectory: string): AppConfig {
  return {
    environment: 'test', host: '127.0.0.1', port: 3000,
    apiMaxInFlightRequests: 96, logLevel: 'silent',
    actualServerURL: 'http://127.0.0.1:5006', actualDataDir: dataDirectory,
    ollamaBaseURL: 'http://127.0.0.1:11434', aiEnabled: false, aiCategoryClassificationEnabled: false, aiCategoryClassificationIncludePayee: true, ollamaTimeoutMs: 120_000, aiMaxContextChars: 4_000,
    webSearchEnabled: false, webSearchBaseURL: 'http://127.0.0.1:8080', webSearchTimeoutMs: 8_000,
    webSearchMaxResults: 5, webSearchMaxQueryChars: 300, webSearchMaxResponseBytes: 131_072,
    budgetCurrency: 'EUR', allowedOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
  };
}
async function createTestApp(directory: string, repository: BudgetRepository = createRepository()) {
  const app = await buildApp({ repository, config: appConfig(directory), logger: false });
  openApps.push(app);
  return app;
}
function validGoal(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Fondo de emergencia',
    targetAmountMinor: 1_000_000,
    initialAmountMinor: 100_000,
    monthlyContributionMinor: 50_000,
    targetDate: futureMonth(6, 31),
    monthlyIncomeMinor: null,
    monthlyExpenseMinor: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'));
});

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('local planning API', () => {
  it('returns an empty local planning model without writing to Actual', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const repository = createRepository();
    const app = await createTestApp(directory, repository);
    const response = await app.inject({ method: 'GET', url: '/api/v1/planning' });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      currency: 'EUR', goals: [], commitments: [], calendarItems: [],
      accountScope: { mode: 'all', label: expect.stringContaining('Todas las cuentas abiertas') },
    });
    expect(response.json().data.history.monthlyHistory).toHaveLength(12);
    expect(repository.updateTransaction).not.toHaveBeenCalled();
    expect(repository.updateTransactionSafely).not.toHaveBeenCalled();
    expect(repository.updateTransactionCategory).not.toHaveBeenCalled();
    expect(repository.updateTransactionCategoriesBatch).not.toHaveBeenCalled();
  });

  it('persists a validated goal locally and recalculates it after a new app instance reads the file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const repository = createRepository();
    const app = await createTestApp(directory, repository);
    const create = await app.inject({ method: 'POST', url: '/api/v1/planning/goals', payload: validGoal() });
    expect(create.statusCode).toBe(201);
    const id = create.json().data.id as string;
    expect(create.json().data).toMatchObject({ name: 'Fondo de emergencia', currency: 'EUR', status: 'active', scope: { mode: 'all' } });

    const secondApp = await createTestApp(directory, repository);
    const read = await secondApp.inject({ method: 'GET', url: '/api/v1/planning' });
    expect(read.statusCode).toBe(200);
    const saved = read.json().data.goals.find((goal: { id: string }) => goal.id === id);
    expect(saved).toBeDefined();
    expect(saved.projection.isEstimate).toBe(true);
    expect(saved.projection.monthlyProjection).toHaveLength(6);
    expect(saved.projection.assumptions.some((assumption: string) => assumption.includes('no se aplica interés'))).toBe(true);
    expect(repository.updateTransaction).not.toHaveBeenCalled();
    expect(repository.updateTransactionSafely).not.toHaveBeenCalled();
    expect(repository.updateTransactionCategory).not.toHaveBeenCalled();
  });



  it('compares custom scenario inputs without overwriting the saved goal', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const app = await createTestApp(directory);
    const created = await app.inject({ method: 'POST', url: '/api/v1/planning/goals', payload: validGoal() });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id as string;

    const simulation = await app.inject({
      method: 'POST', url: '/api/v1/planning/goals/' + id + '/simulate',
      payload: { monthlyContributionMinor: 120_000, monthlyIncomeMinor: 300_000, monthlyExpenseMinor: 80_000 },
    });
    expect(simulation.statusCode).toBe(200);
    expect(simulation.json().data).toMatchObject({
      saved: false, label: 'Escenario personalizado (no guardado)',
      inputs: { monthlyContributionMinor: 120_000, monthlyIncomeMinor: 300_000, monthlyExpenseMinor: 80_000 },
    });
    expect(simulation.json().data.projection.isEstimate).toBe(true);

    const read = await app.inject({ method: 'GET', url: '/api/v1/planning' });
    const saved = read.json().data.goals.find((goal: { id: string }) => goal.id === id);
    expect(saved.monthlyContributionMinor).toBe(50_000);
    expect(saved.monthlyIncomeMinor).toBeNull();
    expect(saved.monthlyExpenseMinor).toBeNull();
  });


  it('compares custom scenario inputs without overwriting the saved goal', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const app = await createTestApp(directory);
    const created = await app.inject({ method: 'POST', url: '/api/v1/planning/goals', payload: validGoal() });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id as string;

    const simulation = await app.inject({
      method: 'POST', url: '/api/v1/planning/goals/' + id + '/simulate',
      payload: { monthlyContributionMinor: 120_000, monthlyIncomeMinor: 300_000, monthlyExpenseMinor: 80_000 },
    });
    expect(simulation.statusCode).toBe(200);
    expect(simulation.json().data).toMatchObject({
      saved: false, label: 'Escenario personalizado (no guardado)',
      inputs: { monthlyContributionMinor: 120_000, monthlyIncomeMinor: 300_000, monthlyExpenseMinor: 80_000 },
    });
    expect(simulation.json().data.projection.isEstimate).toBe(true);

    const read = await app.inject({ method: 'GET', url: '/api/v1/planning' });
    const saved = read.json().data.goals.find((goal: { id: string }) => goal.id === id);
    expect(saved.monthlyContributionMinor).toBe(50_000);
    expect(saved.monthlyIncomeMinor).toBeNull();
    expect(saved.monthlyExpenseMinor).toBeNull();
  });

  it('supports editing, pausing, resuming and deleting a savings goal', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const app = await createTestApp(directory);
    const created = await app.inject({ method: 'POST', url: '/api/v1/planning/goals', payload: validGoal() });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id as string;

    const updated = await app.inject({
      method: 'PUT', url: '/api/v1/planning/goals/' + id,
      payload: validGoal({ name: 'Fondo revisado', targetAmountMinor: 1_500_000 }),
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data).toMatchObject({ id, name: 'Fondo revisado', targetAmountMinor: 1_500_000 });

    const paused = await app.inject({ method: 'PATCH', url: '/api/v1/planning/goals/' + id + '/status', payload: { status: 'paused' } });
    expect(paused.statusCode).toBe(200);
    const readPaused = await app.inject({ method: 'GET', url: '/api/v1/planning' });
    expect(readPaused.json().data.goals.find((goal: { id: string }) => goal.id === id).projection).toBeNull();

    const resumed = await app.inject({ method: 'PATCH', url: '/api/v1/planning/goals/' + id + '/status', payload: { status: 'active' } });
    expect(resumed.statusCode).toBe(200);
    const deleted = await app.inject({ method: 'DELETE', url: '/api/v1/planning/goals/' + id });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json().data.deleted).toBe(true);
  });

  it('creates, expands, pauses, resumes and deletes commitments without importing them into Actual', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const repository = createRepository();
    const app = await createTestApp(directory, repository);
    const date = futureMonth(1);
    const create = await app.inject({
      method: 'POST', url: '/api/v1/planning/commitments',
      payload: { title: 'Seguro anual', amountMinor: 45_000, date, direction: 'expense', frequency: 'yearly', notes: 'Manual' },
    });
    expect(create.statusCode).toBe(201);
    const commitmentId = create.json().data.id as string;

    const agenda = await app.inject({ method: 'GET', url: '/api/v1/planning?month=' + date.slice(0, 7) });
    expect(agenda.statusCode).toBe(200);
    expect(agenda.json().data.calendarItems).toContainEqual(expect.objectContaining({
      source: 'manual_commitment', title: 'Seguro anual', date, amountMinor: 45_000, direction: 'expense',
    }));

    const paused = await app.inject({ method: 'PATCH', url: '/api/v1/planning/commitments/' + commitmentId + '/status', payload: { status: 'paused' } });
    expect(paused.statusCode).toBe(200);
    const pausedAgenda = await app.inject({ method: 'GET', url: '/api/v1/planning?month=' + date.slice(0, 7) });
    expect(pausedAgenda.json().data.calendarItems.some((item: { id: string }) => item.id.startsWith(commitmentId + '@'))).toBe(false);

    const resumed = await app.inject({ method: 'PATCH', url: '/api/v1/planning/commitments/' + commitmentId + '/status', payload: { status: 'active' } });
    expect(resumed.statusCode).toBe(200);
    const deleted = await app.inject({ method: 'DELETE', url: '/api/v1/planning/commitments/' + commitmentId });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json().data.deleted).toBe(true);
    expect(repository.updateTransaction).not.toHaveBeenCalled();
    expect(repository.updateTransactionSafely).not.toHaveBeenCalled();
  });

  it('can require that commitment writes match the current accounts and currency without changing legacy clients', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-commitment-context-'));
    temporaryDirectories.push(directory);
    const repository = createRepository();
    const app = await createTestApp(directory, repository);
    const base = '/api/v1/planning/commitments';
    const record = { title: 'Pago sintético', amountMinor: 36_000, date: futureMonth(1), direction: 'expense', frequency: 'yearly' };
    const original = { currency: 'EUR', scope: { mode: 'all', accountIds: [] } };
    const legacy = await app.inject({ method: 'POST', url: base, payload: record });
    expect(legacy.statusCode).toBe(201);
    const id = legacy.json().data.id as string;
    const url = base + '/' + id;
    const legacyEdit = await app.inject({ method: 'PUT', url, payload: { ...record, title: 'Edición compatible' } });
    expect(legacyEdit.statusCode).toBe(200);
    const matching = await app.inject({ method: 'POST', url: base, payload: { ...record, expectedContext: original } });
    expect(matching.statusCode).toBe(201);
    expect(matching.json().data).not.toHaveProperty('expectedContext');

    const accountChange = await app.inject({ method: 'PUT', url: '/api/v1/preferences/accounts',
      payload: { mode: 'selected', accountIds: ['account-1'] } });
    const currencyChange = await app.inject({ method: 'PUT', url: '/api/v1/preferences/currency',
      payload: { displayCurrency: 'USD', accountCurrencyOverrides: {}, exchangeRates: [] } });
    expect([accountChange.statusCode, currencyChange.statusCode]).toEqual([200, 200]);

    const current = { currency: 'USD', scope: { mode: 'selected', accountIds: ['account-1'] } };
    const path = join(directory, 'planning-data.json');
    const before = await readFile(path);
    for (const expectedContext of [{ ...current, scope: original.scope }, { ...current, currency: original.currency }]) {
      for (const [method, target] of [['POST', base], ['PUT', url]] as const) {
        const denied = await app.inject({ method, url: target, payload: { ...record, expectedContext } });
        expect(denied.statusCode).toBe(409);
        expect(denied.json()).toEqual({ error: {
          code: 'PLANNING_CONTEXT_CHANGED',
          message: 'Han cambiado las cuentas o la divisa del análisis. No se ha guardado el compromiso.',
        } });
        expect(await readFile(path)).toEqual(before);
      }
    }

    const compatible = await app.inject({ method: 'PUT', url, payload: { ...record, expectedContext: current } });
    expect(compatible.statusCode).toBe(200);
    expect(compatible.json().data).toMatchObject({ id, amountMinor: 36_000, ...current });
    expect(compatible.json().data).not.toHaveProperty('expectedContext');
    expect(repository.updateTransaction).not.toHaveBeenCalled();
    expect(repository.updateTransactionSafely).not.toHaveBeenCalled();
  });

  it('rejects invalid amounts, dates, unknown fields, and one-off commitments dated in the past', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const app = await createTestApp(directory);
    const badAmount = await app.inject({
      method: 'POST', url: '/api/v1/planning/goals', payload: validGoal({ targetAmountMinor: 12.5 }),
    });
    expect(badAmount.statusCode).toBe(400);

    const badDate = await app.inject({
      method: 'POST', url: '/api/v1/planning/goals', payload: validGoal({ targetDate: '2026-02-30' }),
    });
    expect(badDate.statusCode).toBe(400);

    const unknownField = await app.inject({
      method: 'POST', url: '/api/v1/planning/goals', payload: validGoal({ writeToActual: true }),
    });
    expect(unknownField.statusCode).toBe(400);

    const pastCommitment = await app.inject({
      method: 'POST', url: '/api/v1/planning/commitments',
      payload: { title: 'Pago ya vencido', amountMinor: 100, date: '2020-01-01', direction: 'expense', frequency: 'once' },
    });
    expect(pastCommitment.statusCode).toBe(400);
  });

  it('requires explicit confirmation to clear local planning data and leaves unrelated preferences alone', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const app = await createTestApp(directory);
    const create = await app.inject({ method: 'POST', url: '/api/v1/planning/goals', payload: validGoal() });
    expect(create.statusCode).toBe(201);
    const debt = await app.inject({
      method: 'POST', url: '/api/v1/planning/debts',
      payload: { name: 'Deuda sintética', currency: 'EUR', balanceMinor: 25_000, annualAprBps: 1_200, minimumPaymentMinor: 1_000 },
    });
    expect(debt.statusCode).toBe(201);

    const rejected = await app.inject({ method: 'POST', url: '/api/v1/planning/reset', payload: { confirmation: 'yes' } });
    expect(rejected.statusCode).toBe(400);
    const reset = await app.inject({ method: 'POST', url: '/api/v1/planning/reset', payload: { confirmation: 'DELETE_PLANNING_DATA' } });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().data).toEqual({ deleted: true, goals: 0, commitments: 0, debts: 0 });
    const read = await app.inject({ method: 'GET', url: '/api/v1/planning' });
    expect(read.json().data.goals).toEqual([]);
    const readDebts = await app.inject({ method: 'GET', url: '/api/v1/planning/debts' });
    expect(readDebts.json().data.debts).toEqual([]);
    const appPreferences = await app.inject({ method: 'GET', url: '/api/v1/preferences/app' });
    expect(appPreferences.statusCode).toBe(200);
    expect(appPreferences.json().data).toMatchObject({theme:'system',locale:'es-ES'});
  });


  it('allows an explicit reset to clear a corrupt planning file without touching app preferences', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    await writeFile(join(directory, 'planning-data.json'), '{"version":1,"goals":[', { mode: 0o600 });
    const app = await createTestApp(directory);
    const denied = await app.inject({ method: 'POST', url: '/api/v1/planning/reset', payload: { confirmation: 'yes' } });
    expect(denied.statusCode).toBe(400);

    const reset = await app.inject({ method: 'POST', url: '/api/v1/planning/reset', payload: { confirmation: 'DELETE_PLANNING_DATA' } });
    expect(reset.statusCode).toBe(200);
    const read = await app.inject({ method: 'GET', url: '/api/v1/planning' });
    expect(read.statusCode).toBe(200);
    expect(read.json().data.goals).toEqual([]);
    expect(read.json().data.commitments).toEqual([]);
  });

  it('suspends projections when the saved account scope or analysis currency changes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const app = await createTestApp(directory);
    const create = await app.inject({ method: 'POST', url: '/api/v1/planning/goals', payload: validGoal() });
    const id = create.json().data.id as string;
    const scopeUpdate = await app.inject({
      method: 'PUT', url: '/api/v1/preferences/accounts',
      payload: { mode: 'selected', accountIds: ['account-1'] },
    });
    expect(scopeUpdate.statusCode).toBe(200);
    const currencyUpdate = await app.inject({
      method: 'PUT', url: '/api/v1/preferences/currency',
      payload: { displayCurrency: 'USD', accountCurrencyOverrides: {}, exchangeRates: [] },
    });
    expect(currencyUpdate.statusCode).toBe(200);

    const read = await app.inject({ method: 'GET', url: '/api/v1/planning' });
    expect(read.statusCode).toBe(200);
    const goal = read.json().data.goals.find((item: { id: string }) => item.id === id);
    expect(goal.scopeMatches).toBe(false);
    expect(goal.currencyMatches).toBe(false);
    expect(goal.projection).toBeNull();
    expect(goal.planningWarnings.join(' ')).toContain('ámbito de cuentas guardado ha cambiado');
    expect(goal.planningWarnings.join(' ')).toContain('divisa de análisis ha cambiado');
  });

  it('shows future-dated Actual transactions separately from manual commitments', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const nextDate = futureMonth(1);
    const repository = createRepository({
      listTransactions: vi.fn(async () => [
        ...historicalTransactions,
        { id: 'actual-future-1', account: 'account-1', currencyCode: 'EUR', date: nextDate, amount: -15_000, category: 'food', payee_name: 'Factura real' },
        { id: 'actual-future-transfer', account: 'account-1', currencyCode: 'EUR', date: nextDate, amount: -20_000, transfer_id: 'future-transfer' },
      ]),
    });
    const app = await createTestApp(directory, repository);
    const result = await app.inject({ method: 'GET', url: '/api/v1/planning?month=' + nextDate.slice(0, 7) });
    expect(result.statusCode).toBe(200);
    expect(result.json().data.calendarItems).toContainEqual(expect.objectContaining({
      source: 'actual_transaction', title: 'Factura real', date: nextDate, amountMinor: 15_000, direction: 'expense',
    }));
    expect(result.json().data.calendarItems.some((item: { id: string }) => item.id === 'actual:actual-future-transfer')).toBe(false);
  });

  it('keeps recurring dates and candidates without substituting the display currency', async () => {
    vi.setSystemTime(new Date('2026-03-20T12:00:00.000Z'));
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const dates = ['2025-12-15', '2026-01-12', '2026-02-09', '2026-03-09'];
    const api: ActualApiContract = {
      init: vi.fn(async () => undefined), downloadBudget: vi.fn(async () => undefined),
      sync: vi.fn(async () => undefined), shutdown: vi.fn(async () => undefined),
      getAccounts: vi.fn(async () => [{ id: 'unknown', name: 'Cuenta sintética sin divisa' }, { id: 'known', name: 'Cuenta sintética en euros', currency: 'EUR' }]),
      getCategories: vi.fn(async () => [{ id: 'food', name: 'Alimentación', group_id: 'spend' }]),
      getTransactions: vi.fn(async (account, startDate, endDate) => dates.filter((date) => date >= startDate && date <= endDate).map((date, index) => ({
        id: account + '-' + index, account, date, category: 'food',
        amount: account === 'unknown' ? -1_200 : -2_400,
        payee_name: account === 'unknown' ? 'Patrón sin divisa' : 'Patrón en euros',
      }))),
      importTransactions: vi.fn(async () => ({ errors: [], added: [], updated: [] })),
      updateTransaction: vi.fn(async () => undefined),
    };
    const repository = new ActualBudgetAdapter({ serverURL: 'http://127.0.0.1:5006', dataDir: directory, budgetId: 'synthetic-budget' }, api);
    openApps.push(repository);
    const app = await buildApp({ repository, config: { ...appConfig(directory), budgetCurrency: 'GBP' }, logger: false });
    openApps.push(app);

    const result = await app.inject({ method: 'GET', url: '/api/v1/planning?month=2026-04' });
    expect(result.statusCode).toBe(200);
    const data = result.json().data;
    expect(data.currency).toBe('GBP');
    expect(data.accountScope.accountIds).toEqual(['unknown', 'known']);
    expect(data.calendarItems).toHaveLength(2);
    expect(data.calendarItems).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'recurring_candidate', accountId: 'unknown', date: '2026-04-06', amountMinor: 1200, currency: null }),
      expect.objectContaining({ source: 'recurring_candidate', accountId: 'known', date: '2026-04-06', amountMinor: 2400, currency: 'EUR' }),
    ]));
    expect(data.commitments).toEqual([]);
    expect(api.importTransactions).not.toHaveBeenCalled();
    expect(api.updateTransaction).not.toHaveBeenCalled();
  });

  it('rejects malformed month filters and unknown record identifiers', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-planning-'));
    temporaryDirectories.push(directory);
    const app = await createTestApp(directory);
    expect((await app.inject({ method: 'GET', url: '/api/v1/planning?month=2026-13' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/planning/goals/not-a-uuid' })).statusCode).toBe(400);
  });
});


describe('conversational savings planning API', () => {
  function planningDraft(overrides: Record<string, unknown> = {}) {
    return {
      intent: 'goal_plan',
      goalId: null,
      goalName: 'Viaje',
      targetAmountMajor: 5_000,
      targetDate: futureMonth(6, 30),
      initialAmountMajor: 0,
      monthlyContributionMajor: null,
      contributionOptionsMajor: [],
      monthlyIncomeMajor: null,
      monthlyExpenseMajor: null,
      expenseAmountMajor: null,
      expenseDate: null,
      currency: null,
      clarificationQuestion: null,
      ...overrides,
    };
  }

  function stubOllama(drafts: readonly Record<string, unknown>[]) {
    let nextDraft = 0;
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/api/tags')) {
        return new Response(JSON.stringify({ models: [{ name: 'synthetic-model' }] }), { status: 200 });
      }
      if (url.endsWith('/api/chat')) {
        const draft = drafts[Math.min(nextDraft, drafts.length - 1)]!;
        nextDraft += 1;
        return new Response(JSON.stringify({ message: { content: JSON.stringify(draft) } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetcher);
    return fetcher;
  }

  async function createAiApp(directory: string, repository: BudgetRepository = createRepository()) {
    const app = await buildApp({
      repository,
      config: { ...appConfig(directory), aiEnabled: true, ollamaModel: 'synthetic-model' },
      logger: false,
    });
    openApps.push(app);
    return app;
  }

  it('converts natural-language goal parameters into a deterministic, non-persistent preview', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-conversation-'));
    temporaryDirectories.push(directory);
    const repository = createRepository();
    const fetcher = stubOllama([planningDraft()]);
    const app = await createAiApp(directory, repository);

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/conversation/preview',
      payload: { message: 'Quiero ahorrar 5.000 euros para dentro de seis meses.' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      status: 'ready',
      saved: false,
      goal: { name: 'Viaje', targetAmountMinor: 500_000, currency: 'EUR' },
      scenarios: [{ projection: { isEstimate: true, targetAmountMinor: 500_000 } }],
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const modelRequest = JSON.parse(String(fetcher.mock.calls.find((call) =>
      String(call[0]).endsWith('/api/chat'))?.[1]?.body)) as Record<string, unknown>;
    expect(modelRequest.format).toBeDefined();
    expect(JSON.stringify(modelRequest)).not.toContain('income-1');
    expect(repository.updateTransaction).not.toHaveBeenCalled();
    expect(repository.updateTransactionSafely).not.toHaveBeenCalled();
    expect(repository.updateTransactionCategory).not.toHaveBeenCalled();
    const savedPlanning = await app.inject({ method: 'GET', url: '/api/v1/planning' });
    expect(savedPlanning.json().data.goals).toHaveLength(0);
    expect(savedPlanning.json().data.commitments).toHaveLength(0);
  });

  it('compares multiple contributions using finance-core results, not model-generated figures', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-conversation-'));
    temporaryDirectories.push(directory);
    stubOllama([planningDraft({
      intent: 'compare_contributions',
      contributionOptionsMajor: [150, 250],
    })]);
    const app = await createAiApp(directory);

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/conversation/preview',
      payload: { message: 'Compara ahorrar 150 € frente a 250 € al mes para un objetivo de 5.000 €.' },
    });
    expect(response.statusCode).toBe(200);
    const result = response.json().data;
    expect(result.status).toBe('ready');
    expect(result.saved).toBe(false);
    expect(result.scenarios).toHaveLength(2);
    expect(result.scenarios.map((scenario: { monthlyContributionMinor: number }) => scenario.monthlyContributionMinor))
      .toEqual([15_000, 25_000]);
    expect(result.scenarios[0].projection).toMatchObject({ monthlyContributionMinor: 15_000, isEstimate: true });
    expect(result.scenarios[1].projection).toMatchObject({ monthlyContributionMinor: 25_000, isEstimate: true });
  });

  it('compares a hypothetical one-off expense without persisting a commitment or changing the saved goal', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-conversation-'));
    temporaryDirectories.push(directory);
    const repository = createRepository();
    const fetcher = stubOllama([]);
    const app = await createAiApp(directory, repository);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/goals',
      payload: validGoal({ monthlyIncomeMinor: 150_000, monthlyExpenseMinor: 100_000 }),
    });
    expect(created.statusCode).toBe(201);
    const goalId = created.json().data.id as string;
    fetcher.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'synthetic-model' }] }), { status: 200 });
      return new Response(JSON.stringify({ message: { content: JSON.stringify(planningDraft({
        intent: 'test_expense',
        goalId,
        goalName: null,
        targetAmountMajor: null,
        targetDate: null,
        initialAmountMajor: null,
        expenseAmountMajor: 900,
        expenseDate: futureMonth(2, 15),
      })) } }), { status: 200 });
    });

    const before = await app.inject({ method: 'GET', url: '/api/v1/planning' });
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/conversation/preview',
      payload: { message: '¿Puedo asumir un gasto de 900 € en dos meses sin retrasar mi objetivo?' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      status: 'ready',
      saved: false,
      scenarios: [
        { label: 'Sin el gasto extraordinario' },
        { label: 'Incluyendo el gasto extraordinario' },
      ],
    });
    expect(response.json().data.scenarios[1].projection.projectedBalanceMinor)
      .toBeLessThan(response.json().data.scenarios[0].projection.projectedBalanceMinor);
    const after = await app.inject({ method: 'GET', url: '/api/v1/planning' });
    expect(after.json().data.goals).toEqual(before.json().data.goals);
    expect(after.json().data.commitments).toEqual(before.json().data.commitments);
    expect(repository.updateTransaction).not.toHaveBeenCalled();
    expect(repository.updateTransactionSafely).not.toHaveBeenCalled();
    expect(repository.updateTransactionCategory).not.toHaveBeenCalled();
  });

  it('asks for missing material information instead of inventing a target or deadline', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-conversation-'));
    temporaryDirectories.push(directory);
    stubOllama([planningDraft({
      targetAmountMajor: null,
      targetDate: null,
      clarificationQuestion: '¿Qué importe y fecha objetivo tienes en mente?',
    })]);
    const app = await createAiApp(directory);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/conversation/preview',
      payload: { message: 'Quiero ahorrar para un viaje.' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      status: 'clarification_required',
      saved: false,
      question: '¿Qué importe y fecha objetivo tienes en mente?',
    });
  });

  it('keeps conversational planning unavailable while local AI is disabled', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'personal-budget-conversation-'));
    temporaryDirectories.push(directory);
    const app = await createTestApp(directory);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/conversation/preview',
      payload: { message: 'Compara ahorrar 150 € y 250 € al mes.' },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('AI_DISABLED');
  });
});
