import Fastify from 'fastify';
import { expect, test, vi } from 'vitest';
import type { BudgetRepository } from '@personal-budget/finance-core';
import { registerAccountRenameRoutes } from '../src/account-rename-routes.js';

test('strict preview binds context and all reviewed metadata and confirmation is one-use', async () => {
  const app = Fastify();
  const context = 'a'.repeat(64);
  let active: string | null = context;
  let previousName = 'Antes';
  let closed = true;
  const reviewAccountRename = vi.fn(async (input: { accountId: string; name: string }) => {
    const receipt = { id: input.accountId, previousName, name: input.name, closed, offBudget: false, currencyCode: null };
    return { receipt, snapshot: JSON.stringify(receipt) };
  });
  const renameAccount = vi.fn(async (input: { accountId: string; name: string }) => (await reviewAccountRename(input)).receipt);
  await registerAccountRenameRoutes(app, { reviewAccountRename, renameAccount } as unknown as BudgetRepository, () => active);
  const post = (path: string, payload: object) => app.inject({ method: 'POST', url: '/api/v1/accounts/rename' + path, payload });
  const input = { accountId: 'target', name: ' Después ', expectedMovementContext: context };
  try {
    expect((await post('/preview', { ...input, closed: false })).statusCode).toBe(400);
    expect((await post('/preview', { ...input, name: 'Test\u0000' })).statusCode).toBe(400);
    const reviewed = await post('/preview', input);
    expect(reviewed.statusCode).toBe(200);
    expect(reviewed.headers['cache-control']).toBe('no-store');
    expect(reviewed.json().data).toMatchObject({ id: 'target', previousName, name: 'Después', closed, offBudget: false, currencyCode: null });
    expect(renameAccount).not.toHaveBeenCalled();
    const confirmation = { ...input, confirmed: true, reviewToken: reviewed.json().data.reviewToken };
    const committed = await post('', confirmation);
    expect(committed.statusCode).toBe(200);
    expect(committed.json().data).not.toHaveProperty('reviewToken');
    expect((await post('', confirmation)).json().error.code).toBe('ACCOUNT_REVIEW_REQUIRED');
    const changed = await post('/preview', input);
    closed = false;
    expect((await post('', { ...confirmation, reviewToken: changed.json().data.reviewToken })).json().error.code).toBe('ACCOUNT_REVIEW_REQUIRED');
    const stale = await post('/preview', input);
    previousName = 'Otro nombre';
    active = null;
    expect((await post('', { ...confirmation, reviewToken: stale.json().data.reviewToken })).json().error.code).toBe('MOVEMENT_CONTEXT_CHANGED');
    active = context;
    expect((await post('', { ...confirmation, reviewToken: stale.json().data.reviewToken })).json().error.code).toBe('ACCOUNT_REVIEW_REQUIRED');
    expect(renameAccount).toHaveBeenCalledTimes(1);
  } finally { await app.close(); }
});
