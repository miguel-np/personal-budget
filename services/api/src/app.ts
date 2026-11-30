import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import helmet from '@fastify/helmet';
import { calculateSummary, convertAmountMinor, detectRecurringCandidates, isIsoDate, normalizeCurrencyCode, normalizeTransactions, projectSavings, validatePeriod, BudgetRepositoryError } from '@personal-budget/finance-core';
import type { BudgetRepository, BudgetTransaction, FinancialFinding, ForecastScenario, ImportRecord, PlanningCommitment } from '@personal-budget/finance-core';
import { z, ZodError } from 'zod';
import type { AppConfig } from './config.js';
import { validateRequestBoundary } from './request-boundary.js';
import { LocalAiBusyError, LocalAiCancelledError, LocalAiClient, LocalAiContextBudgetError, LocalAiUnavailableError } from './local-ai.js';
import type { AssistantContext } from './local-ai.js';
import { OFFICIAL_SOURCE_DOMAINS, SearXNGSearchProvider } from './web-search.js';
import type { WebSearchProvider } from './web-search.js';
import { readCurrencyPreferences } from './currency-preferences.js';
import type { CurrencyPreferences } from './currency-preferences.js';
import { AccountScopeError, readAccountScope, resolveAccountScope } from './account-scope.js';
import type { AccountScopePreference, AccountScopeMetadata } from './account-scope.js';
import type { StoredPlanningCommitment } from './planning-store.js';
import { readWealthData } from './wealth-store.js';
import { registerPortfolioRoutes } from './portfolio-routes.js';
import { registerPreferencesRoutes } from './preferences-routes.js';
import { registerPlanningRoutes } from './planning-routes.js';
import { registerBudgetImprovementRoutes } from './budget-improvement-routes.js';
import { registerBudgetAlertRoutes } from './budget-alerts-routes.js';
import { queryTransactions, TransactionQueryTooBroadError } from './transaction-query.js';
import { handleTransactionUpdate } from './transaction-update.js';
import { handleAssistantWebSearch } from './assistant-web-search.js';
import { buildBudgetCategoryRows } from './budget-category-presentation.js';
import { buildCategorySuggestions } from './category-suggestions.js';
import { generateIntelligenceData } from './intelligence-service.js';
import type { IntelligenceAnomalyOptions } from './intelligence-service.js';
import { handleCategorizeRequest } from './categorize-route.js';
import { handlePlanningConversationPreview } from './planning-conversation.js';
import { createCashFlowProjection } from './cash-flow-service.js';
import { FinancialFindingContractSchema } from './finding-contract.js';
import { loadBudgetImprovementContext as buildBudgetImprovementContext } from './budget-improvement-context.js';
import { registerIntelligenceRoutes } from './intelligence-routes.js';

const TransactionQuerySchema = z.object({
  accountId: z.string().trim().min(1).max(128).optional(),
  categoryId: z.string().trim().min(1).max(128).optional(),
  search: z.string().trim().max(200).optional(),
  uncategorized: z.enum(['true', 'false']).optional(),
  startDate: z.string().refine(isIsoDate, 'startDate must be a valid YYYY-MM-DD date.'),
  endDate: z.string().refine(isIsoDate, 'endDate must be a valid YYYY-MM-DD date.'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  sortBy: z.enum(['date', 'amount', 'description']).default('date'),
  order: z.enum(['asc', 'desc']).default('desc'),
}).strict();
const SummaryQuerySchema = z.object({
  startDate: z.string().refine(isIsoDate, 'startDate must be a valid YYYY-MM-DD date.'),
  endDate: z.string().refine(isIsoDate, 'endDate must be a valid YYYY-MM-DD date.'),
}).strict();
const ImportRecordSchema = z.object({
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date.'),
  amount: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer.').refine((amount) => amount !== 0, 'amount cannot be zero.'),
  payee_name: z.string().trim().min(1).max(200),
  imported_payee: z.string().trim().max(500).optional(),
  category: z.string().trim().min(1).max(128).optional(),
  notes: z.string().max(2_000).optional(),
  imported_id: z.string().trim().min(1).max(500),
}).strict();
const ImportRequestSchema = z.object({
  accountId: z.string().trim().min(1).max(128),
  sourceFormat: z.literal('ofx').optional(),
  sourceCurrencyCode: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'sourceCurrencyCode must be an ISO-style currency code.').optional(),
  allowUnverifiedCurrency: z.boolean().optional().default(false),
  records: z.array(ImportRecordSchema).min(1).max(2_000),
}).strict().superRefine((request, context) => {
  if (request.sourceFormat !== 'ofx' && (request.sourceCurrencyCode !== undefined || request.allowUnverifiedCurrency)) {
    context.addIssue({
      code: 'custom',
      path: ['sourceFormat'],
      message: 'OFX currency metadata requires sourceFormat=ofx.',
    });
  }
});
const TransferRequestSchema = z.object({
  sourceAccountId: z.string().trim().min(1).max(128),
  destinationAccountId: z.string().trim().min(1).max(128),
  date: z.string().refine(isIsoDate, 'date must be a valid YYYY-MM-DD date.'),
  amountMinor: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer.').positive().max(Number.MAX_SAFE_INTEGER),
  notes: z.string().max(2_000).optional(),
  importedId: z.string().trim().min(1).max(500),
}).strict();
const BudgetMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must use YYYY-MM.');
const BudgetAmountSchema = z.object({ amountMinor: z.number().int().refine(Number.isSafeInteger, 'amount must be a safe integer.').min(0) }).strict();
const InsightsQuerySchema = z.object({
  accountId: z.string().trim().min(1).max(128).optional(),
  startDate: z.string().refine(isIsoDate, 'startDate must be a valid YYYY-MM-DD date.'),
  endDate: z.string().refine(isIsoDate, 'endDate must be a valid YYYY-MM-DD date.'),
}).strict();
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

