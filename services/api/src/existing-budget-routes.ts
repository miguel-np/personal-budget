import { BudgetRepositoryError } from '@personal-budget/finance-core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { BudgetContextManager } from './budget-context.js';
import type { MovementContext } from './movement-context.js';
import type { RequestAdmissionController } from './request-admission.js';
import { createPreviewConfirmations } from './preview-confirmations.js';

const Key = z.string().regex(/^[a-f0-9]{64}$/u);
const Preview = z.object({ key: Key }).strict();
const Commit = Preview.extend({ reviewToken: z.uuid(), confirmed: z.literal(true) }).strict();
type Limiter = { consume(): { allowed: boolean; retryAfterSeconds: number } };
type Dependencies = {
  readonly budgetContext: BudgetContextManager; readonly requestAdmission: RequestAdmissionController;
  readonly movementContext: MovementContext; readonly previewLimiter: Limiter; readonly commitLimiter: Limiter;
  readonly beforeBudgetSwitch?: () => Promise<void>;
};
function fail(reply: FastifyReply, statusCode: number, code: string, message: string) {
  return reply.code(statusCode).send({ error: { code, message } });
}
function connectionError(reply: FastifyReply, error: unknown) {
  if (error instanceof BudgetRepositoryError) {
    if (error.code === 'BUDGET_CREATION_PENDING') return fail(reply, 409, 'BUDGET_CONNECTION_PENDING', 'Hay una configuración de presupuesto pendiente de comprobar.');
    if (error.code === 'BUDGET_CREATION_UNCERTAIN') return fail(reply, 502, 'BUDGET_CONNECTION_UNCERTAIN', 'No se pudo confirmar la conexión completa. No repitas la operación.');
    if (error.code === 'INVALID_INPUT' || error.code === 'BUDGET_CREATION_NOT_EMPTY') return fail(reply, 409, 'BUDGET_CONNECTION_REVIEW_REQUIRED', 'El presupuesto ya no está disponible para esta conexión. Actualiza la lista.');
  }
  return fail(reply, 503, 'BUDGET_CONNECTION_UNAVAILABLE', 'No se pudo comprobar el servicio local ni un directorio de datos nuevo. Se conservan los datos existentes.');
}
function rateLimited(reply: FastifyReply, limiter: Limiter) {
  const limit = limiter.consume();
  if (limit.allowed) return false;
  reply.header('retry-after', String(limit.retryAfterSeconds));
  fail(reply, 429, 'BUDGET_CONNECTION_RATE_LIMITED', 'Espera un momento antes de volver a comprobar la conexión.');
  return true;
}
export async function registerExistingBudgetRoutes(app: FastifyInstance, deps: Dependencies): Promise<void> {
  const { budgetContext, requestAdmission, movementContext } = deps;
  const confirmations = createPreviewConfirmations();
  app.get('/api/v1/budgets/existing', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    if (rateLimited(reply, deps.previewLimiter)) return;
    let release: (() => void) | undefined;
    try {
      release = await requestAdmission.beginExclusive();
      return { data: await budgetContext.inspectExistingBudgetConnections() };
    } catch (error) { return connectionError(reply, error); }
    finally { release?.(); }
  });
  app.post('/api/v1/budgets/existing/preview', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (rateLimited(reply, deps.previewLimiter)) return;
    const parsed = Preview.safeParse(request.body);
    if (!parsed.success) return fail(reply, 400, 'INVALID_REQUEST', 'Elige un presupuesto válido.');
    let release: (() => void) | undefined;
    try {
      release = await requestAdmission.beginExclusive();
      const identity = await budgetContext.inspectExistingBudgetConnection(parsed.data.key);
      const reviewToken = confirmations.issue([parsed.data.key, identity, budgetContext.getActivationRevision()]);
      if (!reviewToken) return fail(reply, 429, 'BUDGET_CONNECTION_RATE_LIMITED', 'Hay demasiadas revisiones pendientes.');
      return { data: { key: parsed.data.key, name: identity.name, reviewToken } };
    } catch (error) { return connectionError(reply, error); }
    finally { release?.(); }
  });
  app.post('/api/v1/budgets/existing', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (rateLimited(reply, deps.commitLimiter)) return;
    const parsed = Commit.safeParse(request.body);
    if (!parsed.success) return fail(reply, 400, 'INVALID_REQUEST', 'Revisa y confirma el presupuesto antes de conectarlo.');
    let release: (() => void) | undefined;
    try {
      release = await requestAdmission.beginExclusive();
      const { key, reviewToken } = parsed.data;
      const identity = await budgetContext.inspectExistingBudgetConnection(key);
      if (!confirmations.consume(reviewToken, [key, identity, budgetContext.getActivationRevision()])) return fail(reply, 409, 'BUDGET_CONNECTION_REVIEW_REQUIRED', 'La revisión ha cambiado, ha caducado o ya se utilizó.');
      await deps.beforeBudgetSwitch?.();
      const budget = await budgetContext.connectExistingBudget(key, identity);
      return reply.code(201).send({ data: budget, movementContext: movementContext() });
    } catch (error) {
      confirmations.discard(parsed.data.reviewToken);
      return connectionError(reply, error);
    } finally { release?.(); }
  });
}
