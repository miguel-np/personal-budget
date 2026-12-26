import Fastify from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BudgetAccount, AccountCreationInput } from '@personal-budget/finance-core';
import { describe, expect, it, vi } from 'vitest';
import { registerAccountCreationRoutes } from '../src/account-creation-routes.js';
import { readCurrencyPreferences, writeCurrencyPreferences } from '../src/currency-preferences.js';
import { createRepository } from './app-test-fixtures.js';

const context = 'a'.repeat(64);
const input = { name: 'Mi banco', offBudget: true, openingBalanceMinor: -2500, openingDate: '2025-01-01', expectedMovementContext: context };
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'pb-account-create-routes-'));
  const accounts: BudgetAccount[] = [{ id: 'existing', name: 'Otra cuenta', currencyCode: null, closed: false, offBudget: false, currentBalanceMinor: 0 }];
  await writeCurrencyPreferences(dir, { displayCurrency: 'GBP', accountCurrencyOverrides: { existing: 'USD' }, exchangeRates: [] });
  const create = vi.fn(async (fields: AccountCreationInput) => {
    accounts.push({ id: 'new-id', name: fields.name, currencyCode: null, closed: false, offBudget: fields.offBudget, currentBalanceMinor: fields.openingBalanceMinor });
    return { id: 'new-id', ...fields };
  });
  const repository = createRepository({ listAccounts: async () => accounts, createAccount: create });
  const app = Fastify();
  let active = context;
  await registerAccountCreationRoutes(app, { repository, config: { actualDataDir: dir, budgetCurrency: 'EUR' }, movementContext: () => active });
  const preview = (overrides = {}) => app.inject({ method: 'POST', url: '/api/v1/accounts/preview', payload: { ...input, ...overrides } });
  const commit = (reviewToken: string, overrides = {}) => app.inject({ method: 'POST', url: '/api/v1/accounts', payload: { ...input, reviewToken, confirmed: true, ...overrides } });
  const close = async () => { await app.close(); await rm(dir, { recursive: true, force: true }); };
  return { preview, commit, create, dir, accounts, close, switchContext: () => { active = 'b'.repeat(64); } };
}

describe('account creation API', () => {
  it('previews without writes and commits once with a confirmed explicit native currency', async () => {
    const f = await fixture();
    try {
      const review = await f.preview();
      expect(review.statusCode).toBe(200);
      const { data } = review.json();
      expect(data).toMatchObject({ name: input.name, offBudget: true, openingBalanceMinor: -2500, openingDate: '2025-01-01', currency: 'EUR', reviewToken: expect.any(String) });
      expect(f.create).not.toHaveBeenCalled();
      const committed = await f.commit(data.reviewToken);
      expect(committed.statusCode).toBe(201);
      expect(committed.json().data).toEqual({ id: 'new-id', name: input.name, offBudget: true, openingBalanceMinor: -2500, openingDate: '2025-01-01', currency: 'EUR' });
      expect(await readCurrencyPreferences(f.dir, 'EUR')).toEqual({ displayCurrency: 'GBP', accountCurrencyOverrides: { existing: 'USD', 'new-id': 'EUR' }, exchangeRates: [] });
      expect((await f.commit(data.reviewToken)).statusCode).toBe(409);
      expect(f.create).toHaveBeenCalledOnce();
    } finally { await f.close(); }
  });
  it('preserves the known created account when the app cannot verify its currency', async () => {
    const f = await fixture();
    try {
      const review = (await f.preview()).json().data;
      f.create.mockImplementationOnce(async fields => {
        f.accounts.push({ id: 'new-id', name: fields.name, currencyCode: 'JPY', closed: false, offBudget: fields.offBudget, currentBalanceMinor: fields.openingBalanceMinor });
        return { id: 'new-id', ...fields };
      });
      const response = await f.commit(review.reviewToken);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: { code: 'ACCOUNT_CREATED_NEEDS_CURRENCY' }, data: { id: 'new-id' } });
      expect((await f.commit(review.reviewToken)).statusCode).toBe(409);
      expect(f.create).toHaveBeenCalledOnce();
      expect((await readCurrencyPreferences(f.dir, 'EUR')).accountCurrencyOverrides).toEqual({ existing: 'USD' });
    } finally { await f.close(); }
  });

  it('never retries a rejected creation whose write status is unknown', async () => {
    const f = await fixture();
    try {
      const review = (await f.preview()).json().data;
      f.create.mockRejectedValueOnce(new Error('private upstream details'));
      const response = await f.commit(review.reviewToken);
      expect(response.statusCode).toBe(502);
      expect(response.json()).toMatchObject({ error: { code: 'ACCOUNT_CREATION_UNCERTAIN' } });
      expect(response.body).not.toContain('private upstream details');
      expect((await f.commit(review.reviewToken)).statusCode).toBe(409);
      expect(f.create).toHaveBeenCalledOnce();
    } finally { await f.close(); }
  });

  it('rejects switched context, changed review, duplicate, malformed and future dates before writes', async () => {
    const f = await fixture();
    try {
      expect((await f.preview({ expectedMovementContext: undefined })).statusCode).toBe(400);
      expect((await f.preview({ openingDate: '9999-12-31' })).statusCode).toBe(400);
      expect((await f.preview({ openingBalanceMinor: 0.1 })).statusCode).toBe(400);
      expect((await f.preview({ name: ' OTRA  CUENTA ' })).statusCode).toBe(409);
      const first = (await f.preview()).json().data.reviewToken;
      expect((await f.commit(first, { openingBalanceMinor: 0 })).statusCode).toBe(409);
      const second = (await f.preview()).json().data.reviewToken;
      f.switchContext();
      expect((await f.commit(second)).statusCode).toBe(409);
      expect(f.create).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
});
