import { isDeepStrictEqual } from 'node:util';
import { ineMonthlyCpi } from './economic-data-ine.js';
import { calculateSummary, compareCategoryCpi, meanMonthlyCpi, normalizeTransactions } from '@personal-budget/finance-core';
import type { BudgetCategory, BudgetTransaction } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { resolveAccountScope } from './account-scope.js';
import type { BudgetInsightsRoutesDependencies } from './budget-insights-routes.js';
import type { EconomicObservation } from './economic-data-contract.js';
import { EconomicDataGateway } from './economic-data-gateway.js';

const topicSeries = {
  food: 'ine-cpi-food',
  electricity: 'ine-cpi-electricity',
  'natural-gas': 'ine-cpi-natural-gas',
  'water-supply': 'ine-cpi-water-supply',
} as const;

const selection = z.object({
  categoryId: z.string().trim().min(1).max(128),
  month: z.string().regex(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/u),
  confirmed: z.literal(true),
  topic: z.enum(['food', 'electricity', 'natural-gas', 'water-supply']).default('food'),
  comparison: z.enum(['month', 'twelve-months']).default('month'),
}).strict();

type Dependencies = Pick<BudgetInsightsRoutesDependencies,
  'currencyPreferences' | 'accountScopePreference' | 'transactionsForAccounts' | 'sanitizedErrorResponse'> & {
  readonly repository: Pick<BudgetInsightsRoutesDependencies['repository'], 'listAccounts' | 'listCategories'>;
};

function monthBounds(month: string) {
  const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0));
  return { startDate: month + '-01', endDate: end.toISOString().slice(0, 10) };
}

function shiftMonth(month: string, offset: number): string {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + offset, 1)).toISOString().slice(0, 7);
}

function monthsEndingAt(endMonth: string, length: number): string[] {
  return Array.from({ length }, (_, i) => shiftMonth(endMonth, i - length + 1));
}

function comparisonWindow(endMonth: string, length: number) {
  const months = monthsEndingAt(endMonth, length);
  return { months, startDate: months[0]! + '-01', endDate: monthBounds(endMonth).endDate };
}

function suggestCoveredMonth(month: string, length: number, observations: readonly EconomicObservation[]): string | undefined {
  const candidates = observations.map(({ period }) => period)
    .filter((period) => period >= '2000-01' && period < month)
    .sort((a, b) => b.localeCompare(a));
  return candidates.find((candidate) =>
    meanMonthlyCpi(monthsEndingAt(candidate, length), observations) !== null &&
    meanMonthlyCpi(monthsEndingAt(shiftMonth(candidate, -12), length), observations) !== null);
}

type MissingLocalReason = 'selection-unavailable' | 'activity-missing' | 'non-eur' | 'positive-net-spend-missing';

function missingLocal(reason: MissingLocalReason) {
  return { status: 'missing-local' as const, reason };
}

function categorySpending(transactions: readonly BudgetTransaction[], category: BudgetCategory, window: ReturnType<typeof comparisonWindow>): number | Exclude<MissingLocalReason, 'selection-unavailable'> {
  const entries = normalizeTransactions(transactions).filter((entry) => !entry.isTransfer && !entry.transferId &&
    entry.date >= window.startDate && entry.date <= window.endDate);
  const observedMonths = new Set(entries.map((entry) => entry.date.slice(0, 7)));
  if (window.months.some((month) => !observedMonths.has(month))) return 'activity-missing';
  const matching = entries.filter((entry) => entry.categoryId === category.id);
  if (!matching.length) return 'positive-net-spend-missing';
  if (matching.some((entry) => entry.currencyCode !== 'EUR')) return 'non-eur';
  const summary = calculateSummary(matching, [category], { startDate: window.startDate, endDate: window.endDate, currency: 'EUR' });
  return summary.expenseMinor > 0 ? summary.expenseMinor : 'positive-net-spend-missing';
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
      return { data: await compareSelectedCategory(dependencies, gateway, parsed) };
    } catch (error) {
      const normalized = dependencies.sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });
}

async function compareSelectedCategory(dependencies: Dependencies, gateway: Pick<EconomicDataGateway, 'getSeries'>,
  { categoryId, month, comparison, topic }: z.infer<typeof selection>) {
  const { repository, currencyPreferences, accountScopePreference, transactionsForAccounts } = dependencies;
  const previousMonth = shiftMonth(month, -12);
  const length = comparison === 'twelve-months' ? 12 : 1;
  const previous = comparisonWindow(previousMonth, length);
  const current = comparisonWindow(month, length);
  const [accounts, categories, preference, currency] = await Promise.all([
    repository.listAccounts(), repository.listCategories(), accountScopePreference(), currencyPreferences(),
  ]);
  const category = categories.find((item) => item.id === categoryId && !item.isIncome);
  const { accounts: included, metadata } = resolveAccountScope(accounts, preference);
  if (!category || !included.length) return missingLocal('selection-unavailable');
  const readSpend = async (window: ReturnType<typeof comparisonWindow>) =>
    categorySpending(await transactionsForAccounts(included, window.startDate, window.endDate, currency), category, window);
  const [previousExpenseMinor, currentExpenseMinor] = await Promise.all([readSpend(previous), readSpend(current)]);
  if (typeof previousExpenseMinor !== 'number') return missingLocal(previousExpenseMinor);
  if (typeof currentExpenseMinor !== 'number') return missingLocal(currentExpenseMinor);
  const source = await gateway.getSeries(topicSeries[topic]);
  if (source.status === 'stale') return { status: 'stale-source' };
  if (source.status !== 'fresh') return { status: 'unavailable-source' };
  const expected = ineMonthlyCpi.catalogue.find(item => item.id === topicSeries[topic]);
  if (!expected || !isDeepStrictEqual(source.series, expected)) return { status: 'not-comparable' };
  const request = { officialDataUrl: ineMonthlyCpi.requestUrl(expected), lastObservations: 36 };
  if (source.request?.officialDataUrl !== request.officialDataUrl ||
      source.request.lastObservations !== request.lastObservations) return { status: 'not-comparable' };
  const previousIndex = meanMonthlyCpi(previous.months, source.observations);
  const currentIndex = meanMonthlyCpi(current.months, source.observations);
  if (previousIndex === null || currentIndex === null) {
    const suggestedMonth = suggestCoveredMonth(month, length, source.observations);
    return { status: 'missing-source', ...(suggestedMonth ? { suggestedMonth } : {}) };
  }
  const result = compareCategoryCpi({ previousExpenseMinor, currentExpenseMinor, previousIndex, currentIndex });
  if (!result) return { status: 'not-comparable' };
  return {
    status: 'ready', ...result, month, previousMonth, currency: 'EUR', category: category.name,
    comparison, previousStartMonth: previous.months[0], currentStartMonth: current.months[0],
    scopeLabel: metadata.label, previousExpenseMinor, currentExpenseMinor, previousIndex, currentIndex,
    series: expected, request, downloadedAt: source.downloadedAt, checkedAt: source.checkedAt,
  };
}
