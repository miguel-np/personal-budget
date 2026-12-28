import { registerManagementRoutes } from './management-routes.js';
import { registerCategoryCatalogRoutes } from './category-catalog-routes.js';
import { convertAmountMinor, isIsoDate, normalizeCurrencyCode } from '@personal-budget/finance-core';
import type { BudgetRepository, BudgetTransaction } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { resolveAccountScope } from './account-scope.js';
import type { AccountScopePreference } from './account-scope.js';
import type { AppConfig } from './config.js';
import type { CurrencyPreferences } from './currency-preferences.js';
import { readWealthData } from './wealth-store.js';
import { queryTransactions, TransactionQueryTooBroadError } from './transaction-query.js';
import { handleTransactionUpdate } from './transaction-update.js';
import { registerAccountReopenRoutes } from './account-reopen-routes.js';
import { registerAccountRenameRoutes } from './account-rename-routes.js';
import { registerAccountCreationRoutes } from './account-creation-routes.js';
import { assertExpectedMovementContext, MovementContextSchema, type MovementContext } from './movement-context.js';
import type { BudgetContextManager } from './budget-context.js';
import { DocumentLinkContextSchema, documentLinkContextChanged, type DocumentLinkContext } from './document-link-context.js';

const TransactionQuerySchema = z.object({
  expectedMovementContext: MovementContextSchema.optional(),
  expectedLinkContext: DocumentLinkContextSchema.optional(),
  accountId: z.string().trim().min(1).max(128).optional(),
  categoryId: z.string().trim().min(1).max(128).optional(),
  transactionId: z.preprocess(
    (value) => typeof value === 'string' ? [value] : value,
    z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  ),
  search: z.string().trim().max(200).optional(),
  uncategorized: z.enum(['true', 'false']).optional(),
  startDate: z.string().refine(isIsoDate, 'startDate must be a valid YYYY-MM-DD date.'),
  endDate: z.string().refine(isIsoDate, 'endDate must be a valid YYYY-MM-DD date.'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  sortBy: z.enum(['date', 'amount', 'description']).default('date'),
  order: z.enum(['asc', 'desc']).default('desc'),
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
};

export interface LedgerRoutesDependencies {
  readonly documentLinkContext: DocumentLinkContext;
  readonly config: Pick<AppConfig, 'actualDataDir' | 'budgetCurrency'>;
  readonly repository: BudgetRepository;
  readonly currencyPreferences: () => Promise<CurrencyPreferences>;
  readonly accountScopePreference: () => Promise<AccountScopePreference>;
  readonly accountNativeCurrency: (
    account: AccountDescriptor,
    preferences: CurrencyPreferences,
  ) => string | null;
  readonly openAccountTransactions: (
    accountId: string | undefined,
    startDate: string,
    endDate: string,
  ) => Promise<OpenAccountTransactionsResult>;
  readonly assertPeriod: (startDate: string, endDate: string) => void;
  readonly sanitizedErrorResponse: (error: unknown) => SanitizedErrorResponse;
}

export async function registerAccountRoutes(
  app: FastifyInstance,
  dependencies: LedgerRoutesDependencies,
  movementContext: MovementContext,
  budgetContext?: Pick<BudgetContextManager, 'getSetupInfo'>,
): Promise<void> {
  const {
    config,
    repository,
    currencyPreferences,
    accountNativeCurrency,
    sanitizedErrorResponse,
  } = dependencies;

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
  await registerAccountCreationRoutes(app, {
    repository, config, movementContext,
    ...(budgetContext ? { actualDefaultCurrency: async () => (await budgetContext.getSetupInfo()).actualDefaultCurrencyCode } : {}),
  });
  registerManagementRoutes(app, dependencies, movementContext);
  await registerAccountRenameRoutes(app, repository, movementContext);
  await registerAccountReopenRoutes(app, repository, movementContext, dependencies.accountScopePreference);
  await registerCategoryCatalogRoutes(app, repository, movementContext);
  app.get('/api/v1/categories', async (_request, reply) => {
    try { return { data: await repository.listCategories() }; }
    catch (error) { const normalized = sanitizedErrorResponse(error); return reply.code(normalized.statusCode).send(normalized.body); }
  });
}

export async function registerTransactionRoutes(
  app: FastifyInstance,
  dependencies: LedgerRoutesDependencies,
  movementContext: MovementContext,
): Promise<void> {
  const {
    repository,
    currencyPreferences,
    accountScopePreference,
    openAccountTransactions,
    assertPeriod,
    sanitizedErrorResponse,
    documentLinkContext,
  } = dependencies;

  app.get('/api/v1/transactions', async (request, reply) => {
    try {
      const { transactionId, expectedLinkContext, expectedMovementContext, ...query } = TransactionQuerySchema.parse(request.query);
      if (expectedMovementContext !== undefined) {
        reply.header('cache-control', 'no-store');
        assertExpectedMovementContext(expectedMovementContext, movementContext());
      }
      if (expectedLinkContext !== undefined) {
        reply.header('cache-control', 'no-store');
        if (expectedLinkContext !== documentLinkContext()) return reply.code(409).send(documentLinkContextChanged);
      }
      const transactionQuery = { ...query, transactionIds: transactionId };
      assertPeriod(query.startDate, query.endDate);
      const [allAccounts, preferences, preference, categories] = await Promise.all([
        repository.listAccounts(), currencyPreferences(), accountScopePreference(), repository.listCategories(),
      ]);
      const scope = resolveAccountScope(allAccounts, preference, query.accountId);
      const allAccountsById = new Map(allAccounts.map((account) => [account.id, account]));
      const scopedAccounts = scope.accounts.map((account) => allAccountsById.get(account.id))
        .filter((account): account is NonNullable<typeof account> => account !== undefined);
      const result = await queryTransactions(transactionQuery, scopedAccounts, categories, preferences, repository);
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
}
