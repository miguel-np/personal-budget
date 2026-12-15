import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BudgetTransaction } from '@personal-budget/finance-core';
import { registerCategoryCpiRoute } from '../src/category-cpi-route.js';
import { ineMonthlyCpi } from '../src/economic-data-ine.js';
import { registerRequestAdmissionHooks } from '../src/request-admission.js';
import { sanitizedErrorResponse } from '../src/api-errors.js';

const route = '/api/v1/reports/category-cpi';
const options = { categoryId: 'private-category', month: '2026-11', confirmed: true };
const servers: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((app) => app.close())); });

function setup(mode: 'valid' | 'no-local' | 'non-eur' | 'stale' | 'missing-index' = 'valid') {
  const app = Fastify();
  servers.push(app);
  registerRequestAdmissionHooks(app, { maxInFlight: 4, allowedOrigins: ['http://127.0.0.1:4173'], port: 3000, environment: 'test' });
  const listCategories = vi.fn(async () => [{ id: 'private-category', name: 'Compra personal', groupId: 'food', isIncome: false }]);
  const transactionsForAccounts = vi.fn<(accounts: readonly unknown[], startDate: string, endDate: string) => Promise<BudgetTransaction[]>>(async (_, startDate) => {
    if (mode === 'no-local' && startDate.startsWith('2025')) return [];
    const amount = startDate.startsWith('2025') ? -10_000 : -13_000;
    return [
      { id: 'expense', account: 'private-account', currencyCode: mode === 'non-eur' ? 'GBP' : 'EUR', date: startDate, amount, category: 'private-category' },
      { id: 'transfer', account: 'private-account', currencyCode: 'EUR', date: startDate, amount: -90_000, category: 'private-category', transfer_id: 'pair' },
      ...(amount === -13_000 ? [{ id: 'refund', account: 'private-account', currencyCode: 'EUR', date: startDate, amount: 1_000, category: 'private-category' }] : []),
    ];
  });
  const getSeries = vi.fn(async () => ({
    status: mode === 'stale' ? 'stale' as const : 'fresh' as const, series: ineMonthlyCpi.catalogue[1]!,
    request: { officialDataUrl: 'https://servicios.ine.es', lastObservations: 36 },
    downloadedAt: '2026-12-10', checkedAt: '2026-12-14', ageMs: 0, coverage: 'incomplete' as const, warnings: [],
    observations: [
      { period: '2025-11', value: 100, publicationDate: null, revision: 'unknown' as const },
      { period: '2026-11', value: mode === 'missing-index' ? null : 110, publicationDate: null, revision: 'unknown' as const },
    ],
  }));
  registerCategoryCpiRoute(app, {
    repository: { listCategories, listAccounts: async () => [{ id: 'private-account', name: 'Privada', offBudget: false, closed: false, currentBalanceMinor: 0 }] },
    transactionsForAccounts, accountScopePreference: async () => ({ mode: 'selected', accountIds: ['private-account'] }),
    currencyPreferences: async () => ({ displayCurrency: 'EUR', accountCurrencyOverrides: {}, exchangeRates: [] }),
    sanitizedErrorResponse,
  }, { getSeries }, () => new Date('2026-11-30T23:15:00Z'));
  const post = (payload: Record<string, unknown>, headers: Record<string, string> = {}) => app.inject({
    method: 'POST', url: route, headers: { host: '127.0.0.1:3000', ...headers }, payload,
  });
  return { post, getSeries, listCategories, transactionsForAccounts };
}

