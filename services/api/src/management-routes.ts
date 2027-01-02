import { BudgetRepositoryError, isIsoDate, type LedgerAction } from '@personal-budget/finance-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { accountScopeRevision, resolveAccountScope } from './account-scope.js';
import { sanitizedErrorResponse } from './api-errors.js';
import { readFinancialActionState } from './financial-actions-store.js';
import { readDocumentIndex } from './documents-store.js';
import type { LedgerRoutesDependencies } from './ledger-routes.js';
import { assertExpectedMovementContext, MovementContextSchema, type MovementContext } from './movement-context.js';
import { createPreviewConfirmations } from './preview-confirmations.js';

const id = z.string().min(1).max(128).refine(value => value.trim() === value);
const name = z.string().trim().min(1).max(100).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const date = z.string().refine(isIsoDate);
const entry = { id, account: id, date, amount: z.int().refine(value => value !== 0) };
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const Action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['delete-payee','delete-category','delete-account-group','delete-group']), id }),
  z.strictObject({ action: z.literal('bank-sync'), id }),
  z.strictObject({ action: z.literal('reserve'), month, amount: z.int().nonnegative() }),
  z.strictObject({ action: z.literal('template'), month, id }),
  z.strictObject({ action: z.literal('create-rule'), name, destination: id, exact: z.boolean().optional() }),
  z.strictObject({ action: z.literal('create-schedule'), id, date, name, amount: entry.amount, destination: id, automatic: z.boolean() }),
  z.strictObject({ action: z.enum(['delete-rule','delete-schedule']), id }),
  z.strictObject({ action: z.literal('close-account'), id, destination: id.optional() }),
  z.strictObject({ action: z.literal('remove-empty-account'), id }),
  z.strictObject({ action: z.literal('undo-split'), ...entry, parent: id }),
  z.strictObject({ action: z.literal('reverse-transfer'), ...entry }),
  z.strictObject({ action: z.literal('redirect-transfer'), ...entry, destination: id }),
  z.strictObject({ action: z.literal('delete-entry'), ...entry }),
  z.strictObject({ action: z.enum(['merge-entries','move-entry']), ...entry, destination: id }),
  z.strictObject({ action: z.literal('split-entry'), ...entry, parts: z.array(z.strictObject({ amount: z.int(), category: id })).min(2).max(20) }),
  z.strictObject({ action: z.enum(['hide-category','show-category','hide-group','show-group']), id }),
  z.strictObject({ action: z.enum(['move-category','assign-account-group','merge-payees']), id, destination: id }),
  z.strictObject({ action: z.literal('carryover'), id, month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), enabled: z.boolean() }),
  z.strictObject({ action: z.enum(['create-payee','create-account-group']), name }),
  z.strictObject({ action: z.enum(['rename-payee','rename-account-group']), name, id }),
]);
const Context = z.strictObject({ expectedMovementContext: MovementContextSchema });
const Preview = Context.extend({ input: Action });
const Commit = Preview.extend({ reviewToken: z.uuid(), confirmed: z.literal(true) });
function invalid(message: string): never { throw new BudgetRepositoryError('INVALID_INPUT', message); }

async function assertCategoryNotUsedByFinancialActions(input: LedgerAction, dataDir: string): Promise<void> {
  if (input.action !== 'delete-category') return;
  const { budgetAlerts, budgetImprovements } = await readFinancialActionState(dataDir);
  const uses = [...budgetAlerts.rules, ...budgetAlerts.events, ...budgetImprovements.categories,
    ...budgetImprovements.scenarios.flatMap(item => item.reductions)];
  if (uses.some(item => item.categoryId === input.id)) invalid('Esta categoría tiene alertas o preferencias guardadas. Puedes ocultarla para conservar su historial.');
}

async function assertNoLinkedDocuments(dataDir: string, affectedIds: readonly (string | undefined)[], message: string): Promise<void> {
  const docs = await readDocumentIndex(dataDir);
  if (docs.documents.some(doc => doc.links.some(link => affectedIds.includes(link.transactionId)))) invalid(message);
}

