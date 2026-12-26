import Fastify from 'fastify';
import { expect, test, vi } from 'vitest';
import type { BudgetRepository } from '@personal-budget/finance-core';
import { registerCategoryCatalogRoutes } from '../src/category-catalog-routes.js';

test('category catalog previews without writing, rejects duplicates, and confirms only once', async () => {
  const app = Fastify();
  const context = 'a'.repeat(64);
  let active: string | null = context;
  const group = { id: 'group', name: 'Compras', isIncome: false, hidden: false };
  const existing = { id: 'old', name: 'ＣＡＦÉ', groupId: 'group', isIncome: false, hidden: true, groupHidden: false };
  const listCategoryCatalog = vi.fn(async () => ({ groups: [group], categories: [existing] }));
  const commitCategoryCatalog = vi.fn(async () => 'new');
  await registerCategoryCatalogRoutes(app, { listCategoryCatalog, commitCategoryCatalog } as unknown as BudgetRepository, () => active);
  const prefix = '/api/v1/categories/catalog';
  const post = (path: string, payload: object) => app.inject({ method: 'POST', url: prefix + path, payload });
  const input = { action: 'create-category', name: ' Café ', groupId: 'group', expectedMovementContext: context };
  try {
    expect((await post('/preview', input)).json().error.code).toBe('CATEGORY_NAME_EXISTS');
    const fresh = { ...input, name: 'Otro' };
    const preview = await post('/preview', fresh);
    expect(preview.statusCode).toBe(200);
    expect(commitCategoryCatalog).not.toHaveBeenCalled();
    const confirmation = { ...fresh, reviewToken: preview.json().data.reviewToken, confirmed: true };
    expect((await post('/commit', confirmation)).statusCode).toBe(201);
    expect((await post('/commit', confirmation)).json().error.code).toBe('CATEGORY_REVIEW_REQUIRED');
    const another = await post('/preview', { ...fresh, name: 'Distinto' });
    active = null;
    const stale = { ...fresh, name: 'Distinto', reviewToken: another.json().data.reviewToken, confirmed: true };
    expect((await post('/commit', stale)).json().error.code).toBe('MOVEMENT_CONTEXT_CHANGED');
    active = context;
    expect((await post('/commit', stale)).json().error.code).toBe('CATEGORY_REVIEW_REQUIRED');
    expect((await post('/preview', { ...fresh, hidden: false })).statusCode).toBe(400);
    expect(commitCategoryCatalog).toHaveBeenCalledTimes(1);
  } finally { await app.close(); }
});
