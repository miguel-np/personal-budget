import { BudgetRepositoryError, type AccountRenameInput, type AccountRenameReceipt, type BudgetRepository } from '@personal-budget/finance-core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { sanitizedErrorResponse } from './api-errors.js';
import { assertExpectedMovementContext, MovementContextSchema, type MovementContext } from './movement-context.js';
import { createPreviewConfirmations } from './preview-confirmations.js';

const fields = {
  accountId: z.string().min(1).max(128).refine(value => value.trim() === value),
  name: z.string().refine(value => !/[\p{Cc}\p{Cf}]/u.test(value)).transform(value => value.trim()).pipe(z.string().min(1).max(120)),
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
      case 'ACCOUNT_NAME_EXISTS': return fail(reply, 409, error.code, 'Ya existe otra cuenta con ese nombre, aunque esté cerrada.');
      case 'TARGET_NOT_AVAILABLE': return fail(reply, 409, error.code, 'La cuenta ya no está disponible.');
      case 'ACCOUNT_REVIEW_REQUIRED': return fail(reply, 409, error.code, 'Vuelve a revisar la cuenta antes de confirmar el cambio.');
      case 'ACCOUNT_RENAME_UNCERTAIN': return fail(reply, 502, error.code, 'No se pudo comprobar el cambio de nombre. Consulta la lista de cuentas antes de volver a intentarlo.');
    }
  }
  const normalized = sanitizedErrorResponse(error);
  return reply.code(normalized.statusCode).send(normalized.body);
}

function sameReceipt(expected: AccountRenameReceipt, received: AccountRenameReceipt): boolean {
  return expected.id === received.id && expected.previousName === received.previousName && expected.name === received.name &&
    expected.closed === received.closed && expected.offBudget === received.offBudget && expected.currencyCode === received.currencyCode;
}

export async function registerAccountRenameRoutes(app: FastifyInstance, repository: BudgetRepository, movementContext: MovementContext): Promise<void> {
  const url = '/api/v1/accounts/rename';
  const tokens = createPreviewConfirmations();
  async function review(request: z.infer<typeof Preview>) {
    const { expectedMovementContext, ...input } = request;
    assertExpectedMovementContext(expectedMovementContext, movementContext());
    if (!repository.reviewAccountRename || !repository.renameAccount) throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Account rename is not supported.');
    const { receipt, snapshot } = await repository.reviewAccountRename(input satisfies AccountRenameInput);
    return {
      input, receipt, snapshot,
      binding: ['account-rename/v1', expectedMovementContext, input.accountId, input.name, receipt.previousName, receipt.closed, receipt.offBudget, receipt.currencyCode, snapshot],
    };
  }
  app.post(url + '/preview', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const { receipt, binding } = await review(Preview.parse(request.body));
      const reviewToken = tokens.issue(binding);
      if (!reviewToken) return fail(reply, 429, 'ACCOUNT_REVIEW_LIMIT', 'Hay demasiadas revisiones pendientes.');
      return { data: { ...receipt, reviewToken } };
    } catch (error) { return handleError(reply, error); }
  });
  app.post(url, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const { confirmed, reviewToken, ...parsed } = Commit.parse(request.body);
      void confirmed;
      const { input, receipt, snapshot, binding } = await review(parsed).catch(error => {
        tokens.discard(reviewToken);
        throw error;
      });
      if (!tokens.consume(reviewToken, binding)) throw new BudgetRepositoryError('ACCOUNT_REVIEW_REQUIRED', 'Invalid account rename review.');
      const saved = await repository.renameAccount!(input, snapshot);
      if (!sameReceipt(receipt, saved)) throw new BudgetRepositoryError('ACCOUNT_RENAME_UNCERTAIN', 'Account rename receipt differs from review.');
      return { data: saved };
    } catch (error) { return handleError(reply, error); }
  });
}
