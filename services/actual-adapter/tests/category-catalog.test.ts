import { expect, test, vi } from 'vitest';
import { reviewCategoryCatalog } from '@personal-budget/finance-core';
import type { ActualApiContract } from '../src/actual-api-contract.js';
import { readCategoryCatalog, writeCategoryCatalog } from '../src/category-catalog.js';

test('rename sends name only; changed reviews and uncertain writes are not replayed', async () => {
  const group = { id: 'group', name: 'Grupo', is_income: false, hidden: false };
  const entry = { id: 'category', name: 'Antes', group_id: group.id, is_income: false, hidden: false };
  const updateCategory = vi.fn(async (_id: string, fields: { name: string }) => { entry.name = fields.name; });
  const api = { getCategoryGroups: async () => [group], getCategories: async () => [entry], updateCategory } as unknown as ActualApiContract;
  const input = { action: 'rename-category', id: entry.id, name: 'Después' } as const;
  const { snapshot } = reviewCategoryCatalog(await readCategoryCatalog(api), input);
  const sync = vi.fn(async () => {});
  await expect(writeCategoryCatalog(api, input, snapshot, sync)).resolves.toBe(entry.id);
  expect(updateCategory).toHaveBeenCalledExactlyOnceWith(entry.id, { name: input.name });
  await expect(writeCategoryCatalog(api, input, snapshot, sync)).rejects.toMatchObject({ code: 'CATEGORY_REVIEW_REQUIRED' });
  const next = { ...input, name: 'Nuevo' };
  const nextSnapshot = reviewCategoryCatalog(await readCategoryCatalog(api), next).snapshot;
  updateCategory.mockRejectedValueOnce(new Error('timeout'));
  await expect(writeCategoryCatalog(api, next, nextSnapshot, sync)).rejects.toMatchObject({ code: 'CATEGORY_MUTATION_UNCERTAIN' });
  expect(updateCategory).toHaveBeenCalledTimes(2);
});

test('two confirmations with the same normalized name produce only one official create', async () => {
  const groups = [{ id: 'group', name: 'Grupo', is_income: false, hidden: false }];
  const categories: { id: string; name: string; group_id: string; is_income: boolean; hidden: boolean }[] = [];
  const createCategory = vi.fn(async (fields: Omit<(typeof categories)[number], 'id'>) => {
    categories.push({ id: 'created', ...fields });
    return 'created';
  });
  const api = {
    init: async () => {}, downloadBudget: async () => {}, sync: async () => {}, shutdown: async () => {},
    getCategoryGroups: async () => groups, getCategories: async () => categories, createCategory,
  } as unknown as ActualApiContract;
  const { ActualBudgetAdapter } = await import('../src/actual-budget-adapter.js');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const adapter = new ActualBudgetAdapter({ serverURL: 'http://127.0.0.1:5006', budgetId: 'synthetic', dataDir: join(tmpdir(), 'pb-category-catalog-tests') }, api);
  try {
    const input = { action: 'create-category', name: 'Café', groupId: 'group' } as const;
    const snapshot = reviewCategoryCatalog(await adapter.listCategoryCatalog(), input).snapshot;
    const results = await Promise.allSettled([
      adapter.commitCategoryCatalog(input, snapshot),
      adapter.commitCategoryCatalog({ ...input, name: 'ＣＡＦÉ' }, snapshot),
    ]);
    expect(results).toMatchObject([{ status: 'fulfilled', value: 'created' }, { status: 'rejected', reason: { code: 'CATEGORY_NAME_EXISTS' } }]);
    expect(createCategory).toHaveBeenCalledExactlyOnceWith({ name: 'Café', group_id: 'group', is_income: false, hidden: false });
  } finally { await adapter.close(); }
});
