import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BudgetCategory, BudgetMonthRecord } from '@personal-budget/finance-core';
import { cleanupTestApps, config, createRepository, createTestApp, temporaryDirectories } from './app-test-fixtures.js';

afterEach(cleanupTestApps);

const month = '2026-11';
const categories: readonly BudgetCategory[] = [
  { id: 'refund', name: 'Reembolso', groupId: 'expense', isIncome: false },
  { id: 'mixed', name: 'Mixta', groupId: 'expense', isIncome: false },
  { id: 'zero', name: 'Cero', groupId: 'expense', isIncome: false },
  { id: 'withdrawal', name: 'Retirada', groupId: 'expense', isIncome: false },
  { id: 'unknown-amount', name: 'Importe desconocido', groupId: 'expense', isIncome: false },
  { id: 'no-allocation', name: 'Sin asignación', groupId: 'expense', isIncome: false },
  { id: 'hidden-refund', name: 'Oculta', groupId: 'hidden', isIncome: false },
  { id: 'income', name: 'Ingreso', groupId: 'income', isIncome: true },
  { id: 'conflict', name: 'Tipo contradictorio', groupId: 'conflict', isIncome: true },
];
function record(mode: 'envelope' | 'tracking', refund = 10000): BudgetMonthRecord {
  return {
    month, budgetMode: mode, totalBudgeted: mode === 'envelope' ? -8000 : 8000, totalSpent: 2500, totalBalance: 3000,
    categoryGroups: [{ id: 'expense', name: 'Gastos', is_income: false, categories: [
      { id: 'refund', name: 'Reembolso', budgeted: 8000, spent: refund, balance: -500 },
      { id: 'mixed', name: 'Mixta', budgeted: 8000, spent: -9500, balance: 5000 },
      { id: 'zero', name: 'Cero', budgeted: 0, spent: -3000, balance: -3000 },
      { id: 'withdrawal', name: 'Retirada', budgeted: -8000, spent: -10000, balance: -18000 },
      { id: 'unknown-amount', name: 'Importe desconocido', budgeted: 8000, spent: null, balance: null },
      { id: 'no-allocation', name: 'Sin asignación', budgeted: 0, spent: -10000, balance: -10000 },
    ] }, { id: 'hidden', name: 'Grupo oculto', is_income: false, hidden: true, categories: [
      { id: 'hidden-refund', name: 'Oculta', hidden: false, budgeted: 8000, spent: 10000, balance: 18000 },
    ] }, { id: 'income', name: 'Ingresos', is_income: true, categories: [{ id: 'income', name: 'Ingreso', spent: 10000 }] },
    { id: 'conflict', name: 'Tipo contradictorio', is_income: false, categories: [{ id: 'conflict', name: 'Tipo contradictorio', spent: -10000, balance: -500 }] },
    { id: 'unknown-kind', name: 'Sin tipo', categories: [{ id: 'unknown-kind', name: 'Sin tipo', spent: 10000, balance: -500 }] }],
  };
}
async function fixture(mode: 'envelope' | 'tracking', explicit = true) {
  let refund = 10000;
  const directory = await mkdtemp(join(tmpdir(), 'pb-category-net-'));
  temporaryDirectories.push(directory);
  const setBudgetAmount = vi.fn();
  const repo = createRepository({
    listCategories: vi.fn(async () => categories),
    getBudgetMonth: vi.fn(async () => record(mode, refund)),
    ...(explicit ? { getBudgetAllocations: vi.fn(async () => [
      { categoryId: 'refund', amountMinor: 8000 }, { categoryId: 'mixed', amountMinor: 8000 }, { categoryId: 'zero', amountMinor: 0 },
      { categoryId: 'withdrawal', amountMinor: -8000 }, { categoryId: 'unknown-amount', amountMinor: 8000 }, { categoryId: 'hidden-refund', amountMinor: 8000 },
    ]) } : {}),
    setBudgetAmount,
  });
  const app = await createTestApp(repo, { ...config, actualDataDir: directory, actualCacheDir: directory, appStateDir: directory });
  return { app, directory, setBudgetAmount, setRefund: (value: number) => { refund = value; } };
}
const rowById = (rows: { categoryId: string }[], id: string) => rows.find(row => row.categoryId === id);
const rule = (categoryId: string, metric = 'percent_used', threshold = 80) => ({ categoryId, metric, threshold, enabled: true });

