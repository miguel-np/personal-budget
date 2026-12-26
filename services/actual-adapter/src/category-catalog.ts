import { reviewCategoryCatalog, type BudgetCatalogSnapshot, type CategoryCatalogMutation } from '@personal-budget/finance-core';
import type { ActualApiContract } from './actual-api-contract.js';
import { ActualAdapterError } from './actual-adapter-error.js';
import { z } from 'zod';

const Id = z.string().min(1).max(128).refine(value => value.trim() === value);
const Group = z.object({ id: Id, name: z.string(), is_income: z.boolean(), hidden: z.boolean() });
const Category = Group.extend({ group_id: Id });

function unique<T extends { id: string }>(rows: readonly T[]): Map<string, T> {
  const values = new Map(rows.map(row => [row.id, row]));
  if (values.size !== rows.length) throw new Error('Duplicate catalog identifier.');
  return values;
}

export async function readCategoryCatalog(api: ActualApiContract): Promise<BudgetCatalogSnapshot> {
  if (!api.getCategoryGroups) throw new ActualAdapterError('UPSTREAM_FAILURE', 'Catalog lookup is not supported.');
  const groups = z.array(Group).parse(await api.getCategoryGroups()).map(row => ({
    id: row.id, name: row.name, isIncome: row.is_income, hidden: row.hidden,
  }));
  const byGroup = unique(groups);
  const categories = z.array(Category).parse(await api.getCategories()).map(row => {
    const group = byGroup.get(row.group_id);
    if (!group || group.isIncome !== row.is_income) throw new Error('Inconsistent category group.');
    return { id: row.id, name: row.name, groupId: group.id, isIncome: row.is_income, hidden: row.hidden, groupHidden: group.hidden };
  });
  unique(categories);
  return { groups, categories };
}

function prepareWrite(api: ActualApiContract, input: CategoryCatalogMutation, isIncome: boolean): () => Promise<string> {
  const { action, name } = input;
  if (action === 'create-group' && api.createCategoryGroup) {
    return () => api.createCategoryGroup!({ name, hidden: false });
  }
  if (action === 'create-category' && api.createCategory) {
    return () => api.createCategory!({ name, group_id: input.groupId, is_income: isIncome, hidden: false });
  }
  if ('id' in input) {
    const fn = action === 'rename-group' ? api.updateCategoryGroup : api.updateCategory;
    if (fn) return async () => { await fn(input.id, { name }); return input.id; };
  }
  throw new ActualAdapterError('UPSTREAM_FAILURE', 'Catalog mutation is not supported.');
}

export async function writeCategoryCatalog(api: ActualApiContract, input: CategoryCatalogMutation, reviewed: string, sync: () => Promise<void>): Promise<string> {
  const before = await readCategoryCatalog(api);
  const { receipt, snapshot } = reviewCategoryCatalog(before, input);
  if (snapshot !== reviewed) throw new ActualAdapterError('CATEGORY_REVIEW_REQUIRED', 'Catalog record changed.');
  const write = prepareWrite(api, input, receipt.isIncome);
  const isGroup = input.action === 'create-group' || input.action === 'rename-group';
  const pool = (catalog: BudgetCatalogSnapshot) => isGroup ? catalog.groups : catalog.categories;
  try {
    const id = await write();
    if (!Id.safeParse(id).success || (receipt.id ? id !== receipt.id : pool(before).some(row => row.id === id))) throw new Error();
    await sync();
    const after = await readCategoryCatalog(api);
    const saved = pool(after).find(row => row.id === id);
    if (!saved || saved.name !== input.name || saved.isIncome !== receipt.isIncome || saved.hidden) throw new Error();
    const readback = reviewCategoryCatalog(after, { action: isGroup ? 'rename-group' : 'rename-category', id, name: input.name }).receipt;
    if (readback.groupId !== receipt.groupId || readback.groupName !== receipt.groupName) throw new Error();
    return id;
  } catch {
    throw new ActualAdapterError('CATEGORY_MUTATION_UNCERTAIN', 'Cannot verify catalog mutation. Read the catalog before trying again.');
  }
}
