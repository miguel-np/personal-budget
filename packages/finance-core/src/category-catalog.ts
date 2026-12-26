import { BudgetRepositoryError } from './domain.js';

export interface BudgetCategoryGroup {
  readonly id: string;
  readonly name: string;
  readonly isIncome: boolean;
  readonly hidden: boolean;
}

export interface CatalogCategory extends BudgetCategoryGroup {
  readonly groupId: string;
  readonly groupHidden: boolean;
}

export interface BudgetCatalogSnapshot {
  readonly groups: readonly BudgetCategoryGroup[];
  readonly categories: readonly CatalogCategory[];
}

export type CategoryCatalogMutation = { readonly name: string } & (
  { readonly action: 'create-group' } |
  { readonly action: 'create-category'; readonly groupId: string } |
  { readonly action: 'rename-group' | 'rename-category'; readonly id: string }
);

export interface CategoryCatalogReview {
  readonly id?: string;
  readonly previousName?: string;
  readonly groupId?: string;
  readonly groupName?: string;
  readonly isIncome: boolean;
}

export function validCatalogName(name: string): boolean {
  return typeof name === 'string' && name.trim() === name && name.length >= 1 && name.length <= 120 && !/[\p{Cc}\p{Cf}]/u.test(name);
}

function nameKey(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('es');
}

function assertCatalogTarget(
  input: CategoryCatalogMutation, groupAction: boolean, pool: readonly BudgetCategoryGroup[],
  target: BudgetCategoryGroup | undefined, group: BudgetCategoryGroup | undefined,
) {
  if (('id' in input && (!target || target.hidden)) || (!groupAction && (!group || group.hidden))) {
    throw new BudgetRepositoryError('TARGET_NOT_AVAILABLE', 'Catalog target is not available.');
  }
  if (pool.some(row => row.id !== target?.id && nameKey(row.name) === nameKey(input.name))) {
    throw new BudgetRepositoryError('CATEGORY_NAME_EXISTS', 'Duplicate catalog name.');
  }
}

export function reviewCategoryCatalog(snapshot: BudgetCatalogSnapshot, input: CategoryCatalogMutation) {
  if (!validCatalogName(input.name)) throw new BudgetRepositoryError('INVALID_INPUT', 'Invalid catalog name.');
  const groupAction = input.action === 'create-group' || input.action === 'rename-group';
  const pool = groupAction ? snapshot.groups : snapshot.categories;
  const target = 'id' in input ? pool.find(row => row.id === input.id) : undefined;
  const groupId = 'groupId' in input ? input.groupId : target && 'groupId' in target ? target.groupId : undefined;
  const group = groupId ? snapshot.groups.find(row => row.id === groupId) : undefined;
  assertCatalogTarget(input, groupAction, pool, target, group);
  const receipt: CategoryCatalogReview = {
    ...(target ? { id: target.id, previousName: target.name } : {}),
    ...(group ? { groupId: group.id, groupName: group.name } : {}),
    isIncome: group?.isIncome ?? target?.isIncome ?? false,
  };
  return { receipt, snapshot: JSON.stringify([target ?? null, group ?? null]) };
}
