import { isCivilDate } from './finance-format.js';

interface FindingNavigationOptions {
  setMode: (mode: 'day' | 'custom') => void;
  setAnchor: (date: string) => void;
  setCustomStart: (date: string) => void;
  setCustomEnd: (date: string) => void;
  setAccountFilter: (filter: string) => void;
  setCategoryFilter: (filter: string) => void;
  setSearchText: (text: string) => void;
  setUncategorizedOnly: (only: boolean) => void;
  setPage: (page: number) => void;
  setFindingTransactionIds: (ids: readonly string[]) => void;
  navigateTo: (href: string) => void;
}

export function createFindingNavigation(options: FindingNavigationOptions) {
  function resetFilters(): void {
    options.setAccountFilter('all');
    options.setCategoryFilter('all');
    options.setSearchText('');
    options.setUncategorizedOnly(false);
    options.setPage(1);
  }
  function openFindingSource(
    target: '/reports' | '/movements' | '/budgets' | '/planning' | '/goals',
    findingPeriod: { startDate: string; endDate: string },
    transactionIds: readonly string[] = [],
    uncategorized = false,
  ): void {
    const { startDate, endDate } = findingPeriod;
    const reportPeriod = target === '/reports' && isCivilDate(startDate) && isCivilDate(endDate) && startDate <= endDate
      ? new URLSearchParams({ startDate, endDate })
      : null;
    if (target === '/movements' || reportPeriod) {
      options.setMode('custom');
      options.setCustomStart(findingPeriod.startDate);
      options.setCustomEnd(findingPeriod.endDate);
      resetFilters();
      options.setUncategorizedOnly(uncategorized);
      options.setFindingTransactionIds(target === '/movements' ? [...new Set(transactionIds)].slice(0, 50) : []);
    } else {
      options.setFindingTransactionIds([]);
    }
    if (reportPeriod) {
      options.navigateTo('/reports?' + reportPeriod.toString());
      return;
    }
    options.navigateTo(target === '/budgets' ? target + '?month=' + encodeURIComponent(findingPeriod.startDate.slice(0, 7)) : target);
  }
  function openPlannedMovement(item: { id: string; date: string }): void {
    options.setMode('day');
    options.setAnchor(item.date);
    resetFilters();
    options.setFindingTransactionIds(item.id.startsWith('actual:') ? [item.id.slice('actual:'.length)] : []);
    options.navigateTo('/movements');
  }
  return { openFindingSource, openPlannedMovement };
}
