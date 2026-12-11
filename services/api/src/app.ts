import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import helmet from '@fastify/helmet';
import { convertAmountMinor, isIsoDate, normalizeCurrencyCode, validatePeriod, BudgetRepositoryError } from '@personal-budget/finance-core';
import type { BudgetRepository, BudgetTransaction, FinancialFinding, ImportRecord, PlanningCommitment } from '@personal-budget/finance-core';
import { z, ZodError } from 'zod';
import type { AppConfig } from './config.js';
import { apiContentSecurityPolicy } from './request-boundary.js';
import { LocalAiClient } from './local-ai.js';
import { SearXNGSearchProvider } from './web-search.js';
import type { WebSearchProvider } from './web-search.js';
import { readCurrencyPreferences } from './currency-preferences.js';
import type { CurrencyPreferences } from './currency-preferences.js';
import { AccountScopeError, readAccountScope, resolveAccountScope } from './account-scope.js';
import type { AccountScopePreference, AccountScopeMetadata } from './account-scope.js';
import type { StoredPlanningCommitment } from './planning-store.js';
import { registerPortfolioRoutes } from './portfolio-routes.js';
import { registerPreferencesRoutes } from './preferences-routes.js';
import { registerSetupRoutes } from './setup-routes.js';
import type { ActiveBudgetMetadata } from './setup-routes.js';
import { registerPlanningRoutes } from './planning-routes.js';
import { registerBudgetImprovementRoutes } from './budget-improvement-routes.js';
import { registerBudgetAlertRoutes } from './budget-alerts-routes.js';
import { registerBudgetInsightsRoutes } from './budget-insights-routes.js';
import { assistantRoutesPlugin } from './assistant-routes.js';
import { registerRequestAdmissionHooks } from './request-admission.js';
import type { BudgetContextManager } from './budget-context.js';
import { registerBudgetRoutes } from './budget-routes.js';
import { generateIntelligenceData } from './intelligence-service.js';
import type { IntelligenceAnomalyOptions } from './intelligence-service.js';
import { handleCategorizeRequest } from './categorize-route.js';
import { FinancialFindingContractSchema } from './finding-contract.js';
import { loadBudgetImprovementContext as buildBudgetImprovementContext } from './budget-improvement-context.js';
import { registerIntelligenceRoutes } from './intelligence-routes.js';
import { registerSimulationRoutes } from './simulation-routes.js';
import { registerAccountRoutes, registerTransactionRoutes } from './ledger-routes.js';
import { InboxError, StatementInbox } from './statement-inbox.js';
import { InboxOptionsSchema, validateInboxStatement } from './statement-validation.js';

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
  inboxId: z.string().uuid().optional(),
  reviewAcknowledged: z.boolean().optional().default(false),
  inboxOptions: InboxOptionsSchema.optional(),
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
const MAX_REPORT_DAYS = 366 * 5;
export interface AppDependencies {
  readonly repository: BudgetRepository;
  readonly config: AppConfig;
  readonly logger?: FastifyServerOptions['logger'];
  /** Test seam for the socket inactivity timeout; production remains 30 seconds. */
  readonly connectionTimeoutMs?: number;
  /** Test seam; production defaults to the configured SearXNG provider. */
  readonly webSearchProvider?: WebSearchProvider;
  readonly activeBudgetMetadata?: () => Promise<ActiveBudgetMetadata>;
  readonly budgetContext?: BudgetContextManager;
}

function isWithinMaximumPeriod(startDate: string, endDate: string): boolean {
  const start = Date.parse(startDate + 'T00:00:00.000Z');
  const end = Date.parse(endDate + 'T00:00:00.000Z');
  return end >= start && Math.floor((end - start) / 86_400_000) <= MAX_REPORT_DAYS;
}

