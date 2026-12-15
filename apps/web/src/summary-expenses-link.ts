import { urlPeriod } from './finance-format.js';

const fragment = '#pequenos-gastos';

export function smallExpensesLink(startDate: string, endDate: string): string {
  return '/?' + new URLSearchParams({ startDate, endDate }).toString() + fragment;
}

export function focusLinkedSmallExpenses(heading: HTMLHeadingElement, startDate: string, endDate: string): void {
  if (window.location.hash !== fragment || window.history.state?.smallExpensesFocused === true) return;
  const period = urlPeriod();
  if (period.mode !== 'custom' || period.startDate !== startDate || period.endDate !== endDate) return;
  window.history.replaceState({ ...window.history.state, smallExpensesFocused: true }, '');
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: 'start', behavior: 'instant' });
}
