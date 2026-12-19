import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BudgetTransaction } from '@personal-budget/finance-core';
import { registerCategoryCpiRoute } from '../src/category-cpi-route.js';
import type { EconomicDataResult } from '../src/economic-data-gateway.js';
import { ineMonthlyCpi } from '../src/economic-data-ine.js';
import { registerRequestAdmissionHooks } from '../src/request-admission.js';
import { sanitizedErrorResponse } from '../src/api-errors.js';

function provenance(id: string) {
  const series = ineMonthlyCpi.catalogue.find(item => item.id === id)!;
  return { series, request: { officialDataUrl: ineMonthlyCpi.requestUrl(series), lastObservations: 36 } };
}

const route = '/api/v1/reports/category-cpi';
const options = { categoryId: 'private-category', month: '2026-11', confirmed: true };
const servers: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((app) => app.close())); });

function setup(mode: 'valid' | 'no-local' | 'non-eur' | 'unknown-currency' | 'no-positive-spend' | 'stale' | 'missing-index' = 'valid', now = new Date('2026-11-30T23:15:00Z')) {
  const app = Fastify();
  servers.push(app);
  registerRequestAdmissionHooks(app, { maxInFlight: 4, allowedOrigins: ['http://127.0.0.1:4173'], port: 3000, environment: 'test' });
  const listCategories = vi.fn(async () => [{ id: 'private-category', name: 'Compra personal', groupId: 'food', isIncome: false }]);
  const transactionsForAccounts = vi.fn<(accounts: readonly unknown[], startDate: string, endDate: string) => Promise<BudgetTransaction[]>>(async (_, startDate) => {
    if (mode === 'no-local' && startDate.startsWith('2025')) return [];
    const amount = startDate.startsWith('2025') ? -10_000 : -13_000;
    return [
      { id: 'expense', account: 'private-account', currencyCode: mode === 'non-eur' ? 'GBP' : mode === 'unknown-currency' ? null : 'EUR', date: startDate, amount: mode === 'no-positive-spend' ? 100 : amount, category: 'private-category' },
      { id: 'transfer', account: 'private-account', currencyCode: 'EUR', date: startDate, amount: -90_000, category: 'private-category', transfer_id: 'pair' },
      ...(amount === -13_000 ? [{ id: 'refund', account: 'private-account', currencyCode: 'EUR', date: startDate, amount: 1_000, category: 'private-category' }] : []),
    ];
  });
  const sample = {
    status: mode === 'stale' ? 'stale' as const : 'fresh' as const, ...provenance('ine-cpi-food'),
    downloadedAt: '2026-12-10', checkedAt: '2026-12-14', ageMs: 0, coverage: 'incomplete' as const, warnings: [],
    observations: [
      { period: '2025-11', value: 100, publicationDate: null, revision: 'unknown' as const },
      { period: '2026-11', value: mode === 'missing-index' ? null : 110, publicationDate: null, revision: 'unknown' as const },
    ],
  };
  const getSeries = vi.fn<(id: string) => Promise<EconomicDataResult>>(async () => sample);
  registerCategoryCpiRoute(app, {
    repository: { listCategories, listAccounts: async () => [{ id: 'private-account', name: 'Privada', offBudget: false, closed: false, currentBalanceMinor: 0 }] },
    transactionsForAccounts, accountScopePreference: async () => ({ mode: 'selected', accountIds: ['private-account'] }),
    currencyPreferences: async () => ({ displayCurrency: 'EUR', accountCurrencyOverrides: {}, exchangeRates: [] }),
    sanitizedErrorResponse,
  }, { getSeries }, () => now);
  const post = (payload: Record<string, unknown>, headers: Record<string, string> = {}) => app.inject({
    method: 'POST', url: route, headers: { host: '127.0.0.1:3000', ...headers }, payload,
  });
  return { post, getSeries, listCategories, transactionsForAccounts, sample };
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
    expect((await post({ ...options, topic: 'natural-gas', confirmed: false })).statusCode).toBe(400);
    expect((await post({ ...options, topic: 'water-supply', confirmed: false })).statusCode).toBe(400);
    expect((await post({ ...options, topic: 'IPC291827' })).statusCode).toBe(400);
    expect((await post({ ...options, topic: 'water-supply', month: '2026-12' })).json().data.status).toBe('incomplete-month');
    expect((await post({ ...options, month: '2026-12' })).json().data.status).toBe('incomplete-month');
    expect(getSeries).not.toHaveBeenCalled();
    expect(listCategories).not.toHaveBeenCalled();
  });

  it.each([
    ['no-local', 'activity-missing'], ['non-eur', 'non-eur'], ['unknown-currency', 'non-eur'],
    ['no-positive-spend', 'positive-net-spend-missing'],
  ] as const)('never calls the gateway without comparable local spend (%s)', async (mode, reason) => {
    const { post, getSeries } = setup(mode);
    expect((await post(options)).json().data).toEqual({ status: 'missing-local', reason });
    expect((await post({ ...options, topic: 'natural-gas' })).json().data).toEqual({ status: 'missing-local', reason });
    expect((await post({ ...options, topic: 'water-supply' })).json().data).toEqual({ status: 'missing-local', reason });
    expect(getSeries).not.toHaveBeenCalled();
  });

  it('does not read movements or call the gateway without a usable selection', async () => {
    const { post, getSeries, transactionsForAccounts } = setup();
    expect((await post({ ...options, categoryId: 'stale-category' })).json().data)
      .toEqual({ status: 'missing-local', reason: 'selection-unavailable' });
    expect(transactionsForAccounts).not.toHaveBeenCalled();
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

  it.each([
    ['electricity', 'ine-cpi-electricity', 'IPC291023', '76127'],
    ['natural-gas', 'ine-cpi-natural-gas', 'IPC291843', '79184'],
    ['water-supply', 'ine-cpi-water-supply', 'IPC291827', '79184'],
  ] as const)('uses only the %s series for an expressly confirmed monthly query', async (topic, id, seriesCode, table) => {
    const { post, getSeries, sample } = setup();
    getSeries.mockResolvedValue({ ...sample, ...provenance(id) });
    const result = await post({ ...options, topic });
    expect(result.json().data).toMatchObject({ status: 'ready', comparison: 'month', series: { seriesCode, table } });
    expect(getSeries.mock.calls).toEqual([[id]]);
  });

  it.each([
    ['food', 'ine-cpi-food'],
    ['electricity', 'ine-cpi-electricity'],
    ['natural-gas', 'ine-cpi-natural-gas'],
    ['water-supply', 'ine-cpi-water-supply'],
  ] as const)('uses adjacent twelve-month windows for %s and only averages matching public months', async (topic, id) => {
    const { post, getSeries, transactionsForAccounts, sample: data } = setup();
    const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2024, 11 + i, 1)).toISOString().slice(0, 7));
    transactionsForAccounts.mockImplementation(async (_, start, end) => months
      .map((month) => month + '-01').filter((date) => date >= start && date <= end)
      .map((date, i) => ({
        id: date, account: 'private-account', currencyCode: 'EUR', date,
        category: i === 0 ? 'private-category' : 'other',
        amount: start.startsWith('2024') ? -100 : -120,
      })));
    getSeries.mockResolvedValue({ ...data, ...provenance(id), observations: months.map((period, i) => ({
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
    expect(getSeries.mock.calls).toEqual([[id]]);
    getSeries.mockClear();
    const allTransactions = transactionsForAccounts.getMockImplementation()!;
    transactionsForAccounts.mockImplementationOnce(async (accounts, start, end) => (
      await allTransactions(accounts, start, end)
    ).filter((transaction) => transaction.date !== '2025-01-01'));
    expect((await post(payload)).json().data).toEqual({ status: 'missing-local', reason: 'activity-missing' });
    expect(getSeries).not.toHaveBeenCalled();
    getSeries.mockResolvedValue({ ...data, ...provenance(id) });
    expect((await post(payload)).json().data.status).toBe('missing-source');
  });

  it('rejects substitutions before computing or suggesting a month', async () => {
    const { post, sample, getSeries } = setup();
    for (const change of [
      provenance('ine-cpi-electricity'), { series: { ...sample.series, indexBase: 2021 } },
      { series: { ...sample.series, dimensions: { ...sample.series.dimensions, group: 'other' } } },
      { request: { ...sample.request, officialDataUrl: 'https://example.org/' } },
      { request: { ...sample.request, lastObservations: 12 } },
    ]) {
      getSeries.mockResolvedValue({ ...sample, ...change });
      expect((await post(options)).json().data).toEqual({ status: 'not-comparable' });
    }
  });

  it('returns only the fixed public provenance fields', async () => {
    const { post, sample, getSeries } = setup();
    const request = { ...sample.request, internalMetadata: 'not for the report' };
    getSeries.mockResolvedValue({ ...sample, request });
    const data = (await post(options)).json().data;
    expect(data.status).toBe('ready');
    expect(data.request).toEqual(sample.request);
  });

  it('suggests the latest earlier month with both official comparison levels without reading additional data', async () => {
    const { post, getSeries, transactionsForAccounts, sample } = setup();
    const observations = [
      ['2024-12', 80], ['2025-09', 95], ['2025-10', 100], ['2025-11', null], ['2025-12', 103],
      ['2026-09', 105], ['2026-10', 110], ['2026-11', 114], ['2026-12', 120],
    ].map(([period, value]) => ({ period: period as string, value: value as number | null, publicationDate: null, revision: 'unknown' as const }));
    getSeries.mockResolvedValue({ ...sample, observations });
    expect((await post(options)).json().data).toEqual({ status: 'missing-source', suggestedMonth: '2026-10' });
    expect(getSeries).toHaveBeenCalledExactlyOnceWith('ine-cpi-food');
    expect(transactionsForAccounts.mock.calls.map((call) => call.slice(1, 3))).toEqual([
      ['2025-11-01', '2025-11-30'], ['2026-11-01', '2026-11-30'],
    ]);
    getSeries.mockResolvedValue({ ...sample, observations, request: { ...sample.request, lastObservations: 12 } });
    expect((await post(options)).json().data).toEqual({ status: 'not-comparable' });
  });

  it('requires 24 contiguous public levels for a twelve-month suggestion', async () => {
    const { post, getSeries, transactionsForAccounts, sample } = setup();
    const months = Array.from({ length: 36 }, (_, i) => new Date(Date.UTC(2023, 11 + i, 1)).toISOString().slice(0, 7));
    transactionsForAccounts.mockImplementation(async (_, start, end) => months
      .map((month) => month + '-01').filter((date) => date >= start && date <= end)
      .map((date) => ({ id: date, account: 'private-account', currencyCode: 'EUR', date, category: 'private-category', amount: -100 })));
    getSeries.mockResolvedValue({ ...sample, ...provenance('ine-cpi-electricity'), observations: months.map((period) => ({
      period, value: period === '2026-08' ? null : 100, publicationDate: null, revision: 'unknown',
    })) });
    expect((await post({ ...options, comparison: 'twelve-months', topic: 'electricity' })).json().data)
      .toEqual({ status: 'missing-source', suggestedMonth: '2026-07' });
    expect(getSeries).toHaveBeenCalledExactlyOnceWith('ine-cpi-electricity');
    expect(transactionsForAccounts).toHaveBeenCalledTimes(2);
  });

  it('does not suggest a date outside the picker or when levels exist but the calculation overflows', async () => {
    const { post, getSeries, sample } = setup();
    getSeries.mockResolvedValue({ ...sample, observations: ['1998-12', '1999-12'].map((period) => ({
      period, value: 100, publicationDate: null, revision: 'unknown',
    })) });
    expect((await post({ ...options, month: '2000-01' })).json().data).toEqual({ status: 'missing-source' });
    const data = [
      { period: '2025-10', value: 100 }, { period: '2026-10', value: 100 },
      { period: '2025-11', value: Number.MIN_VALUE }, { period: '2026-11', value: 110 },
    ];
    getSeries.mockResolvedValue({ ...sample, observations: data.map((observation) => ({
      ...observation, publicationDate: null, revision: 'unknown',
    })) });
    expect((await post(options)).json().data).toEqual({ status: 'not-comparable' });
  });

  it('does not suggest an unverified alternative after a failed INE lookup', async () => {
    const { post, getSeries } = setup();
    getSeries.mockResolvedValue({ status: 'unavailable', reason: 'offline' });
    expect((await post(options)).json().data).toEqual({ status: 'unavailable-source' });
    expect(getSeries).toHaveBeenCalledTimes(1);
  });

  it.each([['stale', 'stale-source'], ['missing-index', 'missing-source']] as const)('abstains on %s', async (mode, expected) => {
    const { post } = setup(mode);
    expect((await post(options)).json().data).toEqual({ status: expected });
  });
});

it.skipIf(process.env.PERSONAL_BUDGET_RUN_INE_ACCEPTANCE !== '1')('compares synthetic expenses through the live public food series', async () => {
  const { EconomicDataGateway } = await import('../src/economic-data-gateway.js');
  const now = new Date();
  const { post, getSeries } = setup('valid', now);
  const gateway = new EconomicDataGateway({ enabled: true });
  getSeries.mockImplementation(id => gateway.getSeries(id));
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 7);
  const response = await post({ ...options, month, topic: 'food' });
  expect(getSeries).toHaveBeenCalledExactlyOnceWith('ine-cpi-food');
  expect(response.json().data).toMatchObject({ status: 'ready', ...provenance('ine-cpi-food') });
}, 12000);
