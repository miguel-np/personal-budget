import { BudgetRepositoryError, normalizeCurrencyCode } from '@personal-budget/finance-core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { BudgetContextManager } from './budget-context.js';
import type { MovementContext } from './movement-context.js';
import type { RequestAdmissionController } from './request-admission.js';
import { createPreviewConfirmations } from './preview-confirmations.js';

const Name = z.string().trim().min(1).max(100).refine(name => !/[\p{Cc}\p{Cf}]/u.test(name));
const Preview = z.object({ name: Name }).strict();
const Commit = z.object({ name: Name, reviewToken: z.uuid(), confirmed: z.literal(true) }).strict();
type Limiter = { consume(): { allowed: boolean; retryAfterSeconds: number } };

type Dependencies = {
  readonly budgetContext: BudgetContextManager;
  readonly requestAdmission: RequestAdmissionController;
  readonly movementContext: MovementContext;
  readonly budgetCurrency: string;
  readonly previewLimiter: Limiter;
  readonly commitLimiter: Limiter;
  readonly beforeBudgetSwitch?: () => Promise<void>;
};

function fail(reply: FastifyReply, statusCode: number, code: string, message: string) {
  return reply.code(statusCode).send({ error: { code, message } });
}

function creationError(reply: FastifyReply, error: unknown) {
  if (error instanceof BudgetRepositoryError) {
    if (error.code === 'BUDGET_CREATION_NOT_EMPTY') return fail(reply, 409, error.code, 'Ya existe un presupuesto local o en el servidor. No se creará otro durante la configuración inicial.');
    if (error.code === 'BUDGET_CREATION_PENDING') return fail(reply, 409, error.code, 'Hay una creación de presupuesto pendiente de comprobar. No vuelvas a crear el presupuesto.');
    if (error.code === 'BUDGET_CREATION_UNCERTAIN') return fail(reply, 502, error.code, 'No se pudo confirmar la creación completa. El presupuesto puede existir. No repitas la operación.');
  }
  return fail(reply, 503, 'BUDGET_CREATION_UNAVAILABLE', 'No se pudo comprobar un servidor local vacío y autenticado ni un directorio de datos nuevo. Se conservan los datos existentes.');
}

function rateLimited(reply: FastifyReply, limiter: Limiter) {
  const limit = limiter.consume();
  if (limit.allowed) return false;
  reply.header('retry-after', String(limit.retryAfterSeconds));
  fail(reply, 429, 'BUDGET_CREATION_RATE_LIMITED', 'Espera un momento antes de volver a revisar la creación del presupuesto.');
  return true;
}

export async function registerFirstBudgetRoutes(app: FastifyInstance, deps: Dependencies): Promise<void> {
  const { budgetContext, requestAdmission, movementContext } = deps;
  const confirmations = createPreviewConfirmations();
  const binding = (name: string, currency: string) => [name, currency, budgetContext.getActivationRevision()] as const;
  const currency = normalizeCurrencyCode(deps.budgetCurrency);

  app.post('/api/v1/budgets/preview', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (rateLimited(reply, deps.previewLimiter)) return;
    const parsed = Preview.safeParse(request.body);
    if (!parsed.success) return fail(reply, 400, 'INVALID_REQUEST', 'Escribe un nombre de presupuesto válido.');
    if (!currency) return creationError(reply, new Error());
    let release: (() => void) | undefined;
    try {
      release = await requestAdmission.beginExclusive();
      await budgetContext.inspectFirstBudgetCreation();
      const { name } = parsed.data;
      const reviewToken = confirmations.issue(binding(name, currency));
      if (!reviewToken) return fail(reply, 429, 'BUDGET_CREATION_RATE_LIMITED', 'Hay demasiadas revisiones pendientes.');
      return { data: { name, currency, reviewToken } };
    } catch (error) { return creationError(reply, error); }
    finally { release?.(); }
  });

  app.post('/api/v1/budgets', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (rateLimited(reply, deps.commitLimiter)) return;
    const parsed = Commit.safeParse(request.body);
    if (!parsed.success) return fail(reply, 400, 'INVALID_REQUEST', 'Revisa y confirma el presupuesto antes de crearlo.');
    if (!currency) return creationError(reply, new Error());
    let release: (() => void) | undefined;
    try {
      release = await requestAdmission.beginExclusive();
      const { name, reviewToken } = parsed.data;
      if (!confirmations.consume(reviewToken, binding(name, currency))) return fail(reply, 409, 'BUDGET_CREATION_REVIEW_REQUIRED', 'La revisión ha cambiado, ha caducado o ya se utilizó.');
      await deps.beforeBudgetSwitch?.();
      const budget = await budgetContext.createFirstBudget({ name, currency });
      return reply.code(201).send({ data: budget, movementContext: movementContext() });
    } catch (error) { return creationError(reply, error); }
    finally { release?.(); }
  });
}
