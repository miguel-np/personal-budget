import { accountCreationNameKey, BudgetRepositoryError, isIsoDate, normalizeCurrencyCode, validAccountOpeningAmount } from '@personal-budget/finance-core';
import type { AccountCreationInput, BudgetRepository } from '@personal-budget/finance-core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { readCurrencyPreferences, serializeCurrencyMutation, writeCurrencyPreferences } from './currency-preferences.js';
import { createPreviewConfirmations } from './preview-confirmations.js';
import { assertExpectedMovementContext, MovementContextSchema, type MovementContext } from './movement-context.js';
import { sanitizedErrorResponse } from './api-errors.js';

function today(): string {
  const now = new Date();
  return [now.getFullYear().toString().padStart(4, '0'), (now.getMonth() + 1).toString().padStart(2, '0'), now.getDate().toString().padStart(2, '0')].join('-');
}

const accountFields = {
  name: z.string().trim().min(1).max(120).refine(name => !/[\p{Cc}\p{Cf}]/u.test(name)),
  offBudget: z.boolean(),
  openingBalanceMinor: z.number().refine(validAccountOpeningAmount),
  openingDate: z.string().refine(date => isIsoDate(date) && date <= today()),
  expectedMovementContext: MovementContextSchema,
};
const PreviewSchema = z.object(accountFields).strict();
const CommitSchema = z.object({ ...accountFields, reviewToken: z.uuid(), confirmed: z.literal(true) }).strict();

type Dependencies = {
  readonly repository: BudgetRepository;
  readonly config: Pick<AppConfig, 'actualDataDir' | 'budgetCurrency'>;
  readonly movementContext: MovementContext;
  readonly actualDefaultCurrency?: () => Promise<string | null>;
};

function failure(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message } });
}

function accountError(reply: FastifyReply, error: unknown) {
  if (error instanceof BudgetRepositoryError) {
    if (error.code === 'ACCOUNT_NAME_EXISTS') return failure(reply, 409, error.code, 'Ya existe una cuenta con ese nombre, aunque esté cerrada. Revisa tus cuentas antes de continuar.');
    if (error.code === 'ACCOUNT_CURRENCY_CHANGED') return failure(reply, 409, error.code, 'La divisa de Actual no coincide con la configurada en Personal Budget. Comprueba la divisa del presupuesto antes de crear la cuenta.');
    if (error.code === 'ACCOUNT_CREATION_UNCERTAIN') return failure(reply, 502, error.code, 'No se pudo verificar la creación completa. Revisa la lista de cuentas y el saldo inicial antes de intentar crear otra cuenta.');
  }
  const normalized = sanitizedErrorResponse(error);
  return reply.code(normalized.statusCode).send(normalized.body);
}

