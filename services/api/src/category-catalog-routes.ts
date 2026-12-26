import { BudgetRepositoryError, reviewCategoryCatalog, validCatalogName, type BudgetRepository } from '@personal-budget/finance-core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { sanitizedErrorResponse } from './api-errors.js';
import { assertExpectedMovementContext, MovementContextSchema, type MovementContext } from './movement-context.js';
import { createPreviewConfirmations } from './preview-confirmations.js';

const id = z.string().min(1).max(128).refine(value => value.trim() === value);
const fields = { name: z.string().refine(value => !/[\p{Cc}\p{Cf}]/u.test(value)).transform(value => value.trim()).refine(validCatalogName), expectedMovementContext: MovementContextSchema };
function mutationSchema<T extends z.ZodRawShape>(extra: T) {
  return z.discriminatedUnion('action', [
    z.strictObject({ ...fields, ...extra, action: z.literal('create-group') }),
    z.strictObject({ ...fields, ...extra, action: z.literal('create-category'), groupId: id }),
    z.strictObject({ ...fields, ...extra, action: z.literal('rename-group'), id }),
    z.strictObject({ ...fields, ...extra, action: z.literal('rename-category'), id }),
  ]);
}
const Preview = mutationSchema({});
const Commit = mutationSchema({ confirmed: z.literal(true), reviewToken: z.uuid() });

function fail(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message } });
}
function handleError(reply: FastifyReply, error: unknown) {
  if (error instanceof BudgetRepositoryError) {
    switch (error.code) {
      case 'CATEGORY_NAME_EXISTS': return fail(reply, 409, error.code, 'Ya existe ese nombre en el catálogo, incluso entre los elementos ocultos.');
      case 'TARGET_NOT_AVAILABLE': return fail(reply, 409, error.code, 'El elemento o su grupo ya no está disponible.');
      case 'CATEGORY_REVIEW_REQUIRED': return fail(reply, 409, error.code, 'Vuelve a revisar el cambio antes de confirmarlo.');
      case 'CATEGORY_MUTATION_UNCERTAIN': return fail(reply, 502, error.code, 'No se pudo verificar el cambio. Comprueba el catálogo antes de volver a intentarlo.');
    }
  }
  const result = sanitizedErrorResponse(error);
  return reply.code(result.statusCode).send(result.body);
}

export async function registerCategoryCatalogRoutes(app: FastifyInstance, repository: BudgetRepository, movementContext: MovementContext) {
  const tokens = createPreviewConfirmations();
  const url = '/api/v1/categories/catalog';
  function assertActive(expected?: string) {
    const current = movementContext();
    assertExpectedMovementContext(expected, current);
    if (!current) throw new BudgetRepositoryError('NOT_CONFIGURED', 'No active budget.');
  }
  async function catalog() {
    if (!repository.listCategoryCatalog || !repository.commitCategoryCatalog) throw new BudgetRepositoryError('UPSTREAM_FAILURE', 'Catalog management is not supported.');
    return repository.listCategoryCatalog();
  }
  async function review(request: z.infer<typeof Preview>) {
    const { expectedMovementContext: context, ...input } = request;
    assertActive(context);
    const { receipt, snapshot } = reviewCategoryCatalog(await catalog(), input);
    return { input, receipt, snapshot, binding: ['category-catalog/v1', context, input.action, input.name, 'id' in input ? input.id : null, 'groupId' in input ? input.groupId : null, snapshot] };
  }
  app.get(url, async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    try { assertActive(); return { data: await catalog() }; }
    catch (error) { return handleError(reply, error); }
  });
  app.post(url + '/preview', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const { input, receipt, binding } = await review(Preview.parse(request.body));
      const reviewToken = tokens.issue(binding);
      if (!reviewToken) return fail(reply, 429, 'CATEGORY_REVIEW_LIMIT', 'Hay demasiadas revisiones pendientes.');
      return { data: { action: input.action, name: input.name, ...receipt, reviewToken } };
    } catch (error) { return handleError(reply, error); }
  });
  app.post(url + '/commit', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const { confirmed, reviewToken, ...parsed } = Commit.parse(request.body);
      void confirmed;
      const { input, receipt, snapshot, binding } = await review(parsed).catch(error => {
        tokens.discard(reviewToken);
        throw error;
      });
      if (!tokens.consume(reviewToken, binding)) throw new BudgetRepositoryError('CATEGORY_REVIEW_REQUIRED', 'Invalid category review.');
      const id = await repository.commitCategoryCatalog!(input, snapshot);
      return reply.code(input.action.startsWith('create-') ? 201 : 200).send({ data: { action: input.action, name: input.name, ...receipt, id } });
    } catch (error) { return handleError(reply, error); }
  });
}
