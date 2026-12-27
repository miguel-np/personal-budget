export interface SmallExpenseNavigationGroup {
  readonly accountId: string;
  readonly categoryId: string | null;
  readonly payeeVariants: readonly string[];
}

type StateSetter<T> = (value: T | ((previous: T) => T)) => void;

export type QuickRegisterKind = 'income' | 'expense' | 'transfer';

interface QuickRegisterRequest {
  readonly key: number;
  readonly kind: QuickRegisterKind;
}

interface DashboardNavigationActions {
  readonly setAccountFilter: StateSetter<string>;
  readonly setCategoryFilter: StateSetter<string>;
  readonly setSearchText: StateSetter<string>;
  readonly setUncategorizedOnly: StateSetter<boolean>;
  readonly setFindingTransactionIds: StateSetter<readonly string[]>;
  readonly setPage: StateSetter<number>;
  readonly navigateTo: (href: string) => void;
  readonly setManualQuickRequest: StateSetter<QuickRegisterRequest | null>;
}

export function createDashboardNavigation(actions: DashboardNavigationActions): {
  readonly openAccountMovements: (target: string | SmallExpenseNavigationGroup) => void;
  readonly openLedger: (accountId: string, href?: string) => void;
  readonly clearFinding: () => void;
  readonly quickRegister: (kind: QuickRegisterKind) => void;
} {
  return {
    openAccountMovements: (target) => {
      if (typeof target === 'string' && target.startsWith('/')) {
        actions.navigateTo(target);
        return;
      }
      if (typeof target === 'string') {
        actions.setAccountFilter(target);
      } else {
        actions.setAccountFilter(target.accountId);
        actions.setCategoryFilter(target.categoryId ?? 'all');
        actions.setSearchText(target.payeeVariants[0] ?? '');
        actions.setUncategorizedOnly(target.categoryId === null);
      }
      actions.setPage(1);
      actions.navigateTo('/movements');
    },
    openLedger: (accountId, href = '/movements') => {
      actions.setAccountFilter(accountId);
      actions.setCategoryFilter('all');
      actions.setSearchText('');
      actions.setUncategorizedOnly(false);
      actions.setFindingTransactionIds([]);
      actions.setPage(1);
      actions.navigateTo(href);
    },
    clearFinding: () => {
      actions.setFindingTransactionIds([]);
      actions.setPage(1);
    },
    quickRegister: (kind) => {
      actions.setManualQuickRequest((previous) => ({ key: (previous?.key ?? 0) + 1, kind }));
      actions.setAccountFilter('all');
      actions.setPage(1);
      actions.navigateTo('/movements');
    },
  };
}