function sanitizedErrorResponse(error: unknown): { statusCode: number; body: { error: { code: string; message: string } } } {
  if (error instanceof InboxError) return { statusCode: error.status, body: { error: { code: error.code, message: error.message } } };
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
    connectionTimeout: dependencies.connectionTimeoutMs ?? 30_000,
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
    contentSecurityPolicy: apiContentSecurityPolicy,
    strictTransportSecurity: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });

  const requestAdmission = registerRequestAdmissionHooks(app, {
    maxInFlight: config.apiMaxInFlightRequests,
    allowedOrigins: config.allowedOrigins,
    port: config.port,
    environment: config.environment,
  });
  const inbox = new StatementInbox(config.statementInboxFolders ?? [], () => config.actualDataDir);
  app.addHook('onClose', async () => { await inbox.close(); });

  await registerBudgetRoutes(app, {
    ...(dependencies.budgetContext ? { budgetContext: dependencies.budgetContext } : {}),
    requestAdmission,
    beforeBudgetSwitch: () => inbox.pauseAll(),
    budgetStateDirectory: () => config.actualDataDir,
    sanitizedErrorResponse,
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
    if (dependencies.budgetContext) {
      return { status: dependencies.budgetContext.hasActiveBudget ? 'configured' : 'budget_selection_required' };
    }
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

  await app.register(assistantRoutesPlugin, {
    repository,
    config,
    localAi,
    webSearchProvider,
    currencyPreferences,
    accountScopePreference,
    transactionsForAccounts,
    assertPeriod,
    allowWebSearchRequest,
    sanitizedErrorResponse,
  });

  const ledgerRouteDependencies = {
    config,
    repository,
    currencyPreferences,
    accountScopePreference,
    accountNativeCurrency,
    openAccountTransactions,
    assertPeriod,
    sanitizedErrorResponse,
  };
  await registerAccountRoutes(app, ledgerRouteDependencies);

  await registerPreferencesRoutes(app, { repository, config, currencyPreferences, accountScopePreference, sanitizedErrorResponse });
  await registerSetupRoutes(app, {
    ...(dependencies.activeBudgetMetadata ? { activeBudgetMetadata: async () => {
      const release = await requestAdmission.beginExclusive();
      const previous = config.actualDataDir;
      try { return await dependencies.activeBudgetMetadata!(); }
      finally {
        try { if (previous !== config.actualDataDir) await inbox.pauseAll(); }
        finally { release(); }
      }
    } } : {}),
    sanitizedErrorResponse,
  });

  await registerTransactionRoutes(app, ledgerRouteDependencies);

  app.get('/api/v1/statement-inbox', async () => ({ data: await inbox.list(config.actualDataDir) }));
  app.get('/api/v1/statement-inbox/errors', async () => ({ data: inbox.errors(config.actualDataDir) }));
  for (const action of ['enable', 'pause', 'revoke', 'scan'] as const) {
    app.post('/api/v1/statement-inbox/folders/:id/' + action, async (request) => {
      const { id } = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/) }).parse(request.params);
      const budget = config.actualDataDir;
      if (action === 'enable') await inbox.enable(budget, id);
      else if (action === 'scan') await inbox.scan(budget, id);
      else await inbox.pause(budget, id);
      return { data: await inbox.list(budget) };
    });
  }
  app.get('/api/v1/statement-inbox/statements/:id/file', async (request, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const bytes = await inbox.file(config.actualDataDir, id);
    return reply.type('application/octet-stream').header('cache-control', 'no-store').send(bytes);
  });

  const handleImport = async (
    request: FastifyRequest,
    reply: FastifyReply,
    dryRun: boolean,
  ) => {
    try {
      const parsed = ImportRequestSchema.parse(request.body);
      const budget = config.actualDataDir;
      return await inbox.serialize(budget, async () => {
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
      const performImport = () => repository.importTransactions!(parsed.accountId, records, { dryRun });
      const result = parsed.inboxId
        ? await inbox.execute(budget, parsed.inboxId, dryRun, parsed.reviewAcknowledged,
          { accountId: parsed.accountId, sourceFormat: parsed.sourceFormat, sourceCurrencyCode: parsed.sourceCurrencyCode,
            allowUnverifiedCurrency: parsed.allowUnverifiedCurrency, inboxOptions: parsed.inboxOptions, records },
          records,
          (bytes, format) => validateInboxStatement(bytes, format, parsed.inboxOptions, parsed.accountId, records,
            categories, parsed.sourceFormat, parsed.sourceCurrencyCode),
          performImport, (value) => value.errors.length > 0)
        : await (async () => {
          if (!dryRun) await inbox.assertManualImportSafe(budget, records);
          return performImport();
        })();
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
      });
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

  await registerBudgetInsightsRoutes(app, {
    config,
    repository,
    currencyPreferences,
    accountScopePreference,
    transactionsForAccounts,
    convertTransactionsForAnalysis,
    openAccountTransactions,
    localAi,
    assertPeriod,
    sanitizedErrorResponse,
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

  await registerSimulationRoutes(app, {
    config,
    repository,
    localAi,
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
