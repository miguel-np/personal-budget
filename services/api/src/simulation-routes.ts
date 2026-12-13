import type { FastifyInstance } from 'fastify';
import { isIsoDate, projectSavings } from '@personal-budget/finance-core';
import type { BudgetRepository, BudgetTransaction, ForecastScenario } from '@personal-budget/finance-core';
import { z } from 'zod';
import { resolveAccountScope } from './account-scope.js';
import type { AccountScopePreference } from './account-scope.js';
import type { CurrencyPreferences } from './currency-preferences.js';
import { handlePlanningConversationPreview } from './planning-conversation.js';
import { createCashFlowProjection } from './cash-flow-service.js';

const ForecastScenarioSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('category_reduction'), categoryId: z.string().trim().min(1).max(128), percent: z.number().min(0).max(100) }).strict(),
  z.object({ type: z.literal('income_change'), percent: z.number().min(-100).max(1000) }).strict(),
]);
const ForecastRequestSchema = z.object({
  startDate: z.string().refine(isIsoDate, 'startDate must be a valid YYYY-MM-DD date.'),
  endDate: z.string().refine(isIsoDate, 'endDate must be a valid YYYY-MM-DD date.'),
  horizonMonths: z.number().int().min(1).max(60),
  scenario: ForecastScenarioSchema,
}).strict();

type PlanningConversationDependencies = Parameters<typeof handlePlanningConversationPreview>[2];
type CashFlowProjectionDependencies = Parameters<typeof createCashFlowProjection>[1];

interface ForecastDependencies {
  readonly repository: Pick<BudgetRepository, 'listAccounts' | 'listCategories'>;
  readonly currencyPreferences: () => Promise<CurrencyPreferences>;
  readonly accountScopePreference: () => Promise<AccountScopePreference>;
  readonly transactionsForAccounts: (
    accounts: readonly { readonly id: string; readonly currencyCode?: string | null }[],
    startDate: string,
    endDate: string,
    preferences: CurrencyPreferences,
  ) => Promise<readonly BudgetTransaction[]>;
  readonly convertTransactionsForAnalysis: (
    transactions: readonly BudgetTransaction[],
    preferences: CurrencyPreferences,
  ) => { readonly transactions: readonly BudgetTransaction[]; readonly warnings: readonly string[] };
  readonly assertPeriod: (startDate: string, endDate: string) => void;
}

export type SimulationRoutesDependencies =
  ForecastDependencies &
  PlanningConversationDependencies &
  CashFlowProjectionDependencies;

export async function registerSimulationRoutes(
  app: FastifyInstance,
  dependencies: SimulationRoutesDependencies,
): Promise<void> {
  const {
    config,
    repository,
    aiProviderRegistry,
    currencyPreferences,
    accountScopePreference,
    transactionsForAccounts,
    convertTransactionsForAnalysis,
    planningScopeMatches,
    toPlanningCommitment,
    majorToMinor,
    currencyFractionDigits,
    shiftPlanningMonth,
    validateGoalWindow,
    accountNativeCurrency,
    assertPeriod,
    sanitizedErrorResponse,
  } = dependencies;

  app.post('/api/v1/forecasts/simulate', async (request, reply) => {
    try {
      const parsed = ForecastRequestSchema.parse(request.body);
      assertPeriod(parsed.startDate, parsed.endDate);
      const [accounts, categories, preferences, preference] = await Promise.all([
        repository.listAccounts(), repository.listCategories(), currencyPreferences(), accountScopePreference(),
      ]);
      const scope = resolveAccountScope(accounts, preference);
      const transactions = await transactionsForAccounts(scope.accounts, parsed.startDate, parsed.endDate, preferences);
      const converted = convertTransactionsForAnalysis(transactions, preferences);
      const result = projectSavings(
        converted.transactions,
        categories,
        parsed.scenario as ForecastScenario,
        {
          currency: preferences.displayCurrency,
          horizonMonths: parsed.horizonMonths,
          startDate: parsed.startDate,
          endDate: parsed.endDate,
        },
      );
      return { data: { ...result, warnings: [...result.warnings, ...converted.warnings], accountScope: scope.metadata } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.post('/api/v1/planning/conversation/preview', async (request, reply) => {
    return handlePlanningConversationPreview(request, reply, {
      config, repository, aiProviderRegistry, currencyPreferences, accountScopePreference,
      transactionsForAccounts, convertTransactionsForAnalysis,
      planningScopeMatches, toPlanningCommitment, majorToMinor,
      currencyFractionDigits, shiftPlanningMonth, validateGoalWindow,
      sanitizedErrorResponse,
    });
  });

  app.post('/api/v1/cash-flow/project', async (request, reply) => {
    try {
      const result = await createCashFlowProjection(request.body, {
        config,
        repository,
        currencyPreferences,
        accountScopePreference,
        transactionsForAccounts,
        convertTransactionsForAnalysis,
        planningScopeMatches,
        toPlanningCommitment,
        accountNativeCurrency,
      });
      if ('statusCode' in result) return reply.code(result.statusCode).send(result.body);
      return result;
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });
}