export function registerManagementRoutes(app: FastifyInstance, deps: LedgerRoutesDependencies, context: MovementContext) {
  const tokens = createPreviewConfirmations();
  const repo = deps.repository;
  const path = '/api/v1/management/';
  async function checkAccounts(input: LedgerAction) {
    const scope = await deps.accountScopePreference();
    await assertCategoryNotUsedByFinancialActions(input, deps.config.actualDataDir);
    if ('account' in input || (input.action === 'create-schedule' || input.action === 'bank-sync') || input.action === 'close-account' || input.action === 'remove-empty-account') {
      const accounts = await repo.listAccounts();
      const prefs = await deps.currencyPreferences();
      const source = 'account' in input ? input.account : input.id;
      const currency = (key: string) => {
        const row = accounts.find(item => item.id === key && !item.closed);
        if (!row) invalid('Selecciona una cuenta abierta.');
        return deps.accountNativeCurrency(row, prefs) ?? deps.config.budgetCurrency;
      };
      if ('account' in input) {
        resolveAccountScope(accounts, scope, source);
        if (input.action === 'move-entry' || input.action === 'redirect-transfer') resolveAccountScope(accounts, scope, input.destination);
        const affected = input.action === 'merge-entries' ? [input.id, input.destination] : [input.id];
        await assertNoLinkedDocuments(deps.config.actualDataDir, affected, 'Desvincula primero los justificantes asociados al movimiento.');
      } else if ((input.action === 'create-schedule' || input.action === 'bank-sync')) {
        resolveAccountScope(accounts, scope, source);
      } else if (scope.mode === 'selected' && scope.accountIds.includes(source)) {
        invalid('Quita primero esta cuenta de la selección guardada en Configuración para conservar un ámbito válido.');
      }
      const code = currency(source);
      if (input.destination && (input.action === 'move-entry' || input.action === 'redirect-transfer' || input.action === 'close-account') && currency(input.destination) !== code) {
        invalid('Las cuentas tienen divisas distintas.');
      }
      return { scope, code };
    }
    return { scope };
  }
  async function checkRelatedAccount(relatedAccount: string, currency: string | undefined, scope: Awaited<ReturnType<LedgerRoutesDependencies['accountScopePreference']>>) {
    const inventory = await repo.listAccounts();
    resolveAccountScope(inventory, scope, relatedAccount);
    const related = inventory.find(row => row.id === relatedAccount);
    if (!related || (deps.accountNativeCurrency(related, await deps.currencyPreferences()) ?? deps.config.budgetCurrency) !== currency) invalid('Revisa la divisa del traspaso.');
  }
  for (const operation of ['directory', 'balance', 'preview', 'commit'] as const) {
    app.post(path + operation, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      let token: string | undefined;
      try {
        if (operation === 'commit') token = Commit.parse(request.body).reviewToken;
        const { expectedMovementContext } = Context.loose().parse(request.body);
        const check = () => assertExpectedMovementContext(expectedMovementContext, context());
        check();
        if (operation === 'directory') {
          Context.parse(request.body);
          return { data: await repo.ledgerDirectory!() };
        }
        if (operation === 'balance') {
          const body = Context.extend({ account: id, date }).parse(request.body);
          const accounts = await repo.listAccounts();
          const account = accounts.find(row => row.id === body.account && !row.closed);
          if (!account) invalid('Selecciona una cuenta abierta.');
          const currency = deps.accountNativeCurrency(account, await deps.currencyPreferences()) ?? deps.config.budgetCurrency;
          const amount = await repo.balanceAt!(account.id, body.date);
          check();
          return { data: { amount, currency } };
        }
        const body = operation === 'commit' ? Commit.parse(request.body) : Preview.parse(request.body);
        const input: LedgerAction = body.input;
        const revision = accountScopeRevision(deps.config.actualDataDir);
        if (revision === null) invalid('Espera a que termine el cambio de ámbito.');
        const accounts = await checkAccounts(input);
        const { summary, snapshot, currency, affectedIds, relatedAccount } = await repo.reviewLedgerAction!(input);
        if (relatedAccount) await checkRelatedAccount(relatedAccount, currency, accounts.scope);
        if (affectedIds) await assertNoLinkedDocuments(deps.config.actualDataDir, affectedIds, 'Desvincula primero los justificantes de todos los apuntes relacionados.');
        if (accounts.code && currency !== accounts.code) invalid('Revisa la divisa del presupuesto y de la cuenta en Configuración.');
        check();
        if (revision !== accountScopeRevision(deps.config.actualDataDir)) invalid('El ámbito ha cambiado. Vuelve a revisar.');
        const binding = [expectedMovementContext, input, revision, accounts, summary, snapshot];
        if (operation === 'preview') {
          const reviewToken = tokens.issue(binding);
          if (!reviewToken) return reply.code(429).send({ error: { message: 'Demasiadas revisiones. Espera cinco minutos.' } });
          return { data: { summary, reviewToken } };
        }
        if (!tokens.consume(token, binding)) invalid('La revisión ha cambiado o ha caducado. Revisa de nuevo.');
        await repo.commitLedgerAction!(input, snapshot);
        return { data: { verified: true } };
      } catch (error) {
        if (token) tokens.discard(token);
        const result = sanitizedErrorResponse(error);
        return reply.code(result.statusCode).send(result.body);
      }
    });
  }
}
