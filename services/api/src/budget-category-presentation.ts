import { budgetNetPercent } from '@personal-budget/finance-core';
import type { BudgetAlertCategory, BudgetCategory, BudgetRepository } from '@personal-budget/finance-core';

type BudgetMonth = Awaited<ReturnType<NonNullable<BudgetRepository['getBudgetMonth']>>>;
type BudgetAllocations = Awaited<ReturnType<NonNullable<BudgetRepository['getBudgetAllocations']>>>;

interface CategoryGroup {
  readonly id: string;
  readonly name: string;
  readonly is_income?: boolean | null;
  readonly hidden?: boolean | null;
}

interface CategoryRow {
  readonly id: string;
  readonly name: string;
  readonly hidden?: boolean | null;
  readonly budgeted?: number | null;
  readonly spent?: number | null;
  readonly balance?: number | null;
  readonly carryover?: boolean | null;
}

export function effectiveBudgetCategoryHidden(category: Pick<CategoryRow, 'hidden'>, group: Pick<CategoryGroup, 'hidden'>): boolean {
  return category.hidden === true || group.hidden === true;
}

export function netBudgetExpense(spent: number | null | undefined): number | null {
  // Actual uses the signed sum of movements as category spend in both budget modes.
  return typeof spent === 'number' && Number.isSafeInteger(spent) ? 0 - spent : null;
}

function knownMinor(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? (value === 0 ? 0 : value) : null;
}

function negateMinor(value: number | null): number | null {
  return value === null || value === 0 ? value : -value;
}

export function presentBudgetMonthTotals(budget: BudgetMonth) {
  const totalBudgetedMinor = knownMinor(budget.totalBudgeted);
  const signedSpend = knownMinor(budget.totalSpent);
  const budgetMode = budget.budgetMode === 'envelope' || budget.budgetMode === 'tracking' ? budget.budgetMode : 'unknown';
  return {
    totals: {
      totalBudgetedMinor,
      totalSpentMinor: signedSpend === null ? null : Math.abs(signedSpend),
      totalBalanceMinor: knownMinor(budget.totalBalance),
      totalIncomeMinor: knownMinor(budget.totalIncome),
      incomeAvailableMinor: knownMinor(budget.incomeAvailable),
      toBudgetMinor: knownMinor(budget.toBudget),
    },
    presentation: {
      budgetMode,
      assignedMinor: budgetMode === 'envelope' ? negateMinor(totalBudgetedMinor) : budgetMode === 'tracking' ? totalBudgetedMinor : null,
      netSpentMinor: negateMinor(signedSpend),
    },
  };
}

function budgetState(
  category: CategoryRow,
  explicitAllocation: number | undefined,
  allocationSourceAvailable: boolean,
): Pick<BudgetAlertCategory, 'budgetedMinor' | 'state'> {
  if (allocationSourceAvailable && explicitAllocation === undefined) return { budgetedMinor: 0, state: 'unbudgeted' };
  const raw = allocationSourceAvailable ? explicitAllocation : category.budgeted;
  if (raw === undefined) return { budgetedMinor: null, state: 'unbudgeted' };
  const budgetedMinor = knownMinor(raw);
  return { budgetedMinor, state: budgetedMinor === null ? 'unknown' : budgetedMinor === 0 ? 'zero' : 'budgeted' };
}

function confirmedExpense(group: CategoryGroup, metadata: BudgetCategory | undefined): boolean {
  const evidence = [group.is_income, metadata?.isIncome];
  return evidence.some(value => value === false) && evidence.every(value => value === false || value === null || value === undefined);
}

export function presentBudgetCategoryAmounts(
  group: CategoryGroup,
  category: CategoryRow,
  metadata: BudgetCategory | undefined,
  explicitAllocation: number | undefined,
  allocationSourceAvailable: boolean,
) {
  const budget = budgetState(category, explicitAllocation, allocationSourceAvailable);
  const signedSpend = knownMinor(category.spent);
  const isExpense = confirmedExpense(group, metadata);
  const netSpentMinor = isExpense ? negateMinor(signedSpend) : null;
  return {
    ...budget,
    spentMinor: signedSpend === null ? null : Math.abs(signedSpend),
    netSpentMinor,
    netPercentUsed: budget.state === 'budgeted' ? budgetNetPercent(budget.budgetedMinor, netSpentMinor) : null,
    availableMinor: knownMinor(category.balance),
    isExpense,
  };
}

function presentBudgetCategory(
  group: CategoryGroup,
  category: CategoryRow,
  metadata: BudgetCategory | undefined,
  explicitAllocation: number | undefined,
  allocationSourceAvailable: boolean,
) {
  const { budgetedMinor, state, spentMinor, netSpentMinor, netPercentUsed, availableMinor, isExpense } =
    presentBudgetCategoryAmounts(group, category, metadata, explicitAllocation, allocationSourceAvailable);
  return {
    categoryId: category.id,
    categoryName: metadata?.name ?? category.name,
    groupId: group.id,
    groupName: group.name,
    isIncome: group.is_income ?? metadata?.isIncome ?? false,
    isExpenseConfirmed: isExpense,
    hidden: effectiveBudgetCategoryHidden(category, group),
    budgetedMinor,
    spentMinor,
    netSpentMinor,
    netPercentUsed,
    availableMinor,
    percentUsed: budgetedMinor === null || budgetedMinor === 0 || spentMinor === null
      ? null : (spentMinor / budgetedMinor) * 100,
    carryover: category.carryover ?? null,
    state,
  };
}

export function buildBudgetCategoryRows(
  budget: BudgetMonth,
  categories: readonly BudgetCategory[],
  allocations: BudgetAllocations | null,
  allocationSourceAvailable: boolean,
  includeHidden: boolean,
) {
  const categoriesById = new Map(categories.map((category) => [category.id, category]));
  const allocationsByCategory = new Map((allocations ?? []).map((allocation) => [allocation.categoryId, allocation.amountMinor]));
  return budget.categoryGroups.flatMap((group) =>
    (group.categories ?? []).map((category) => presentBudgetCategory(
      group, category, categoriesById.get(category.id),
      allocationsByCategory.get(category.id), allocationSourceAvailable,
    )),
  ).filter((category) => includeHidden || !category.hidden);
}
