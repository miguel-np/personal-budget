import { BudgetRepositoryError, type AccountReopenReceipt, type BudgetRepository } from '@personal-budget/finance-core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { AccountScopePreferenceSchema, type AccountScopePreference } from './account-scope.js';
import { sanitizedErrorResponse } from './api-errors.js';
import { assertExpectedMovementContext, MovementContextSchema, type MovementContext } from './movement-context.js';
import { createPreviewConfirmations } from './preview-confirmations.js';

const fields = {
  accountId: z.string().min(1).max(128).refine(value => value.trim() === value),
  expectedMovementContext: MovementContextSchema,
};
const Preview = z.strictObject(fields);
const Commit = z.strictObject({ ...fields, reviewToken: z.uuid(), confirmed: z.literal(true) });

function fail(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message } });
}
function handleError(reply: FastifyReply, error: unknown) {
  if (error instanceof BudgetRepositoryError) {
    switch (error.code) {
      case 'ACCOUNT_ALREADY_OPEN': return fail(reply, 409, error.code, 'La cuenta ya está abierta. Consulta el listado.');
      case 'TARGET_NOT_AVAILABLE': return fail(reply, 409, error.code, 'La cuenta ya no está disponible.');
      case 'ACCOUNT_REVIEW_REQUIRED': return fail(reply, 409, error.code, 'Vuelve a revisar la cuenta y el ámbito antes de confirmar.');
      case 'ACCOUNT_REOPEN_UNCERTAIN': return fail(reply, 502, error.code, 'No se pudo comprobar la reapertura. Consulta la lista de cuentas antes de volver a intentarlo.');
    }
  }
  const normalized = sanitizedErrorResponse(error);
  return reply.code(normalized.statusCode).send(normalized.body);
}

function sameReceipt(expected: AccountReopenReceipt, received: AccountReopenReceipt): boolean {
  return expected.id === received.id && expected.name === received.name && expected.closed === true && received.closed === false &&
    expected.offBudget === received.offBudget && expected.currencyCode === received.currencyCode;
}

export async function registerAccountReopenRoutes(app: FastifyInstance, repository: BudgetRepository, movementContext: MovementContext, accountScopePreference: () => Promise<AccountScopePreference>): Promise<void> {
  const url = '/api/v1/accounts/reopen';
  const tokens = createPreviewConfirmations();
  async function review(request: z.infer<typeof Preview>) {
    const { expectedMovementContext, accountId } = request;
    assertExpectedMovementContext(expectedMovementContext, movementContext());
    if (!repository.reviewAccountReopen || !repository.reopenAccount) throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Account reopen is not supported.');
    const { receipt, snapshot } = await repository.reviewAccountReopen(accountId);
    // Bind the stored preference, including a previously closed selected ID.
    // No preferences are mutated by reopen, and this binding is not cross-client CAS.
    const scope = AccountScopePreferenceSchema.parse(await accountScopePreference());
    const includedAfterReopen = scope.mode === 'all' || scope.accountIds.includes(accountId);
    return {
      accountId, receipt, snapshot, scope, includedAfterReopen,
      binding: ['account-reopen/v1', expectedMovementContext, accountId, receipt.name, receipt.closed, receipt.offBudget, receipt.currencyCode, snapshot, scope.mode, scope.accountIds],
    };
  }
  app.post(url + '/preview', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const { receipt, scope, includedAfterReopen, binding } = await review(Preview.parse(request.body));
      const reviewToken = tokens.issue(binding);
      if (!reviewToken) return fail(reply, 429, 'ACCOUNT_REVIEW_LIMIT', 'Hay demasiadas revisiones pendientes.');
      return { data: { ...receipt, scope, includedAfterReopen, reviewToken } };
    } catch (error) { return handleError(reply, error); }
  });
  app.post(url, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const { confirmed, reviewToken, ...parsed } = Commit.parse(request.body);
      void confirmed;
      const { accountId, receipt, snapshot, scope, includedAfterReopen, binding } = await review(parsed).catch(error => {
        tokens.discard(reviewToken);
        throw error;
      });
      if (!tokens.consume(reviewToken, binding)) throw new BudgetRepositoryError('ACCOUNT_REVIEW_REQUIRED', 'Invalid account reopen review.');
      const saved = await repository.reopenAccount!(accountId, snapshot);
      if (!sameReceipt(receipt, saved)) throw new BudgetRepositoryError('ACCOUNT_REOPEN_UNCERTAIN', 'Account reopen receipt differs from review.');
      return { data: { ...saved, scope, includedAfterReopen } };
    } catch (error) { return handleError(reply, error); }
  });
}