export async function registerAccountCreationRoutes(app: FastifyInstance, dependencies: Dependencies): Promise<void> {
  const { repository, config, movementContext, actualDefaultCurrency } = dependencies;
  const confirmations = createPreviewConfirmations();

  async function reviewedFields(request: z.infer<typeof PreviewSchema>): Promise<AccountCreationInput> {
    const { expectedMovementContext, ...fields } = request;
    assertExpectedMovementContext(expectedMovementContext, movementContext());
    const currency = normalizeCurrencyCode(config.budgetCurrency);
    if (!currency) throw new BudgetRepositoryError('ACCOUNT_CURRENCY_CHANGED', 'Unconfirmed budget currency.');
    const actualCurrency = normalizeCurrencyCode(await actualDefaultCurrency?.());
    if (actualCurrency && actualCurrency !== currency) throw new BudgetRepositoryError('ACCOUNT_CURRENCY_CHANGED', 'Actual currency differs from configured budget currency.');
    if (!repository.createAccount) throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Account creation is not supported.');
    return { ...fields, currency };
  }

  function binding(fields: AccountCreationInput, context: string) {
    return [context, fields.name, fields.offBudget, fields.openingBalanceMinor, fields.openingDate, fields.currency] as const;
  }

  app.post('/api/v1/accounts/preview', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const parsed = PreviewSchema.parse(request.body);
      const fields = await reviewedFields(parsed);
      // Fail before creating any ledger data if stored preferences cannot be read.
      await readCurrencyPreferences(config.actualDataDir, config.budgetCurrency);
      const accounts = await repository.listAccounts();
      if (accounts.some(account => accountCreationNameKey(account.name) === accountCreationNameKey(fields.name))) {
        throw new BudgetRepositoryError('ACCOUNT_NAME_EXISTS', 'Duplicate account name.');
      }
      const reviewToken = confirmations.issue(binding(fields, parsed.expectedMovementContext));
      if (!reviewToken) return failure(reply, 429, 'ACCOUNT_REVIEW_LIMIT', 'Hay demasiadas revisiones pendientes. Espera unos minutos antes de volver a intentarlo.');
      return { data: { ...fields, reviewToken } };
    } catch (error) { return accountError(reply, error); }
  });

  app.post('/api/v1/accounts', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const { reviewToken, name, offBudget, openingBalanceMinor, openingDate, expectedMovementContext } = CommitSchema.parse(request.body);
      const parsed = { name, offBudget, openingBalanceMinor, openingDate, expectedMovementContext };
      const fields = await reviewedFields(parsed);
      if (!confirmations.consume(reviewToken, binding(fields, parsed.expectedMovementContext))) {
        return failure(reply, 409, 'ACCOUNT_REVIEW_REQUIRED', 'La revisión ha cambiado, ha caducado o ya se ha utilizado. Revisa la cuenta antes de confirmar.');
      }

      // One budget admission lease covers the ledger mutation and app-owned currency preference.
      return await serializeCurrencyMutation(config.actualDataDir, async () => {
        await readCurrencyPreferences(config.actualDataDir, config.budgetCurrency);
        let created;
        try {
          created = await repository.createAccount!(fields);
        } catch (error) {
          if (error instanceof BudgetRepositoryError && ['ACCOUNT_NAME_EXISTS', 'ACCOUNT_CURRENCY_CHANGED', 'INVALID_INPUT', 'NOT_CONFIGURED', 'CLOSED'].includes(error.code)) throw error;
          throw new BudgetRepositoryError('ACCOUNT_CREATION_UNCERTAIN', 'Account creation could not be verified.');
        }
        // Actual has no per-account currency setter. The confirmed budget currency
        // is stored as our explicit account override only when upstream has none.
        try {
          const inventory = await repository.listAccounts();
          const account = inventory.find(item => item.id === created.id && !item.closed && item.name === created.name);
          if (!account) throw new Error();
          const native = normalizeCurrencyCode(account.currencyCode);
          if (native && native !== fields.currency) throw new Error();
          if (!native) {
            const preferences = await readCurrencyPreferences(config.actualDataDir, config.budgetCurrency);
            const existing = preferences.accountCurrencyOverrides[created.id];
            if (existing && existing !== fields.currency) throw new Error();
            await writeCurrencyPreferences(config.actualDataDir, {
              ...preferences, accountCurrencyOverrides: { ...preferences.accountCurrencyOverrides, [created.id]: fields.currency },
            });
            const saved = await readCurrencyPreferences(config.actualDataDir, config.budgetCurrency);
            if (saved.accountCurrencyOverrides[created.id] !== fields.currency) throw new Error();
          }
        } catch {
          return reply.code(409).send({
            error: { code: 'ACCOUNT_CREATED_NEEDS_CURRENCY', message: 'La cuenta se ha creado. No se pudo confirmar su divisa en Personal Budget. Revisa la cuenta y asigna la divisa en Ajustes; no vuelvas a crearla.' },
            data: created,
          });
        }
        return reply.code(201).send({ data: created });
      });
    } catch (error) { return accountError(reply, error); }
  });
}