const AssistantRequestSchema = z.object({
  question: z.string().trim().min(1).max(2_000),
  startDate: z.string().refine(isIsoDate, 'startDate must be a valid YYYY-MM-DD date.'),
  endDate: z.string().refine(isIsoDate, 'endDate must be a valid YYYY-MM-DD date.'),
  previousStartDate: z.string().refine(isIsoDate, 'previousStartDate must be a valid YYYY-MM-DD date.').optional(),
  previousEndDate: z.string().refine(isIsoDate, 'previousEndDate must be a valid YYYY-MM-DD date.').optional(),
  accountId: z.string().trim().min(1).max(128).optional(),
}).strict().superRefine((value, context) => {
  if ((value.previousStartDate === undefined) !== (value.previousEndDate === undefined)) {
    context.addIssue({ code: 'custom', message: 'Both previous period dates must be supplied together.' });
  }
});
const WebResearchRequestSchema = z.object({
  consent: z.literal(true),
  query: z.string().trim().min(2).max(500),
  mode: z.enum(['general', 'tax']).default('general'),
  domains: z.array(z.enum(OFFICIAL_SOURCE_DOMAINS)).max(OFFICIAL_SOURCE_DOMAINS.length).default([]),
  jurisdiction: z.string().trim().min(1).max(120).optional(),
  autonomousCommunity: z.string().trim().min(1).max(120).optional(),
  municipality: z.string().trim().min(1).max(120).optional(),
  taxpayerType: z.enum(['individual', 'self_employed', 'company', 'other']).optional(),
  eventDate: z.string().refine(isIsoDate, 'eventDate must be a valid YYYY-MM-DD date.').optional(),
  matter: z.string().trim().min(1).max(120).optional(),
  taxYear: z.string().regex(/^\d{4}$/).optional(),
  filingYear: z.string().regex(/^\d{4}$/).optional(),
  referenceDate: z.string().refine(isIsoDate, 'referenceDate must be a valid YYYY-MM-DD date.').optional(),
}).strict().superRefine((value, context) => {
  if (new Set(value.domains).size !== value.domains.length) {
    context.addIssue({ code: 'custom', path: ['domains'], message: 'Official source domains must be unique.' });
  }
  if (value.mode === 'tax') {
    for (const field of ['jurisdiction', 'matter', 'taxYear', 'filingYear', 'referenceDate'] as const) {
      if (!value[field]) context.addIssue({ code: 'custom', path: [field], message: 'Tax research requires an explicit jurisdiction, subject, tax year, filing year and reference date.' });
    }
  }
});

const MAX_REPORT_DAYS = 366 * 5;
export interface AppDependencies {
  readonly repository: BudgetRepository;
  readonly config: AppConfig;
  readonly logger?: FastifyServerOptions['logger'];
  /** Test seam; production defaults to the configured SearXNG provider. */
  readonly webSearchProvider?: WebSearchProvider;
}

function isWithinMaximumPeriod(startDate: string, endDate: string): boolean {
  const start = Date.parse(startDate + 'T00:00:00.000Z');
  const end = Date.parse(endDate + 'T00:00:00.000Z');
  return end >= start && Math.floor((end - start) / 86_400_000) <= MAX_REPORT_DAYS;
}

function sanitizedErrorResponse(error: unknown): { statusCode: number; body: { error: { code: string; message: string } } } {
  if (error instanceof AccountScopeError) {
    return { statusCode: 400, body: { error: { code: error.code, message: error.message } } };
  }
  if (error instanceof ZodError) {
    return { statusCode: 400, body: { error: { code: 'INVALID_REQUEST', message: 'Request parameters are invalid.' } } };
  }
  if (error instanceof BudgetRepositoryError) {
    if (error.code === 'INVALID_INPUT') return { statusCode: 400, body: { error: { code: error.code, message: error.message } } };
    if (error.code === 'NOT_CONFIGURED') return { statusCode: 503, body: { error: { code: error.code, message: 'The local Actual Budget connection is not configured.' } } };
    if (error.code === 'CLOSED') return { statusCode: 503, body: { error: { code: error.code, message: 'The local Actual Budget connection is closed.' } } };
  }
  if (error instanceof RangeError || (error instanceof Error && error.name === 'InvalidPeriodError')) {
    return { statusCode: 400, body: { error: { code: 'INVALID_PERIOD', message: error.message } } };
  }
  return { statusCode: 502, body: { error: { code: 'UPSTREAM_FAILURE', message: 'The local finance service could not complete this request.' } } };
}