describe('category CPI route', () => {
  it('blocks cross-origin, unconfirmed and invalid requests before reads or external access', async () => {
    const { post, getSeries, listCategories } = setup();
    expect((await post(options, { origin: 'https://example.test', 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await post({ ...options, confirmed: false })).statusCode).toBe(400);
    expect((await post({ ...options, month: '2026-13' })).statusCode).toBe(400);
    expect((await post({ ...options, url: 'https://example.test' })).statusCode).toBe(400);
    expect((await post({ ...options, topic: 'https://example.test' })).statusCode).toBe(400);
    expect((await post({ ...options, topic: 'ine-cpi-general' })).statusCode).toBe(400);
    expect((await post({ ...options, topic: 'electricity', confirmed: false })).statusCode).toBe(400);
    expect((await post({ ...options, month: '2026-12' })).json().data.status).toBe('incomplete-month');
    expect(getSeries).not.toHaveBeenCalled();
    expect(listCategories).not.toHaveBeenCalled();
  });

  it.each(['no-local', 'non-eur'] as const)('never calls the gateway without comparable local spend (%s)', async (mode) => {
    const { post, getSeries } = setup(mode);
    expect((await post(options)).json().data.status).toBe('missing-local');
    expect(getSeries).not.toHaveBeenCalled();
  });

  it('compares exact calendar ranges, net of refunds, sharing only the fixed key', async () => {
    const { post, getSeries, transactionsForAccounts } = setup();
    const response = await post(options);
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({ status: 'ready', currentExpenseMinor: 12_000, previousExpenseMinor: 10_000 });
    expect(response.json().data.adjustedPercent).toBeCloseTo(9.0909);
    expect(getSeries.mock.calls).toEqual([['ine-cpi-food']]);
    expect(transactionsForAccounts.mock.calls.map((call) => call.slice(1, 3))).toEqual([
      ['2025-11-01', '2025-11-30'], ['2026-11-01', '2026-11-30'],
    ]);
  });

  it('uses only the electricity series for an expressly confirmed monthly query', async () => {
    const { post, getSeries } = setup();
    const data = await getSeries.getMockImplementation()!();
    getSeries.mockResolvedValue({ ...data, series: ineMonthlyCpi.catalogue[2]! });
    const result = await post({ ...options, topic: 'electricity' });
    expect(result.json().data).toMatchObject({ status: 'ready', comparison: 'month', series: {
      seriesCode: 'IPC291023', table: '76127',
    } });
    expect(getSeries.mock.calls).toEqual([['ine-cpi-electricity']]);
  });

  it.each(['food', 'electricity'] as const)('uses adjacent twelve-month windows for %s and only averages matching public months', async (topic) => {
    const { post, getSeries, transactionsForAccounts } = setup();
    const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2024, 11 + i, 1)).toISOString().slice(0, 7));
    transactionsForAccounts.mockImplementation(async (_, start, end) => months
      .map((month) => month + '-01').filter((date) => date >= start && date <= end)
      .map((date, i) => ({
        id: date, account: 'private-account', currencyCode: 'EUR', date,
        category: i === 0 ? 'private-category' : 'other',
        amount: start.startsWith('2024') ? -100 : -120,
      })));
    const data = await getSeries.getMockImplementation()!();
    getSeries.mockResolvedValue({ ...data, series: ineMonthlyCpi.catalogue[topic === 'food' ? 1 : 2]!, observations: months.map((period, i) => ({
      period, value: i < 12 ? 90 + i : 94 + i, publicationDate: null, revision: 'unknown',
    })) });
    const payload = { ...options, comparison: 'twelve-months', topic };
    expect((await post(payload)).json().data).toMatchObject({
      status: 'ready', comparison: 'twelve-months', previousStartMonth: '2024-12', currentStartMonth: '2025-12',
      previousExpenseMinor: 100, currentExpenseMinor: 120, previousIndex: 95.5, currentIndex: 111.5,
    });
    expect(transactionsForAccounts.mock.calls.map((call) => call.slice(1, 3))).toEqual([
      ['2024-12-01', '2025-11-30'], ['2025-12-01', '2026-11-30'],
    ]);
    expect(getSeries.mock.calls).toEqual([[topic === 'food' ? 'ine-cpi-food' : 'ine-cpi-electricity']]);
    getSeries.mockClear();
    const allTransactions = transactionsForAccounts.getMockImplementation()!;
    transactionsForAccounts.mockImplementationOnce(async (accounts, start, end) => (
      await allTransactions(accounts, start, end)
    ).filter((transaction) => transaction.date !== '2025-01-01'));
    expect((await post(payload)).json().data.status).toBe('missing-local');
    expect(getSeries).not.toHaveBeenCalled();
    getSeries.mockResolvedValue(data);
    expect((await post(payload)).json().data.status).toBe('missing-source');
  });

  it.each([['stale', 'stale-source'], ['missing-index', 'missing-source']] as const)('abstains on %s', async (mode, expected) => {
    const { post } = setup(mode);
    expect((await post(options)).json().data).toEqual({ status: expected });
  });
});
