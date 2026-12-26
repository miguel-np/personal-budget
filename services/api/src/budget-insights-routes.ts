import { analyzeSmallExpenses, detectRecurringCandidates, isIsoDate, normalizeCurrencyCode, normalizeTransactions, SmallExpenseAnalysisTooBroadError } from '@personal-budget/finance-core';
import type { BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { resolveAccountScope } from './account-scope.js';
import type { AccountScopeMetadata, AccountScopePreference } from './account-scope.js';
import type { AppConfig } from './config.js';
import type { CurrencyPreferences } from './currency-preferences.js';
import type { AiProviderRegistry } from './ai-provider-registry.js';
import { buildBudgetCategoryRows } from './budget-category-presentation.js';
import { registerHicpRoute } from './hicp-route.js';
import { registerCategoryCpiRoute } from './category-cpi-route.js';
import { buildCategorySuggestions } from './category-suggestions.js';
import { buildScopedSummaryReport, summaryCivilDate, yearlyTotals } from './summary-report.js';

const SummaryQuerySchema = z.object({
  startDate: z.string().refine(isIsoDate, 'startDate must be a valid YYYY-MM-DD date.'),
  endDate: z.string().refine(isIsoDate, 'endDate must be a valid YYYY-MM-DD date.'),
}).strict();
const BudgetMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must use YYYY-MM.');
const BudgetAmountSchema = z.object({ amountMinor: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer.').min(0) }).strict();
const InsightsQuerySchema = z.object({
  accountId: z.string().trim().min(1).max(128).optional(),
  startDate: z.string().refine(isIsoDate, 'startDate must be a valid YYYY-MM-DD date.'),
  endDate: z.string().refine(isIsoDate, 'endDate must be a valid YYYY-MM-DD date.'),
}).strict();
const SmallExpenseQuerySchema = InsightsQuerySchema.extend({
  thresholdMajor: z.coerce.number().min(0.01).max(1_000).optional(),
}).strict();

type SanitizedErrorResponse = {
  readonly statusCode: number;
  readonly body: { readonly error: { readonly code: string; readonly message: string } };
};
type AccountDescriptor = { readonly id: string; readonly currencyCode?: string | null };

type OpenAccountTransactionsResult = {
  readonly accounts: readonly {
    readonly id: string;
    readonly name: string;
    readonly closed: boolean;
    readonly currencyCode?: string | null;
  }[];
  readonly transactions: readonly BudgetTransaction[];
  readonly scope: AccountScopeMetadata;
};
type OpenAccountTransactions = (
  accountId: string | undefined,
  startDate: string,
  endDate: string,
) => Promise<OpenAccountTransactionsResult>;

export interface BudgetInsightsRoutesDependencies {
  readonly config: Pick<AppConfig, 'budgetCurrency' | 'aiEnabled' | 'aiCategoryClassificationEnabled' | 'aiCategoryClassificationIncludePayee' | 'ollamaModel' | 'ollamaTaskModels'>;
  readonly repository: BudgetRepository;
  readonly currencyPreferences: () => Promise<CurrencyPreferences>;
  readonly accountScopePreference: () => Promise<AccountScopePreference>;
  readonly transactionsForAccounts: (
    accounts: readonly AccountDescriptor[],
    startDate: string,
    endDate: string,
    preferences: CurrencyPreferences,
  ) => Promise<readonly BudgetTransaction[]>;
  readonly convertTransactionsForAnalysis: (
    transactions: readonly BudgetTransaction[],
    preferences: CurrencyPreferences,
  ) => { readonly transactions: readonly BudgetTransaction[]; readonly warnings: readonly string[] };
  readonly openAccountTransactions: OpenAccountTransactions;
  readonly aiProviderRegistry: AiProviderRegistry;
  readonly assertPeriod: (startDate: string, endDate: string) => void;
  readonly sanitizedErrorResponse: (error: unknown) => SanitizedErrorResponse;
}

export async function registerBudgetInsightsRoutes(
  app: FastifyInstance,
  dependencies: BudgetInsightsRoutesDependencies,
): Promise<void> {
  registerCategoryCpiRoute(app, dependencies);
  registerHicpRoute(app);
  const {
    config,
    repository,
    currencyPreferences,
    accountScopePreference,
    transactionsForAccounts,
    convertTransactionsForAnalysis,
    openAccountTransactions,
    aiProviderRegistry,
    assertPeriod,
    sanitizedErrorResponse,
  } = dependencies;

function monthsBefore(date: string, months: number): string {
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    const shifted = new Date(Date.UTC(year, month - 1 - months, 1));
    return shifted.toISOString().slice(0, 10);
  }

  app.get('/api/v1/budgets/:month', async (request, reply) => {
    try {
      const params = z.object({ month: BudgetMonthSchema }).strict().parse(request.params);
      const query = z.object({ includeHidden: z.enum(['true', 'false']).default('false') }).strict().parse(request.query);
      if (typeof repository.getBudgetMonth !== 'function') {
        return reply.code(503).send({ error: { code: 'BUDGET_QUERY_NOT_SUPPORTED', message: 'The configured local adapter does not support budget queries.' } });
      }
      const allocationSourceAvailable = typeof repository.getBudgetAllocations === 'function';
      const [budget, categories, allocations] = await Promise.all([
        repository.getBudgetMonth(params.month),
        repository.listCategories(),
        allocationSourceAvailable ? repository.getBudgetAllocations!(params.month) : Promise.resolve(null),
      ]);
      const categoryRows = buildBudgetCategoryRows(
        budget, categories, allocations, allocationSourceAvailable, query.includeHidden === 'true',
      );
      return {
        data: {
          month: budget.month,
          currency: config.budgetCurrency,
          totals: {
            totalBudgetedMinor: budget.totalBudgeted ?? null,
            totalSpentMinor: budget.totalSpent === undefined ? null : Math.abs(budget.totalSpent),
            totalBalanceMinor: budget.totalBalance ?? null,
            totalIncomeMinor: budget.totalIncome ?? null,
            incomeAvailableMinor: budget.incomeAvailable ?? null,
            toBudgetMinor: budget.toBudget ?? null,
          },
          categories: categoryRows,
          notes: [
            'Importes consultados en el presupuesto mensual.',
            allocationSourceAvailable
              ? 'Sin asignación significa que no existe una fila explícita de presupuesto para esa categoría y mes; cero presupuestado significa que existe una asignación guardada con importe cero.'
              : 'El adaptador no expone las filas de asignación explícitas; los estados de cero y sin asignación no pueden distinguirse con certeza.',
          ],
        },
      };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.put('/api/v1/budgets/:month/:categoryId', async (request, reply) => {
    try {
      const params = z.object({
        month: BudgetMonthSchema,
        categoryId: z.string().trim().min(1).max(128),
      }).strict().parse(request.params);
      const body = BudgetAmountSchema.parse(request.body);
      if (typeof repository.setBudgetAmount !== 'function') {
        return reply.code(503).send({ error: { code: 'BUDGET_WRITE_NOT_SUPPORTED', message: 'The configured local adapter does not support budget updates.' } });
      }
      const categories = await repository.listCategories();
      const category = categories.find((item) => item.id === params.categoryId);
      if (!category || category.isIncome) {
        return reply.code(400).send({ error: { code: 'INVALID_CATEGORY', message: 'Choose an expense category from the configured budget.' } });
      }
      await repository.setBudgetAmount(params.month, params.categoryId, body.amountMinor);
      return { data: { month: params.month, categoryId: params.categoryId, amountMinor: body.amountMinor, updated: true } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.get('/api/v1/reports/yearly-totals', async (request, reply) => {
    try {
      const { year } = z.strictObject({ year: z.coerce.number().int().min(2000).max(2100) }).parse(request.query);
      const [accounts, categories, preferences, preference] = await Promise.all([
        repository.listAccounts(), repository.listCategories(), currencyPreferences(), accountScopePreference(),
      ]);
      const scope = resolveAccountScope(accounts, preference);
      const rows = await transactionsForAccounts(scope.accounts, year + '-01-01', year + '-12-31', preferences);
      return { data: { year, currency: preferences.displayCurrency,
        months: yearlyTotals(year, rows, categories, preferences) } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.get('/api/v1/reports/summary', async (request, reply) => {
    try {
      const query = SummaryQuerySchema.parse(request.query);
      assertPeriod(query.startDate, query.endDate);
      const [accounts, categories, preferences, preference] = await Promise.all([
        repository.listAccounts(), repository.listCategories(), currencyPreferences(), accountScopePreference(),
      ]);
      const scope = resolveAccountScope(accounts, preference);
      const transactions = await transactionsForAccounts(scope.accounts, query.startDate, query.endDate, preferences);
      return { data: buildScopedSummaryReport({
        period: query, accounts, categories, scope, transactions, preferences,
        today: summaryCivilDate(new Date(), request.headers['x-budget-utc-offset']),
      }) };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.get('/api/v1/insights/small-expenses', async (request, reply) => {
    try {
      const query = SmallExpenseQuerySchema.parse(request.query);
      assertPeriod(query.startDate, query.endDate);
      const [{ accounts, transactions, scope }, categories] = await Promise.all([
        openAccountTransactions(query.accountId, query.startDate, query.endDate),
        repository.listCategories(),
      ]);
      const analysis = analyzeSmallExpenses(transactions, accounts, categories, {
        startDate: query.startDate,
        endDate: query.endDate,
        thresholdMajor: query.thresholdMajor ?? 5,
        maximumTransactions: 100_000,
        maximumGroups: 50,
      });
      return {
        data: analysis,
        accountScope: scope,
        notes: analysis.limitations,
      };
    } catch (error) {
      if (error instanceof SmallExpenseAnalysisTooBroadError) {
        return reply.code(413).send({
          error: {
            code: 'SMALL_EXPENSE_ANALYSIS_TOO_BROAD',
            message: 'El periodo contiene demasiados movimientos para un análisis acotado. Reduce el rango de fechas o limita el ámbito de cuentas.',
          },
        });
      }
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.get('/api/v1/insights/recurring', async (request, reply) => {
    try {
      const query = InsightsQuerySchema.parse(request.query);
      assertPeriod(query.startDate, query.endDate);
      const { transactions, scope } = await openAccountTransactions(query.accountId, query.startDate, query.endDate);
      const candidates = detectRecurringCandidates(transactions, {
        startDate: query.startDate, endDate: query.endDate,
      });
      return {
        data: candidates,
        sourceRecords: transactions.length,
        accountScope: scope,
        notes: [
          'Los candidatos se detectan con señales deterministas (beneficiario, frecuencia, importe y fechas) y no garantizan que el gasto se repita.',
          'La agrupación separa beneficiario, cuenta, categoría y divisa nativa; no se convierten importes ni se agregan monedas incompatibles.',
          'Esta consulta genera sugerencias. Para aplicarlas, revisa la previsualización y confirma en el paso de aplicación.',
          ...(normalizeTransactions(transactions).some((entry) => !normalizeCurrencyCode(entry.currencyCode))
            ? ['Algunos movimientos no identifican una divisa nativa; sus importes no deben compararse con otros grupos.'] : []),
        ],
      };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.get('/api/v1/insights/category-suggestions', async (request, reply) => {
    try {
      const query = InsightsQuerySchema.parse(request.query);
      assertPeriod(query.startDate, query.endDate);
      const evidenceStart = monthsBefore(query.startDate, 12);
      const [accounts, categories, preferences, preference] = await Promise.all([
        repository.listAccounts(), repository.listCategories(), currencyPreferences(), accountScopePreference(),
      ]);
      const scope = resolveAccountScope(accounts, preference, query.accountId);
      const rawTransactions = await transactionsForAccounts(scope.accounts, evidenceStart, query.endDate, preferences);
      const converted = convertTransactionsForAnalysis(rawTransactions, preferences);
      const result = await buildCategorySuggestions(converted.transactions, categories, {
        startDate: query.startDate, endDate: query.endDate,
      }, {
        aiProviderRegistry,
        aiEnabled: config.aiEnabled,
        aiCategoryClassificationEnabled: config.aiCategoryClassificationEnabled,
        includePayee: config.aiCategoryClassificationIncludePayee,
        modelConfigured: Boolean(config.ollamaTaskModels?.['category-classification'] ?? config.ollamaModel),
        log: (fields, message) => app.log.info(fields, message),
      });
      return {
        ...result,
        accountScope: scope.metadata,
        notes: [
          'Las reglas deterministas se ejecutan primero; las coincidencias con evidencia histórica suficiente no invocan IA. No se aprende ni almacena ninguna regla.',
          'La IA local es opcional y solo se consulta como fallback en una única tanda limitada. Una propuesta de IA requiere baja incertidumbre cualitativa; no es una probabilidad calibrada.',
          config.aiCategoryClassificationIncludePayee
            ? 'Si la clasificación híbrida está activada, el contexto local incluye únicamente las etiquetas normalizadas de beneficiarios pendientes y el catálogo de categorías (IDs y nombres). No se envían notas, cuentas, importes, fechas, historial ni lotes completos.'
            : 'El envío de nombres de beneficiarios está desactivado. Las reglas deterministas siguen disponibles y no se llama al modelo para clasificación.',
          'Las transferencias, ingresos, reembolsos evidentes y categorías de ingreso quedan fuera de la clasificación de IA.',
          'Para aplicar cambios al presupuesto, revisa la previsualización y confirma la operación.',
          ...converted.warnings,
        ],
      };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });
}