function currencyFractionDigits(currency: string): number {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}
function majorToMinor(amount: number, currency: string, label: string): number {
  if (!Number.isFinite(amount) || Math.abs(amount) > 1_000_000_000) {
    throw new RangeError(label + ' supera el límite permitido para una simulación.');
  }
  const scale = Math.pow(10, currencyFractionDigits(currency));
  const scaled = amount * scale;
  const rounded = Math.round(scaled);
  if (!Number.isSafeInteger(rounded) || Math.abs(scaled - rounded) > 0.00001) {
    throw new RangeError(label + ' contiene más decimales de los permitidos por ' + currency + '.');
  }
  return rounded;
}

function assertPeriod(startDate: string, endDate: string): void {
  validatePeriod({ startDate, endDate });
  if (!isWithinMaximumPeriod(startDate, endDate)) throw new RangeError('The requested period cannot exceed five years.');
}

/** Returns a civil YYYY-MM-DD date in the same IANA zone used by the browser review. */
function addCivilDays(date: string, days: number): string {
  const shifted = new Date(date + 'T00:00:00.000Z');
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

function civilDateInTimeZone(timeZone: string, instant: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(instant);
  const part = (type: 'year' | 'month' | 'day') => parts.find((entry) => entry.type === type)?.value;
  const year = part('year');
  const month = part('month');
  const day = part('day');
  if (!year || !month || !day) throw new RangeError('Could not determine the current civil date in the selected time zone.');
  return year + '-' + month + '-' + day;
}

export async function buildApp(dependencies: AppDependencies): Promise<FastifyInstance> {
  const { repository, config } = dependencies;
  const app = Fastify({
    logger: dependencies.logger ?? {
      level: config.logLevel,
      redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["set-cookie"]'], censor: '[REDACTED]' },
      serializers: { req(request) { return { method: request.method, id: request.id }; } },
    },
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1_048_576,
    requestTimeout: 30_000,
    routerOptions: { maxParamLength: 128 },
    forceCloseConnections: true,
  });

  const localAi = new LocalAiClient({
    enabled: config.aiEnabled,
    baseURL: config.ollamaBaseURL,
    ...(config.ollamaModel ? { model: config.ollamaModel } : {}),
    timeoutMs: config.ollamaTimeoutMs,
    maxContextChars: config.aiMaxContextChars,
  }, fetch, (metric) => {
    app.log.info({ component: 'local-ai', ...metric }, 'Local AI request metrics.');
  });

  const webSearchProvider = dependencies.webSearchProvider ?? new SearXNGSearchProvider({
    baseURL: config.webSearchBaseURL,
    timeoutMs: config.webSearchTimeoutMs,
    maxResults: config.webSearchMaxResults,
    maxQueryChars: config.webSearchMaxQueryChars,
    maxResponseBytes: config.webSearchMaxResponseBytes,
  });
  const webSearchRequestTimes: number[] = [];
  const allowWebSearchRequest = (): boolean => {
    const now = Date.now();
    while (webSearchRequestTimes.length > 0 && webSearchRequestTimes[0]! <= now - 60_000) webSearchRequestTimes.shift();
    if (webSearchRequestTimes.length >= 6) return false;
    webSearchRequestTimes.push(now);
    return true;
  };

  await app.register(helmet, {
    contentSecurityPolicy: false,
    // The local runtime uses HTTP loopback; do not persist browser HSTS state.
    strictTransportSecurity: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });

  app.addHook('onRequest', async (request, reply) => {
    const boundary = validateRequestBoundary({
      method: request.method,
      headers: request.headers,
      rawHeaders: request.raw.rawHeaders,
      allowedOrigins: config.allowedOrigins,
      apiPort: request.raw.socket.localPort || config.port,
      environment: config.environment,
    });
    if (!boundary.allowed) {
      return reply.code(boundary.statusCode).send({
        error: { code: boundary.code, message: boundary.message },
      });
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const normalized = sanitizedErrorResponse(error);
    if (normalized.statusCode >= 500) {
      request.log.error({ errorType: error instanceof Error ? error.name : 'UnknownError' }, 'Request failed.');
    }
    return reply.code(normalized.statusCode).send(normalized.body);
  });

  app.get('/health', async () => ({ status: 'ok', service: 'personal-budget-api' }));
  app.get('/ready', async (_request, reply) => {
    if (!repository.isConfigured) return reply.code(503).send({ status: 'not_configured' });
    return { status: 'configured' };
  });

  async function currencyPreferences(): Promise<CurrencyPreferences> {
    return readCurrencyPreferences(config.actualDataDir, config.budgetCurrency);
  }

  async function accountScopePreference(): Promise<AccountScopePreference> {
    return readAccountScope(config.actualDataDir);
  }

  function accountNativeCurrency(
    account: { readonly id: string; readonly currencyCode?: string | null },
    preferences: CurrencyPreferences,
  ): string | null {
    return normalizeCurrencyCode(account.currencyCode) ??
      normalizeCurrencyCode(preferences.accountCurrencyOverrides[account.id]);
  }

  function withNativeCurrency(
    transaction: BudgetTransaction,
    nativeCurrency: string | null,
  ): BudgetTransaction {
    const explicit = normalizeCurrencyCode(transaction.currencyCode) ??
      normalizeCurrencyCode(transaction.currency_code);
    const currencyCode = explicit ?? nativeCurrency;
    return {
      ...transaction,
      currencyCode,
      ...(transaction.subtransactions === undefined ? {} : {
        subtransactions: transaction.subtransactions.map((child) => withNativeCurrency(child, explicit ?? nativeCurrency)),
      }),
    };
  }

  async function transactionsForAccounts(
    accounts: readonly { readonly id: string; readonly currencyCode?: string | null }[],
    startDate: string,
    endDate: string,
    preferences: CurrencyPreferences,
  ): Promise<readonly BudgetTransaction[]> {
    const groups = await Promise.all(accounts.map(async (account) => {
      const nativeCurrency = accountNativeCurrency(account, preferences);
      const transactions = await repository.listTransactions(account.id, startDate, endDate);
      return transactions.map((transaction) => withNativeCurrency(transaction, nativeCurrency));
    }));
    return groups.flat();
  }

  function convertTransactionsForAnalysis(
    transactions: readonly BudgetTransaction[],
    preferences: CurrencyPreferences,
  ): { readonly transactions: readonly BudgetTransaction[]; readonly warnings: readonly string[] } {
    const converted: BudgetTransaction[] = [];
    let unconvertedCount = 0;
    let firstWarning: string | undefined;
    const convertOne = (transaction: BudgetTransaction): BudgetTransaction | null => {
      const sourceCurrency = normalizeCurrencyCode(transaction.currencyCode) ??
        normalizeCurrencyCode(transaction.currency_code);
      if (transaction.subtransactions && transaction.subtransactions.length > 0) {
        const children = transaction.subtransactions.map(convertOne).filter((child): child is BudgetTransaction => child !== null);
        if (children.length === 0) return null;
        return { ...transaction, amount: children.reduce((sum, child) => sum + child.amount, 0), currencyCode: preferences.displayCurrency, subtransactions: children };
      }
      const conversion = convertAmountMinor(
        transaction.amount,
        sourceCurrency,
        preferences.displayCurrency,
        transaction.date,
        preferences.exchangeRates,
      );
      if (conversion.amountMinor === null) {
        unconvertedCount += 1;
        if (!firstWarning && conversion.warning) firstWarning = conversion.warning;
        return null;
      }
      return { ...transaction, amount: conversion.amountMinor, currencyCode: preferences.displayCurrency, currency_code: preferences.displayCurrency };
    };
    for (const transaction of transactions) {
      if (transaction.is_child === true || transaction.parent_id) continue;
      const item = convertOne(transaction);
      if (item) converted.push(item);
    }
    return {
      transactions: converted,
      warnings: unconvertedCount === 0 ? [] : [
        unconvertedCount + ' movimiento(s) no se consolidaron por falta de divisa nativa o tipo de cambio válido.',
        ...(firstWarning ? [firstWarning] : []),
      ],
    };
  }

  app.get('/api/v1/assistant/status', async () => localAi.status());
  app.get('/api/v1/assistant/web-search/status', async () => ({
    enabled: config.aiEnabled && config.webSearchEnabled,
    provider: 'SearXNG',
    explicitConsentRequired: true,
    toolCallingRequired: true,
    maximumResults: config.webSearchMaxResults,
  }));

  app.post('/api/v1/assistant/chat', async (request, reply) => {
    const requestAbort = new AbortController();
    const abortRequest = () => requestAbort.abort();
    const abortResponse = () => { if (!reply.raw.writableEnded) requestAbort.abort(); };
    request.raw.once('aborted', abortRequest);
    reply.raw.once('close', abortResponse);
    try {
      const query = AssistantRequestSchema.parse(request.body);
      assertPeriod(query.startDate, query.endDate);
      if (query.previousStartDate && query.previousEndDate) {
        assertPeriod(query.previousStartDate, query.previousEndDate);
      }
      if (!config.aiEnabled) {
        return reply.code(503).send({ error: { code: 'AI_DISABLED', message: 'El asistente local está desactivado. La aplicación financiera sigue disponible.' } });
      }
      const status = await localAi.status(requestAbort.signal);
      if (status.status !== 'available') {
        return reply.code(503).send({ error: { code: 'AI_UNAVAILABLE', message: 'Ollama o el modelo configurado no están disponibles en local.' } });
      }
      const [allAccounts, categories, preferences, preference] = await Promise.all([
        repository.listAccounts(), repository.listCategories(), currencyPreferences(), accountScopePreference(),
      ]);
      const scope = resolveAccountScope(allAccounts, preference, query.accountId);
      const accounts = scope.accounts;
      const summarize = async (startDate: string, endDate: string) => {
        const transactions = await transactionsForAccounts(accounts, startDate, endDate, preferences);
        return calculateSummary(normalizeTransactions(transactions), categories, {
          startDate, endDate, currency: preferences.displayCurrency, exchangeRates: preferences.exchangeRates,
        });
      };
      const summary = await summarize(query.startDate, query.endDate);
      const comparison = query.previousStartDate && query.previousEndDate
        ? await summarize(query.previousStartDate, query.previousEndDate) : undefined;
      const context: AssistantContext = {
        question: query.question,
        deduplicationKey: JSON.stringify({
          accountIds: scope.accounts.map((account) => account.id).sort(),
          currency: summary.currency,
          period: [query.startDate, query.endDate],
          comparison: [query.previousStartDate ?? null, query.previousEndDate ?? null],
        }),
        summary: {
          currency: summary.currency, startDate: summary.startDate, endDate: summary.endDate,
          incomeMinor: summary.incomeMinor, expenseMinor: summary.expenseMinor,
          savingsMinor: summary.savingsMinor, savingsRatePercent: summary.savingsRatePercent,
          transactionCount: summary.transactionCount, excludedTransferCount: summary.excludedTransferCount,
          unconvertedTransactionCount: summary.unconvertedTransactionCount, warnings: summary.warnings,
        },
        expensesByCategory: summary.expensesByCategory.slice(0, 15).map((item) => ({
          categoryName: item.categoryName, amountMinor: item.amountMinor, transactionCount: item.transactionCount,
        })),
        ...(comparison ? { comparison: {
          startDate: comparison.startDate, endDate: comparison.endDate,
          incomeMinor: comparison.incomeMinor, expenseMinor: comparison.expenseMinor, savingsMinor: comparison.savingsMinor,
        } } : {}),
      };
      const answer = await localAi.explain(context, requestAbort.signal);
      return { data: { summary, ...(comparison ? { comparison } : {}), answer, answerKind: 'qualitative_explanation', accountScope: scope.metadata } };
    } catch (error) {
      if (error instanceof LocalAiCancelledError) {
        if (request.raw.aborted || reply.raw.destroyed) return;
        return reply.code(499).send({ error: { code: 'AI_CANCELLED', message: 'La consulta local se ha cancelado.' } });
      }
      if (error instanceof LocalAiBusyError) {
        return reply.code(503).header('retry-after', '1').send({
          error: { code: 'AI_BUSY', message: 'El asistente local está ocupado; vuelve a intentarlo en unos segundos.' },
        });
      }
      if (error instanceof LocalAiContextBudgetError) {
        return reply.code(413).send({ error: { code: 'AI_CONTEXT_TOO_LARGE', message: 'El contexto de la consulta supera el límite local permitido.' } });
      }
      if (error instanceof LocalAiUnavailableError) {
        return reply.code(503).send({ error: { code: 'AI_UNAVAILABLE', message: 'Ollama no ha podido completar la explicación local.' } });
      }
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    } finally {
      request.raw.removeListener('aborted', abortRequest);
      reply.raw.removeListener('close', abortResponse);
    }
  });

  app.post('/api/v1/assistant/web-search', async (request, reply) => {
    try {
      const query = WebResearchRequestSchema.parse(request.body);
      return await handleAssistantWebSearch(query, request, reply, {
        config, localAi, webSearchProvider, allowWebSearchRequest, sanitizedErrorResponse,
      });
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.get('/api/v1/accounts', async (_request, reply) => {
    try {
      const [accounts, preferences, wealth] = await Promise.all([repository.listAccounts(), currencyPreferences(), readWealthData(config.actualDataDir)]);
      const accountClassifications = new Map(wealth.accountClassifications.map((item) => [item.accountId, item.classification]));
      const today = new Date().toISOString().slice(0, 10);
      return { data: accounts.map((account) => {
        const nativeCurrencyCode = normalizeCurrencyCode(account.currencyCode);
        const currencyCode = accountNativeCurrency(account, preferences);
        const conversion = account.currentBalanceMinor === null || currencyCode === null
          ? null
          : convertAmountMinor(account.currentBalanceMinor, currencyCode, preferences.displayCurrency, today, preferences.exchangeRates);
        return {
          ...account, classification: accountClassifications.get(account.id) ?? null,
          nativeCurrencyCode, currencyCode, displayCurrency: preferences.displayCurrency,
          displayBalanceMinor: conversion?.amountMinor ?? null,
          balanceConversion: conversion ? {
            fromCurrency: conversion.fromCurrency, toCurrency: conversion.toCurrency, rate: conversion.rate,
            effectiveDate: conversion.effectiveDate, source: conversion.source, inverseRate: conversion.inverseRate,
            ...(conversion.warning ? { warning: conversion.warning } : {}),
          } : { warning: currencyCode === null ? 'La divisa nativa es desconocida.' : 'El saldo no está disponible.' },
        };
      }) };
    } catch (error) { const normalized = sanitizedErrorResponse(error); return reply.code(normalized.statusCode).send(normalized.body); }
  });
  app.get('/api/v1/categories', async (_request, reply) => {
    try { return { data: await repository.listCategories() }; }
    catch (error) { const normalized = sanitizedErrorResponse(error); return reply.code(normalized.statusCode).send(normalized.body); }
  });
  await registerPreferencesRoutes(app, { repository, config, currencyPreferences, accountScopePreference, sanitizedErrorResponse });

  app.get('/api/v1/transactions', async (request, reply) => {
    try {
      const query = TransactionQuerySchema.parse(request.query);
      assertPeriod(query.startDate, query.endDate);
      const [allAccounts, preferences, preference, categories] = await Promise.all([
        repository.listAccounts(), currencyPreferences(), accountScopePreference(), repository.listCategories(),
      ]);
      const scope = resolveAccountScope(allAccounts, preference, query.accountId);
      const allAccountsById = new Map(allAccounts.map((account) => [account.id, account]));
      const scopedAccounts = scope.accounts.map((account) => allAccountsById.get(account.id))
        .filter((account): account is NonNullable<typeof account> => account !== undefined);
      const result = await queryTransactions(query, scopedAccounts, categories, preferences, repository);
      return { ...result, accountScope: scope.metadata };
    } catch (error) {
      if (error instanceof TransactionQueryTooBroadError) {
        return reply.code(422).send({ error: {
          code: 'TRANSACTION_QUERY_TOO_BROAD',
          message: 'La consulta supera el límite de 100.000 movimientos. Reduce el rango de fechas o selecciona una cuenta.',
        } });
      }
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  app.put('/api/v1/transactions/:transactionId', async (request, reply) => {
    try {
      return await handleTransactionUpdate(request.params, request.body, reply, {
        repository, openAccountTransactions, assertPeriod,
      });
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  const handleImport = async (
    request: FastifyRequest,
    reply: FastifyReply,
    dryRun: boolean,
  ) => {
    try {
      const parsed = ImportRequestSchema.parse(request.body);
      if (typeof repository.importTransactions !== 'function') {
        return reply.code(503).send({ error: { code: 'IMPORT_NOT_SUPPORTED', message: 'The configured local adapter does not support transaction imports.' } });
      }
      const [accounts, categories, prefs] = await Promise.all([repository.listAccounts(), repository.listCategories(), currencyPreferences()]);
      const destinationAccount = accounts.find((account) => account.id === parsed.accountId && !account.closed);
      if (!destinationAccount) {
        return reply.code(400).send({ error: { code: 'INVALID_ACCOUNT', message: 'Choose an open account from the configured budget.' } });
      }
      if (parsed.sourceFormat === 'ofx') {
        const destinationCurrency = accountNativeCurrency(destinationAccount, prefs) ?? '';
        if (parsed.sourceCurrencyCode && destinationCurrency && parsed.sourceCurrencyCode !== destinationCurrency) {
          return reply.code(409).send({
            error: { code: 'IMPORT_CURRENCY_MISMATCH', message: 'The OFX statement currency does not match the destination account native currency. No transactions were written.' },
          });
        }
        if ((!parsed.sourceCurrencyCode || !destinationCurrency) && !parsed.allowUnverifiedCurrency) {
          return reply.code(422).send({
            error: { code: 'IMPORT_CURRENCY_UNVERIFIED', message: 'The OFX statement or destination account has no verifiable currency. An explicit confirmation is required before importing.' },
          });
        }
      }
      const categoryIds = new Set(categories.map((category) => category.id));
      if (parsed.records.some((record) => record.category !== undefined && !categoryIds.has(record.category))) {
        return reply.code(400).send({ error: { code: 'INVALID_CATEGORY', message: 'One or more records use a category that does not exist in the configured budget.' } });
      }
      const records: ImportRecord[] = parsed.records.map((record) => ({
        date: record.date,
        amount: record.amount,
        payee_name: record.payee_name,
        imported_id: record.imported_id,
        ...(record.imported_payee === undefined ? {} : { imported_payee: record.imported_payee }),
        ...(record.category === undefined ? {} : { category: record.category }),
        ...(record.notes === undefined ? {} : { notes: record.notes }),
      }));
      const result = await repository.importTransactions(parsed.accountId, records, { dryRun });
      if (result.errors.length > 0) {
        return reply.code(409).send({
          error: { code: 'IMPORT_RECONCILIATION_FAILED', message: 'Actual Budget reported an import error; check the budget in Actual before retrying.' },
          result: { added: result.added.length, updated: result.updated.length, errors: result.errors.length, dryRun },
        });
      }
      return {
        data: {
          added: result.added.length,
          updated: result.updated.length,
          errors: result.errors.length,
          submitted: records.length,
          dryRun,
        },
      };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  };
  app.post('/api/v1/import/preview', async (request, reply) => handleImport(request, reply, true));
  app.post('/api/v1/import/commit', async (request, reply) => handleImport(request, reply, false));

  const handleTransfer = async (request: FastifyRequest, reply: FastifyReply, dryRun: boolean) => {
    try {
      const parsed = TransferRequestSchema.parse(request.body);
      if (typeof repository.importTransactions !== 'function' || typeof repository.listTransferPayees !== 'function') {
        return reply.code(503).send({
          error: { code: 'TRANSFER_NOT_SUPPORTED', message: 'The configured Actual Budget adapter does not support safe linked transfers.' },
        });
      }

      const [allAccounts, preference, preferences] = await Promise.all([
        repository.listAccounts(),
        accountScopePreference(),
        currencyPreferences(),
      ]);
      const scope = resolveAccountScope(allAccounts, preference);
      const scopeIds = new Set(scope.accounts.map((account) => account.id));
      const source = allAccounts.find((account) => account.id === parsed.sourceAccountId);
      const destination = allAccounts.find((account) => account.id === parsed.destinationAccountId);

      if (!source || source.closed || !destination || destination.closed) {
        return reply.code(400).send({
          error: { code: 'INVALID_TRANSFER_ACCOUNT', message: 'El origen y el destino deben ser cuentas abiertas del presupuesto configurado.' },
        });
      }
      if (source.id === destination.id) {
        return reply.code(400).send({
          error: { code: 'INVALID_TRANSFER_ACCOUNTS', message: 'El origen y el destino de una transferencia deben ser distintos.' },
        });
      }
      if (!scopeIds.has(source.id) || !scopeIds.has(destination.id)) {
        return reply.code(400).send({
          error: { code: 'ACCOUNT_OUTSIDE_SCOPE', message: 'Ambas cuentas deben estar incluidas en el ámbito global de análisis. Revisa Configuración antes de transferir.' },
        });
      }
      if (source.offBudget !== destination.offBudget) {
        return reply.code(422).send({
          error: { code: 'TRANSFER_BUDGET_SCOPE_MISMATCH', message: 'Esta versión no transfiere entre cuentas dentro y fuera de presupuesto porque Actual puede requerir una categoría presupuestaria explícita. No se ha escrito ningún cambio.' },
        });
      }

      const sourceCurrency = accountNativeCurrency(source, preferences);
      const destinationCurrency = accountNativeCurrency(destination, preferences);
      if (!sourceCurrency || !destinationCurrency) {
        return reply.code(422).send({
          error: { code: 'TRANSFER_CURRENCY_UNKNOWN', message: 'No se puede confirmar la divisa de ambas cuentas. Configura sus divisas antes de transferir.' },
        });
      }
      if (sourceCurrency !== destinationCurrency) {
        return reply.code(422).send({
          error: { code: 'TRANSFER_CURRENCY_MISMATCH', message: 'La transferencia automática solo admite cuentas en la misma divisa. No se convierte ni se inventa un tipo de cambio.' },
        });
      }

      const transferPayees = await repository.listTransferPayees();
      const transferPayee = transferPayees.find((payee) => payee.accountId === destination.id && payee.name.trim().length > 0);
      if (!transferPayee) {
        return reply.code(422).send({
          error: { code: 'TRANSFER_PAYEE_NOT_FOUND', message: 'Actual no ha devuelto un beneficiario de transferencia verificable para la cuenta destino. No se ha escrito ningún cambio.' },
        });
      }

      const record: ImportRecord = {
        date: parsed.date,
        amount: -parsed.amountMinor,
        payee_name: transferPayee.name,
        imported_payee: transferPayee.name,
        imported_id: parsed.importedId,
        ...(parsed.notes?.trim() ? { notes: parsed.notes.trim() } : {}),
      };
      const result = await repository.importTransactions(source.id, [record], { dryRun });
      if (result.errors.length > 0) {
        return reply.code(409).send({
          error: { code: 'TRANSFER_RECONCILIATION_FAILED', message: 'Actual Budget no ha podido validar la transferencia. Comprueba las cuentas en Actual antes de reintentar.' },
          result: { added: result.added.length, updated: result.updated.length, errors: result.errors.length, dryRun },
        });
      }
      return {
        data: {
          added: result.added.length,
          updated: result.updated.length,
          errors: 0,
          submitted: 1,
          dryRun,
          sourceAccountId: source.id,
          destinationAccountId: destination.id,
          linkedTransfer: true,
        },
      };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  };
  app.post('/api/v1/transfers/preview', async (request, reply) => handleTransfer(request, reply, true));
  app.post('/api/v1/transfers/commit', async (request, reply) => handleTransfer(request, reply, false));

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
            'Importes procedentes de getBudgetMonth de la API oficial de Actual Budget.',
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

  app.get('/api/v1/reports/summary', async (request, reply) => {
    try {
      const query = SummaryQuerySchema.parse(request.query);
      assertPeriod(query.startDate, query.endDate);
      const [accounts, categories, preferences, preference] = await Promise.all([
        repository.listAccounts(), repository.listCategories(), currencyPreferences(), accountScopePreference(),
      ]);
      const scope = resolveAccountScope(accounts, preference);
      const transactions = await transactionsForAccounts(scope.accounts, query.startDate, query.endDate, preferences);
      const summary = calculateSummary(normalizeTransactions(transactions), categories, {
        startDate: query.startDate, endDate: query.endDate, currency: preferences.displayCurrency, exchangeRates: preferences.exchangeRates,
      });
      return { data: { ...summary, accountScope: scope.metadata } };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  async function openAccountTransactions(
    accountId: string | undefined,
    startDate: string,
    endDate: string,
  ): Promise<{
    readonly accounts: readonly { readonly id: string; readonly name: string; readonly closed: boolean; readonly currencyCode?: string | null }[];
    readonly transactions: readonly BudgetTransaction[];
    readonly scope: AccountScopeMetadata;
  }> {
    const [allAccounts, preferences, preference] = await Promise.all([
      repository.listAccounts(), currencyPreferences(), accountScopePreference(),
    ]);
    const resolved = resolveAccountScope(allAccounts, preference, accountId);
    const transactions = await transactionsForAccounts(resolved.accounts, startDate, endDate, preferences);
    return { accounts: resolved.accounts, transactions, scope: resolved.metadata };
  }

function monthsBefore(date: string, months: number): string {
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    const shifted = new Date(Date.UTC(year, month - 1 - months, 1));
    return shifted.toISOString().slice(0, 10);
  }

  app.get('/api/v1/insights/recurring', async (request, reply) => {
    try {
      const query = InsightsQuerySchema.parse(request.query);
      assertPeriod(query.startDate, query.endDate);
      const { transactions, scope } = await openAccountTransactions(query.accountId, query.startDate, query.endDate);
      const preferences = await currencyPreferences();
      const converted = convertTransactionsForAnalysis(transactions, preferences);
      const candidates = detectRecurringCandidates(converted.transactions, {
        startDate: query.startDate, endDate: query.endDate,
      });
      return {
        data: candidates,
        accountScope: scope,
        notes: [
          'Los candidatos se detectan con señales deterministas (beneficiario, frecuencia, importe y fechas) y no garantizan que el gasto se repita.',
          'Este endpoint no modifica Actual Budget; la confirmación de sugerencias usa un flujo separado con previsualización.',
          ...converted.warnings,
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
        localAi,
        aiEnabled: config.aiEnabled,
        aiCategoryClassificationEnabled: config.aiCategoryClassificationEnabled,
        includePayee: config.aiCategoryClassificationIncludePayee,
        modelConfigured: Boolean(config.ollamaModel),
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
          'Nada se modifica en Actual Budget sin revisión, previsualización y confirmación explícita.',
          ...converted.warnings,
        ],
      };
    } catch (error) {
      const normalized = sanitizedErrorResponse(error);
      return reply.code(normalized.statusCode).send(normalized.body);
    }
  });

  async function intelligenceData(
    startDate: string,
    endDate: string,
    anomalyOptions: IntelligenceAnomalyOptions,
    asOfDateOverride?: string,
  ) {
    return generateIntelligenceData(startDate, endDate, anomalyOptions, asOfDateOverride, {
      repository,
      config,
      currencyPreferences,
      accountScopePreference,
      transactionsForAccounts,
      convertTransactionsForAnalysis,
      assertPeriod,
      validateFinding: (finding) => FinancialFindingContractSchema.parse(finding) as FinancialFinding,
    });
  }

  await registerIntelligenceRoutes(app, {
    config,
    repository,
    currencyPreferences,
    accountScopePreference,
    transactionsForAccounts,
    assertPeriod,
    generateIntelligenceData: intelligenceData,
    localAi,
    civilDateInTimeZone,
    sanitizedErrorResponse,
  });

  app.post('/api/v1/insights/categorize', async (request, reply) => {
    return handleCategorizeRequest(request.body, reply, {
      repository, openAccountTransactions, assertPeriod, sanitizedErrorResponse,
    });
  });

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

  function shiftPlanningMonth(month: string, offset: number): string {
    const year = Number(month.slice(0, 4));
    const monthNumber = Number(month.slice(5, 7));
    const shifted = new Date(Date.UTC(year, monthNumber - 1 + offset, 1));
    return shifted.toISOString().slice(0, 7);
  }

  function planningMonthPeriod(month: string): { readonly startDate: string; readonly endDate: string } {
    const year = Number(month.slice(0, 4));
    const monthNumber = Number(month.slice(5, 7));
    const lastDay = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
    return { startDate: month + '-01', endDate: lastDay };
  }

  function planningScopeMatches(saved: AccountScopePreference, current: AccountScopePreference): boolean {
    if (saved.mode !== current.mode) return false;
    if (saved.mode === 'all') return true;
    const left = [...saved.accountIds].sort();
    const right = [...current.accountIds].sort();
    return left.length === right.length && left.every((id, index) => id === right[index]);
  }

  function toPlanningCommitment(item: StoredPlanningCommitment): PlanningCommitment {
    return {
      id: item.id,
      title: item.title,
      amountMinor: item.amountMinor,
      date: item.date,
      direction: item.direction,
      frequency: item.frequency,
      currency: item.currency,
      status: item.status,
      ...(item.notes === undefined ? {} : { notes: item.notes }),
    };
  }

  function validateGoalWindow(targetDate: string, asOfDate: string): void {
    if (!isIsoDate(targetDate) || targetDate <= asOfDate) {
      throw new RangeError('La fecha objetivo debe ser posterior a hoy.');
    }
    const currentMonth = Number(asOfDate.slice(0, 4)) * 12 + Number(asOfDate.slice(5, 7)) - 1;
    const targetMonth = Number(targetDate.slice(0, 4)) * 12 + Number(targetDate.slice(5, 7)) - 1;
    if (targetMonth - currentMonth > 120) throw new RangeError('La fecha objetivo no puede superar diez años desde hoy.');
  }

  app.post('/api/v1/planning/conversation/preview', async (request, reply) => {
    return handlePlanningConversationPreview(request, reply, {
      config, repository, localAi, currencyPreferences, accountScopePreference,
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

  async function loadBudgetImprovementContext(periodMonths: 3 | 6 | 12) {
    return buildBudgetImprovementContext(periodMonths, {
      config,
      repository,
      currencyPreferences,
      accountScopePreference,
      transactionsForAccounts,
      convertTransactionsForAnalysis,
      civilDateInTimeZone,
      shiftPlanningMonth,
      planningMonthPeriod,
      planningScopeMatches,
      toPlanningCommitment,
    });
  }

  await registerBudgetImprovementRoutes(app, {
    repository,
    config,
    loadBudgetImprovementContext,
    sanitizedErrorResponse,
  });

  await registerBudgetAlertRoutes(app, { repository, config, sanitizedErrorResponse, addCivilDays, civilDateInTimeZone });

  await registerPlanningRoutes(app, {
    repository,
    config,
    currencyPreferences,
    accountScopePreference,
    transactionsForAccounts,
    convertTransactionsForAnalysis,
    planningMonthPeriod,
    shiftPlanningMonth,
    planningScopeMatches,
    toPlanningCommitment,
    validateGoalWindow,
    sanitizedErrorResponse,
  });

  await registerPortfolioRoutes(app, { config, repository });

  return app;
}
