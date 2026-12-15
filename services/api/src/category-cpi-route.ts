import { calculateSummary, compareCategoryCpi, normalizeTransactions } from '@personal-budget/finance-core';
import type { BudgetCategory, BudgetTransaction } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { resolveAccountScope } from './account-scope.js';
import type { BudgetInsightsRoutesDependencies } from './budget-insights-routes.js';
import { EconomicDataGateway } from './economic-data-gateway.js';

const selection = z.object({
  categoryId: z.string().trim().min(1).max(128),
  month: z.string().regex(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/u),
  confirmed: z.literal(true),
}).strict();

type Dependencies = Pick<BudgetInsightsRoutesDependencies,
  'currencyPreferences' | 'accountScopePreference' | 'transactionsForAccounts' | 'sanitizedErrorResponse'> & {
  readonly repository: Pick<BudgetInsightsRoutesDependencies['repository'], 'listAccounts' | 'listCategories'>;
};

function monthBounds(month: string) {
  const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0));
  return { startDate: month + '-01', endDate: end.toISOString().slice(0, 10) };
}

function categorySpending(transactions: readonly BudgetTransaction[], category: BudgetCategory, month: string) {
  const entries = normalizeTransactions(transactions).filter((entry) => entry.categoryId === category.id &&
    !entry.isTransfer && !entry.transferId && entry.date.slice(0, 7) === month);
  if (!entries.length || entries.some((entry) => entry.currencyCode !== 'EUR')) return null;
  const summary = calculateSummary(entries, [category], { ...monthBounds(month), currency: 'EUR' });
  return summary.expenseMinor > 0 ? summary.expenseMinor : null;
}

export function registerCategoryCpiRoute(app: FastifyInstance, dependencies: Dependencies,
  gateway: Pick<EconomicDataGateway, 'getSeries'> = new EconomicDataGateway({ enabled: true }),
  now: () => Date = () => new Date()): void {
  app.post('/api/v1/reports/category-cpi', async (request, reply) => {
    try {
      const parsed = selection.parse(request.body);
      const currentMonth = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit',
      }).format(now());
      if (parsed.month >= currentMonth) return { data: { status: 'incomplete-month' } };
      return { data: await compareSelectedCategory(dependencies, gateway, parsed.categoryId, parsed.month) };
    } catch (error) {
      const normalized = dependencies.sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });
}

async function compareSelectedCategory(dependencies: Dependencies, gateway: Pick<EconomicDataGateway, 'getSeries'>,
  categoryId: string, month: string) {
  const { repository, currencyPreferences, accountScopePreference, transactionsForAccounts } = dependencies;
  const previousMonth = String(Number(month.slice(0, 4)) - 1) + month.slice(4);
  const [accounts, categories, preference, currency] = await Promise.all([
    repository.listAccounts(), repository.listCategories(), accountScopePreference(), currencyPreferences(),
  ]);
  const category = categories.find((item) => item.id === categoryId && !item.isIncome);
  const { accounts: included, metadata } = resolveAccountScope(accounts, preference);
  if (!category || !included.length) return { status: 'missing-local' };
  const expenses = await Promise.all([previousMonth, month].map(async (period) => {
    const { startDate, endDate } = monthBounds(period);
    return categorySpending(await transactionsForAccounts(included, startDate, endDate, currency), category, period);
  }));
  const [previousExpenseMinor, currentExpenseMinor] = expenses;
  if (!previousExpenseMinor || !currentExpenseMinor) return { status: 'missing-local' };
  const source = await gateway.getSeries('ine-cpi-food');
  if (source.status === 'stale') return { status: 'stale-source' };
  if (source.status !== 'fresh') return { status: 'missing-source' };
  const previousIndex = source.observations.find((row) => row.period === previousMonth)?.value ?? null;
  const currentIndex = source.observations.find((row) => row.period === month)?.value ?? null;
  const result = compareCategoryCpi({ previousExpenseMinor, currentExpenseMinor, previousIndex, currentIndex });
  if (!result) return { status: 'missing-source' };
  return {
    status: 'ready', ...result, month, previousMonth, currency: 'EUR', category: category.name,
    scopeLabel: metadata.label, previousExpenseMinor, currentExpenseMinor, previousIndex, currentIndex,
    series: source.series, downloadedAt: source.downloadedAt, checkedAt: source.checkedAt,
  };
}