describe('category signed net spending and rule presentation', () => {
  it.each(['envelope', 'tracking'] as const)('adds signed rows without changing %s monthly or portable raw values', async mode => {
    const { app, setBudgetAmount } = await fixture(mode);
    const response = await app.inject({ method: 'GET', url: '/api/v1/budgets/' + month });
    expect(response.statusCode).toBe(200);
    const data = response.json().data, rows = data.categories;
    expect(data.presentation).toEqual({ budgetMode: mode, assignedMinor: 8000, netSpentMinor: -2500 });
    expect(data.totals).toMatchObject({ totalBudgetedMinor: mode === 'envelope' ? -8000 : 8000, totalSpentMinor: 2500, totalBalanceMinor: 3000 });
    expect(rows).toHaveLength(9);
    expect(rowById(rows, 'refund')).toMatchObject({ spentMinor: 10000, percentUsed: 125, netSpentMinor: -10000, netPercentUsed: null, availableMinor: -500 });
    expect(rowById(rows, 'mixed')).toMatchObject({ isExpenseConfirmed: true, spentMinor: 9500, netSpentMinor: 9500, netPercentUsed: 118.75, availableMinor: 5000 });
    expect(rowById(rows, 'zero')).toMatchObject({ state: 'zero', budgetedMinor: 0, netSpentMinor: 3000, netPercentUsed: null });
    expect(rowById(rows, 'withdrawal')).toMatchObject({ budgetedMinor: -8000, netSpentMinor: 10000, netPercentUsed: null });
    expect(rowById(rows, 'unknown-amount')).toMatchObject({ spentMinor: null, netSpentMinor: null, netPercentUsed: null, availableMinor: null });
    expect(rowById(rows, 'no-allocation')).toMatchObject({ state: 'unbudgeted', netSpentMinor: 10000, netPercentUsed: null });
    expect(rowById(rows, 'hidden-refund')).toBeUndefined();
    const history = await app.inject({ method: 'GET', url: '/api/v1/budgets/' + month + '?includeHidden=true' });
    expect(history.statusCode).toBe(200);
    expect(rowById(history.json().data.categories, 'hidden-refund')).toMatchObject({ hidden: true, spentMinor: 10000, netSpentMinor: -10000, netPercentUsed: null });
    for (const id of ['income', 'conflict', 'unknown-kind']) expect(rowById(rows, id)).toMatchObject({ isExpenseConfirmed: false, netSpentMinor: null, netPercentUsed: null });
    for (const id of ['conflict', 'unknown-kind']) expect(rowById(rows, id)).toMatchObject({ isIncome: false, availableMinor: -500 });
    const exported = await app.inject({ method: 'GET', url: '/api/v1/portable-export?datasets=budgets&budgetMonths=' + month });
    expect(exported.statusCode).toBe(200);
    const portable = exported.json().data.budgets.months[0];
    expect(portable.totals).toEqual(data.totals);
    const portableRefund = portable.groups.flatMap((group: { categories: { id: string }[] }) => group.categories).find((row: { id: string }) => row.id === 'refund');
    expect(portableRefund).toMatchObject({ spentMinor: 10000, budgetedMinor: 8000, availableMinor: -500 });
    expect(portableRefund).not.toHaveProperty('netSpentMinor');
    expect(setBudgetAmount).not.toHaveBeenCalled();
  });

  it('suppresses false refund/withdrawal/unknown warnings, retains remaining rule and saved event identities', async () => {
    const { app, directory, setRefund, setBudgetAmount } = await fixture('envelope');
    const saved = await app.inject({ method: 'PUT', url: '/api/v1/budget-alerts/rules', payload: { rules: [
      rule('refund'), rule('refund', 'overspend_minor', 1000), rule('refund', 'remaining_minor', 18000),
      rule('mixed'), rule('zero', 'overspend_minor', 1000), rule('withdrawal', 'overspend_minor', 1),
      rule('unknown-amount'), rule('no-allocation', 'overspend_minor', 1), rule('hidden-refund'),
    ] } });
    expect(saved.statusCode).toBe(200);
    const savedRules = saved.json().data;
    setRefund(-10000);
    const real = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + month });
    const event = real.json().data.alerts.find((alert: { categoryId: string; metric: string }) => alert.categoryId === 'refund' && alert.metric === 'percent_used');
    expect(event.observedValue).toBe(125);
    const dismissed = await app.inject({ method: 'PATCH', url: '/api/v1/budget-alerts/events/' + event.eventId,
      payload: { ruleId: event.ruleId, categoryId: event.categoryId, month, status: 'dismissed' } });
    expect(dismissed.statusCode).toBe(200);
    const bytes = await readFile(join(directory, 'financial-actions.json'));
    setRefund(10000);
    const response = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + month });
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.rules).toEqual(savedRules);
    expect(data.alerts.map((alert: { categoryId: string; metric: string; observedValue: number }) => [alert.categoryId, alert.metric, alert.observedValue])).toEqual([
      ['zero', 'overspend_minor', 3000], ['mixed', 'percent_used', 119], ['refund', 'remaining_minor', 18000],
    ]);
    expect(data.alerts.find((alert: { categoryId: string }) => alert.categoryId === 'refund').message).toContain('asignación del mes');
    expect(rowById(data.categories, 'refund')).toMatchObject({ spentMinor: 10000, netSpentMinor: -10000, netPercentUsed: null, availableMinor: -500 });
    expect(rowById(data.categories, 'mixed')).toMatchObject({ netSpentMinor: 9500, netPercentUsed: 118.75 });
    expect(rowById(data.categories, 'hidden-refund')).toMatchObject({ hidden: true, netSpentMinor: -10000, netPercentUsed: null });
    for (const id of ['income', 'conflict', 'unknown-kind']) expect(rowById(data.categories, id)).toBeUndefined();
    expect(await readFile(join(directory, 'financial-actions.json'))).toEqual(bytes);
    setRefund(-10000);
    const restored = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + month });
    expect(restored.json().data.alerts).not.toContainEqual(expect.objectContaining({ eventId: event.eventId }));
    expect(await readFile(join(directory, 'financial-actions.json'))).toEqual(bytes);
    expect(setBudgetAmount).not.toHaveBeenCalled();
  });

  it('does not treat fallback zero without explicit allocation source as a confirmed absolute rule', async () => {
    const { app } = await fixture('tracking', false);
    const saved = await app.inject({ method: 'PUT', url: '/api/v1/budget-alerts/rules', payload: { rules: [rule('zero', 'overspend_minor', 1), rule('mixed')] } });
    expect(saved.statusCode).toBe(200);
    const result = await app.inject({ method: 'GET', url: '/api/v1/budget-alerts?month=' + month });
    expect(result.json().data.alerts.map((alert: { categoryId: string }) => alert.categoryId)).toEqual(['mixed']);
  });
});
