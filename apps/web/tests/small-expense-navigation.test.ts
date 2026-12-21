import { describe, expect, it, vi } from 'vitest';
import { createDashboardNavigation, type QuickRegisterKind } from '../src/small-expense-navigation.js';

type StateSetter<T> = (value: T | ((previous: T) => T)) => void;
interface QuickRequest { readonly key: number; readonly kind: QuickRegisterKind; }

function createActions() {
  return {
    setManualQuickRequest: vi.fn<StateSetter<QuickRequest | null>>(),
    setAccountFilter: vi.fn<StateSetter<string>>(),
    setCategoryFilter: vi.fn<StateSetter<string>>(),
    setSearchText: vi.fn<StateSetter<string>>(),
    setUncategorizedOnly: vi.fn<StateSetter<boolean>>(),
    setFindingTransactionIds: vi.fn<StateSetter<readonly string[]>>(),
    setPage: vi.fn<StateSetter<number>>(),
    navigateTo: vi.fn<(href: string) => void>(),
  };
}

describe('dashboard navigation', () => {
  it('navigates to a route without changing movement filters', () => {
    const actions = createActions();

    createDashboardNavigation(actions).openAccountMovements('/planning');

    expect(actions.navigateTo).toHaveBeenCalledWith('/planning');
    expect(actions.setAccountFilter).not.toHaveBeenCalled();
    expect(actions.setPage).not.toHaveBeenCalled();
  });

  it('preserves account-only movement navigation', () => {
    const actions = createActions();

    createDashboardNavigation(actions).openAccountMovements('account-1');

    expect(actions.setAccountFilter).toHaveBeenCalledWith('account-1');
    expect(actions.setCategoryFilter).not.toHaveBeenCalled();
    expect(actions.setSearchText).not.toHaveBeenCalled();
    expect(actions.setUncategorizedOnly).not.toHaveBeenCalled();
    expect(actions.setPage).toHaveBeenCalledWith(1);
    expect(actions.navigateTo).toHaveBeenCalledWith('/movements');
  });

  it('opens the account card ledger without local filters from the previous movement list', () => {
    const actions = createActions();

    createDashboardNavigation(actions).openLedger('account-1');

    expect(actions.setAccountFilter).toHaveBeenCalledWith('account-1');
    expect(actions.setCategoryFilter).toHaveBeenCalledWith('all');
    expect(actions.setSearchText).toHaveBeenCalledWith('');
    expect(actions.setUncategorizedOnly).toHaveBeenCalledWith(false);
    expect(actions.setFindingTransactionIds).toHaveBeenCalledWith([]);
    expect(actions.setPage).toHaveBeenCalledWith(1);
    expect(actions.navigateTo).toHaveBeenCalledWith('/movements');
  });

  it('clears only the finding and pagination when closing its filter', () => {
    const actions = createActions();
    createDashboardNavigation(actions).clearFinding();
    expect(actions.setFindingTransactionIds).toHaveBeenCalledWith([]);
    expect(actions.setPage).toHaveBeenCalledWith(1);
    expect(actions.setAccountFilter).not.toHaveBeenCalled();
    expect(actions.setSearchText).not.toHaveBeenCalled();
    expect(actions.navigateTo).not.toHaveBeenCalled();
  });

  it('applies account, category and beneficiary filters to a small expense group', () => {
    const actions = createActions();

    createDashboardNavigation(actions).openAccountMovements({
      accountId: 'account-1',
      categoryId: 'food',
      payeeVariants: ['Cafe Norte', 'Café Norte'],
    });

    expect(actions.setAccountFilter).toHaveBeenCalledWith('account-1');
    expect(actions.setCategoryFilter).toHaveBeenCalledWith('food');
    expect(actions.setFindingTransactionIds).not.toHaveBeenCalled();
    expect(actions.setSearchText).toHaveBeenCalledWith('Cafe Norte');
    expect(actions.setUncategorizedOnly).toHaveBeenCalledWith(false);
    expect(actions.setPage).toHaveBeenCalledWith(1);
    expect(actions.navigateTo).toHaveBeenCalledWith('/movements');
  });

  it('selects uncategorized transactions when the group has no category', () => {
    const actions = createActions();

    createDashboardNavigation(actions).openAccountMovements({
      accountId: 'account-2',
      categoryId: null,
      payeeVariants: [],
    });

    expect(actions.setCategoryFilter).toHaveBeenCalledWith('all');
    expect(actions.setSearchText).toHaveBeenCalledWith('');
    expect(actions.setUncategorizedOnly).toHaveBeenCalledWith(true);
  });

  it('increments quick-register requests and resets the movement scope', () => {
    const actions = createActions();

    createDashboardNavigation(actions).quickRegister('income');

    const update = actions.setManualQuickRequest.mock.calls[0]?.[0];
    expect(typeof update).toBe('function');
    if (typeof update === 'function') {
      expect(update(null)).toEqual({ key: 1, kind: 'income' });
      expect(update({ key: 4, kind: 'expense' })).toEqual({ key: 5, kind: 'income' });
    }
    expect(actions.setAccountFilter).toHaveBeenCalledWith('all');
    expect(actions.setPage).toHaveBeenCalledWith(1);
    expect(actions.navigateTo).toHaveBeenCalledWith('/movements');
  });
});
